import type { VisualizerDef } from '../lib/types'
import aura from './aura'
import spikes from './spikes'
import tunnel from './tunnel'
import voxels from './voxels'
import vortex from './vortex'

export const VISUALIZERS: VisualizerDef[] = [aura, tunnel, spikes, voxels, vortex]

export const visualizerById = (id: string | null | undefined) => VISUALIZERS.find((v) => v.id === id) ?? null
