// Minimal types for the parts of kuroshiro we use (the packages ship none).
declare module 'kuroshiro' {
  export default class Kuroshiro {
    init(analyzer: unknown): Promise<void>
    convert(
      text: string,
      options: { to: 'romaji' | 'hiragana' | 'katakana'; mode?: 'normal' | 'spaced' | 'okurigana' | 'furigana'; romajiSystem?: 'nippon' | 'passport' | 'hepburn' },
    ): Promise<string>
  }
}

declare module 'kuroshiro-analyzer-kuromoji' {
  export default class KuromojiAnalyzer {
    constructor(options?: { dictPath?: string })
  }
}

declare module 'kuromoji/src/loader/BrowserDictionaryLoader.js' {
  const Loader: {
    prototype: { loadArrayBuffer: (url: string, done: (err: unknown, buf: ArrayBuffer | null) => void) => void }
  }
  export default Loader
}
