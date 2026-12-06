//! System-audio analysis for the visualizers.
//!
//! On Windows, opening an *input* stream on the default *output* device gives a
//! WASAPI loopback capture: we hear what the speakers play. Samples stay in
//! memory on this PC; only 16 band levels per frame are sent to the UI.
//!
//! macOS has no loopback without ScreenCaptureKit, so capture is unavailable there:
//! no `audio-frame` events are sent and the UI's built-in synthetic beat drives the
//! visuals, the same fallback used for Spotify on a phone.

use serde::Serialize;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::time::{Duration, Instant};
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Emitter;

pub const BANDS: usize = 16;
#[cfg(windows)]
const FFT_SIZE: usize = 2048;
#[cfg(windows)]
const FRAME: Duration = Duration::from_millis(25);

#[derive(Serialize, Clone)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Frame {
    bands: [f32; BANDS],
    level: f32,
    bass: f32,
    mid: f32,
    treble: f32,
    beat: bool,
}

/// Capture runs once for the whole app while at least one window wants it, so two
/// windows never open two loopback streams or switch each other's capture off.
#[derive(Default)]
pub struct AudioState {
    pub enabled: Arc<AtomicBool>,
    /// Labels of the windows that currently want audio frames.
    wants: Mutex<HashSet<String>>,
}

impl AudioState {
    pub fn set_wanted(&self, label: &str, wanted: bool) {
        let mut wants = self.wants.lock().unwrap();
        if wanted {
            wants.insert(label.to_owned());
        } else {
            wants.remove(label);
        }
        self.enabled.store(!wants.is_empty(), Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn set_audio_capture(window: tauri::WebviewWindow, state: tauri::State<'_, AudioState>, enabled: bool) {
    state.set_wanted(window.label(), enabled);
}

#[cfg(windows)]
struct Shared {
    /// Mono ring of the latest samples.
    ring: Vec<f32>,
    pos: usize,
    last_data: Option<Instant>,
}

#[cfg(not(windows))]
pub fn spawn(_app: AppHandle, _enabled: Arc<AtomicBool>) {
    log::info!("system-audio capture is unavailable on this platform; visuals use the built-in beat");
}

#[cfg(windows)]
pub fn spawn(app: AppHandle, enabled: Arc<AtomicBool>) {
    std::thread::spawn(move || loop {
        if !enabled.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(300));
            continue;
        }
        if let Err(e) = run_capture(&app, &enabled) {
            log::warn!("audio capture stopped: {e}");
        }
        // Device changed / failed: back off, then rebuild the stream.
        std::thread::sleep(Duration::from_secs(2));
    });
}

#[cfg(windows)]
fn run_capture(app: &AppHandle, enabled: &AtomicBool) -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    let host = cpal::default_host();
    let device = host.default_output_device().ok_or("no output device")?;
    let device_name = device.name().unwrap_or_default();
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    let channels = supported.channels() as usize;
    let sample_rate = supported.sample_rate().0 as f32;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();

    let shared = Arc::new(Mutex::new(Shared { ring: vec![0.0; FFT_SIZE], pos: 0, last_data: None }));
    let failed = Arc::new(AtomicBool::new(false));

    let push = {
        let shared = shared.clone();
        move |mono: &mut dyn Iterator<Item = f32>| {
            let mut s = shared.lock().unwrap();
            for v in mono {
                let p = s.pos;
                s.ring[p] = v;
                s.pos = (p + 1) % FFT_SIZE;
            }
            s.last_data = Some(Instant::now());
        }
    };
    let on_err = {
        let failed = failed.clone();
        move |e: cpal::StreamError| {
            log::warn!("audio stream error: {e}");
            failed.store(true, Ordering::Relaxed);
        }
    };

