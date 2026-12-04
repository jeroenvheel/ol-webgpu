/** Messages between the main thread and the ol-webgpu worker. */
import type {GeneratedBuffers} from '../wasm/core.js';

export interface BuildRequest {
  type: 'build';
  id: number;
  /** Render instructions per geometry kind (null when the style has no such pass). */
  points: ArrayBuffer | null;
  lines: ArrayBuffer | null;
  polygons: ArrayBuffer | null;
  /** Also make the rings of the polygons as lines, for the soft edge of fills (see `buildStylePasses`). */
  edges?: boolean;
  customSize: number;
  refOffset: number;
  /** Inverse of the transform used to create the instructions. */
  invert: number[];
  /** Instruction space → hit index space (isotropic pixels at build time); null = no index. */
  indexTransform: number[] | null;
  /**
   * Also make the lines with fewer vertices, for views in which the ones
   * left out do not show (see `lodMessages`): they come after the buffers
   * and the hit index, in a `LodMessage` each.
   */
  lods?: {
    /** The resolution of the view the build is for. */
    resolution: number;
    pixelRatio: number;
    /** Where the features of each `z-index` start, in segments of the lines (see render/levels.ts). */
    starts: Uint32Array | null;
  };
}

/** The buffers of one geometry kind. */
export type BufferSet = GeneratedBuffers;

export interface BuildResponse {
  type: 'build';
  id: number;
  points: BufferSet | null;
  lines: BufferSet | null;
  polygons: BufferSet | null;
  /** The rings of the polygons as lines (when asked for). */
  edges?: BufferSet | null;
  /** Serialized hit index (see crates/core/src/index.rs). */
  index: Float32Array | null;
  /** The hit index is still being built and comes in an `IndexMessage`: the buffers do not wait for it. */
  indexFollows?: boolean;
  /** 'wasm' or 'js' (fallback). */
  engine: 'wasm' | 'js';
  timings: Record<string, number>;
  error?: string;
}

/** The hit index of a build whose buffers went ahead (`indexFollows`). */
export interface IndexMessage {
  type: 'index';
  id: number;
  /** null: it could not be built. */
  index: Float32Array | null;
  /** Milliseconds it took. */
  time: number;
}

/** The lines of a build with fewer vertices, for views of `resolution` and coarser (see `BuildRequest.lods`). */
export interface LodMessage {
  type: 'lod';
  id: number;
  resolution: number;
  /** null with `last`, when there is nothing more. */
  lines: BufferSet | null;
  /** `BuildRequest.lods.starts` in the segments of these lines. */
  starts: Uint32Array | null;
  /** Nothing comes after this one. */
  last: boolean;
  /** Milliseconds it took. */
  time: number;
}

export interface ReadyMessage {
  type: 'ready';
  engine: 'wasm' | 'js';
  error?: string;
}

export interface InitMessage {
  type: 'init';
  wasmUrl: string;
}