    let stream = match format {
        cpal::SampleFormat::F32 => {
            device.build_input_stream(
                &config,
                move |data: &[f32], _| {
                    push(&mut data.chunks(channels).map(|c| c.iter().sum::<f32>() / channels as f32))
                },
                on_err,
                None,
            )
        }
        cpal::SampleFormat::I16 => {
            device.build_input_stream(
                &config,
                move |data: &[i16], _| {
                    push(&mut data.chunks(channels).map(|c| {
                        c.iter().map(|&v| v as f32 / i16::MAX as f32).sum::<f32>() / channels as f32
                    }))
                },
                on_err,
                None,
            )
        }
        other => return Err(format!("unsupported sample format {other:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    log::info!("audio loopback on '{device_name}' @ {sample_rate} Hz");

    let mut analyzer = Analyzer::new(sample_rate);
    let mut buf = vec![0.0f32; FFT_SIZE];
    let mut last_device_check = Instant::now();
    loop {
        let t0 = Instant::now();
        if !enabled.load(Ordering::Relaxed) || failed.load(Ordering::Relaxed) {
            return Ok(());
        }
        // Follow the user switching speakers/headphones (checked every 2 s; enumeration is not free).
        if last_device_check.elapsed() > Duration::from_secs(2) {
            last_device_check = Instant::now();
            if let Some(d) = cpal::default_host().default_output_device()
                && d.name().unwrap_or_default() != device_name
            {
                return Ok(());
            }
        }
        let fresh = {
            let s = shared.lock().unwrap();
            let fresh = s.last_data.is_some_and(|t| t.elapsed() < Duration::from_millis(300));
            if fresh {
                // Unroll the ring so buf is oldest → newest.
                let (a, b) = s.ring.split_at(s.pos);
                buf[..b.len()].copy_from_slice(b);
                buf[b.len()..].copy_from_slice(a);
            }
            fresh
        };
        // WASAPI loopback delivers nothing during silence; send nothing so the UI can fall back.
        if fresh {
            let frame = analyzer.analyze(&buf);
            let _ = app.emit("audio-frame", frame);
        }
        if let Some(rest) = FRAME.checked_sub(t0.elapsed()) {
            std::thread::sleep(rest);
        }
    }
}

#[cfg(windows)]
struct Analyzer {
    fft: Arc<dyn rustfft::Fft<f32>>,
    window: Vec<f32>,
    /// FFT bin range for each band.
    edges: Vec<(usize, usize)>,
    smooth: [f32; BANDS],
    gain_peak: f32,
    bass_avg: f32,
    last_beat: Instant,
}

#[cfg(windows)]
impl Analyzer {
    fn new(sample_rate: f32) -> Self {
        let fft = rustfft::FftPlanner::new().plan_fft_forward(FFT_SIZE);
        let window = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos())
            .collect();
        let hz_per_bin = sample_rate / FFT_SIZE as f32;
        let (lo, hi) = (32.0f32, 16_000.0f32.min(sample_rate / 2.0));
        let edges = (0..BANDS)
            .map(|b| {
                let f0 = lo * (hi / lo).powf(b as f32 / BANDS as f32);
                let f1 = lo * (hi / lo).powf((b + 1) as f32 / BANDS as f32);
                let a = (f0 / hz_per_bin).floor().max(1.0) as usize;
                let z = ((f1 / hz_per_bin).ceil() as usize).max(a + 1).min(FFT_SIZE / 2);
                (a, z)
            })
            .collect();
        Self {
            fft,
            window,
            edges,
            smooth: [0.0; BANDS],
            gain_peak: 0.05,
            bass_avg: 0.0,
            last_beat: Instant::now(),
        }
    }

    fn analyze(&mut self, samples: &[f32]) -> Frame {
        use rustfft::num_complex::Complex;
        let mut spec: Vec<Complex<f32>> =
            samples.iter().zip(&self.window).map(|(s, w)| Complex { re: s * w, im: 0.0 }).collect();
        self.fft.process(&mut spec);

        let mut raw = [0.0f32; BANDS];
        for (b, &(a, z)) in self.edges.iter().enumerate() {
            let sum: f32 = spec[a..z].iter().map(|c| c.norm()).sum();
            let mag = sum / (z - a) as f32 / FFT_SIZE as f32;
            // dB → 0..1 over a 60 dB window, with a gentle tilt so highs aren't always dim.
            let db = 20.0 * (mag + 1e-9).log10() + b as f32 * 0.9;
            raw[b] = ((db + 72.0) / 60.0).clamp(0.0, 1.0);
        }

        // Automatic gain: quiet tracks still fill the range.
        let peak = raw.iter().cloned().fold(0.0, f32::max);
        self.gain_peak = if peak > self.gain_peak { peak } else { self.gain_peak * 0.995 + peak * 0.005 };
        let gain = 0.85 / self.gain_peak.max(0.25);

        for b in 0..BANDS {
            let v = (raw[b] * gain).min(1.0);
            let k = if v > self.smooth[b] { 0.55 } else { 0.18 };
            self.smooth[b] += (v - self.smooth[b]) * k;
        }
        let avg = |a: usize, z: usize| self.smooth[a..z].iter().sum::<f32>() / (z - a) as f32;
        let bass = avg(0, 3);

        // Beat: bass jumps clearly above its recent average.
        let raw_bass = (raw[0] + raw[1] + raw[2]) / 3.0 * gain;
        let beat = raw_bass > self.bass_avg * 1.25 + 0.06
            && raw_bass > 0.35
            && self.last_beat.elapsed() > Duration::from_millis(240);
        if beat {
            self.last_beat = Instant::now();
        }
        self.bass_avg += (raw_bass - self.bass_avg) * 0.04;

        Frame {
            bands: self.smooth,
            level: avg(0, BANDS),
            bass,
            mid: avg(3, 10),
            treble: avg(10, BANDS),
            beat,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_stays_on_while_any_window_wants_it() {
        let st = AudioState::default();
        st.set_wanted("main", true);
        st.set_wanted("screen-2", true);
        st.set_wanted("main", false);
        assert!(st.enabled.load(Ordering::Relaxed), "second window still wants audio");
        st.set_wanted("screen-2", true);
        st.set_wanted("screen-2", false);
        assert!(!st.enabled.load(Ordering::Relaxed));
    }
}
