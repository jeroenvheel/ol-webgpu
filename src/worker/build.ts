/**
 * One build: render instructions in, GPU buffers and the hit index out.
 * Runs in the worker, and on the main thread when the worker is unavailable.
 */
import type {Core} from '../wasm/core.js';
import {buildLinesJs, buildPointsJs, buildPolygonsJs} from './fallback.js';
import type {BufferSet, BuildRequest, BuildResponse, LodMessage} from './protocol.js';

function transferables(set: BufferSet | null): ArrayBuffer[] {
  return set ? [set.indices.buffer as ArrayBuffer, set.vertices.buffer as ArrayBuffer, set.instances.buffer as ArrayBuffer] : [];
}

/** The buffers of a response, for `postMessage`. */
export function responseTransferables(response: BuildResponse): ArrayBuffer[] {
  return [
    ...transferables(response.points),
    ...transferables(response.lines),
    ...transferables(response.polygons),
    ...transferables(response.edges ?? null),
    ...(response.index ? [response.index.buffer as ArrayBuffer] : []),
  ];
}

/**
 * The rings of polygons as line instructions, for the soft edge of fills:
 * `[custom.., rings, count per ring.., (x, y)..]` per polygon becomes
 * `[custom.., count, (x, y, 0)..]` per ring. Every ring has the fill on its
 * left: outer rings (the first of a polygon) go counterclockwise, holes
 * clockwise, turned around when they come the other way.
 */
export function edgeInstructions(polygons: Float32Array, customSize: number): Float32Array {
  const out = new Float32Array(Math.ceil(polygons.length * 1.5) + 16);
  let at = 0;
  let i = 0;
  const n = polygons.length;
  while (i + customSize < n) {
    const custom = i;
    const rings = polygons[i + customSize];
    let counts = i + customSize + 1;
    let coords = counts + rings;
    if (!(rings >= 0) || coords > n) {
      break;
    }
    for (let r = 0; r < rings; r++, counts++) {
      const count = polygons[counts];
      const end = coords + count * 2;
      if (!(count >= 0) || end > n) {
        return out.subarray(0, at);
      }
      // twice the area, positive for a counterclockwise ring
      let area = 0;
      for (let k = coords, j = end - 2; k < end; j = k, k += 2) {
        area += polygons[j] * polygons[k + 1] - polygons[k] * polygons[j + 1];
      }
      const forward = area >= 0 === (r === 0);
      for (let c = 0; c < customSize; c++) {
        out[at++] = polygons[custom + c];
      }
      out[at++] = count;
      for (let k = 0; k < count; k++) {
        const p = forward ? coords + k * 2 : end - 2 - k * 2;
        out[at++] = polygons[p];
        out[at++] = polygons[p + 1];
        out[at++] = 0;
      }
      coords = end;
    }
    i = coords;
  }
  return out.subarray(0, at);
}

/**
 * The hit index of a build made with `indexLater`, from the instructions
 * that build kept.
 * @return the index (null: it could not be built) and the milliseconds it took
 */
export function runIndex(req: BuildRequest, kept: KeptInstructions, core: Core): {index: Float32Array | null; time: number} {
  const t0 = performance.now();
  let index: Float32Array | null = null;
  try {
    index = core.buildIndex(kept.points, kept.lines, kept.polygons, req.customSize, req.refOffset, req.indexTransform!);
    core.resetIndex();
  } catch {
    // picking is without this build: the layer is drawn all the same
  }
  return {index, time: performance.now() - t0};
}

/** Lines with fewer segments than this are drawn as they are at every resolution. */
export const LOD_MIN_SEGMENTS = 20_000;
/** Lines for a resolution are kept when they have at most this share of the segments of the finer ones. */
const LOD_WORTH = 0.6;
/** Every resolution of the ladder is this many times the one before: two a zoom level. */
const LOD_FINER = 3;
const LOD_COARSER = 6;

/**
 * The lines of a build with fewer vertices, for coarser views. A stroke is
 * a quad per segment, and most of what a frame of lines or outlines costs is
 * their number; in a view in which a vertex is less than half a pixel from
 * the line without it, it does not show (ol's Canvas layers leave such
 * vertices out too).
 *
 * The ladder: the resolution of the build, up to `LOD_COARSER` times twice
 * as coarse and up to `LOD_FINER` times twice as fine. Lines for a
 * resolution are for the views from there to the next one that has lines,
 * so their tolerance is half a pixel at that resolution. They are kept when
 * they are worth it: `LOD_WORTH` of the segments of the next finer ones at
 * most, and all of them together not more than the lines themselves (which
 * is what they cost in memory, at most). The resolution of the build goes
 * first, as that is the view there is, then the coarser ones, which are small.
 *
 * Each `next()` makes the lines of one resolution, so the worker can do
 * builds in between; the last message has `last`.
 */
export function* lodMessages(req: BuildRequest, lines: Float32Array, full: number, core: Core): Generator<LodMessage> {
  const lods = req.lods!;
  const invert = req.invert as [number, number, number, number, number, number];
  const kept = new Map<number, number>();
  let budget = full;
  /** @return the segments left at step `j` of the ladder, and the message when they are worth keeping */
  const make = (j: number): {segments: number; message: LodMessage | null} => {
    const t0 = performance.now();
    const resolution = lods.resolution * 2 ** j;
    const tolerance = (0.5 * resolution) / lods.pixelRatio;
    // the next finer lines there are
    let finer = full;
    let nearest = -Infinity;
    for (const [k, segments] of kept) {
      if (k < j && k > nearest) {
        nearest = k;
        finer = segments;
      }
    }
    const made = core.simplifiedLines(lines, req.customSize, invert, tolerance * tolerance, Math.min(finer * LOD_WORTH, budget), lods.starts);
    if (!made.set) {
      return {segments: made.segments, message: null};
    }
    kept.set(j, made.segments);
    budget -= made.segments;
    return {
      segments: made.segments,
      message: {type: 'lod', id: req.id, resolution, lines: made.set, starts: made.starts, last: false, time: performance.now() - t0},
    };
  };
  if (full >= LOD_MIN_SEGMENTS) {
    for (let j = 0; j <= LOD_COARSER; j++) {
      const {segments, message} = make(j);
      if (message) {
        yield message;
      }
      if (segments * 50 < full || segments < LOD_MIN_SEGMENTS / 10) {
        break; // nothing to gain from coarser ones
      }
    }
    for (let j = -1; j >= -LOD_FINER; j--) {
      const {message} = make(j);
      if (!message) {
        break; // the finer ones have more segments still
      }
      yield message;
    }
  }
  yield {type: 'lod', id: req.id, resolution: 0, lines: null, starts: null, last: true, time: 0};
}

/** The instructions of a build, for the hit index that is made after its buffers went out. */
export interface KeptInstructions {
  points: Float32Array | null;
  lines: Float32Array | null;
  polygons: Float32Array | null;
}

/**
 * @param core the wasm core, or null to build with ol's JS code (no hit index then)
 * @param indexLater an object to keep the instructions in: the hit index is
 *     then not made here but with `runIndex` (the response has `indexFollows`)
 * @return the response; a failed build has `error` set
 */
export function runBuild(req: BuildRequest, core: Core | null, indexLater?: Partial<KeptInstructions>): BuildResponse {
  const timings: Record<string, number> = {};
  const time = <T>(name: string, fn: () => T): T => {
    const t0 = performance.now();
    const r = fn();
    timings[name] = performance.now() - t0;
    return r;
  };
  const response: BuildResponse = {
    type: 'build',
    id: req.id,
    points: null,
    lines: null,
    polygons: null,
    index: null,
    engine: core ? 'wasm' : 'js',
    timings,
  };
  try {
    const points = req.points ? new Float32Array(req.points) : null;
    const lines = req.lines ? new Float32Array(req.lines) : null;
    const polygons = req.polygons ? new Float32Array(req.polygons) : null;
    const invert = req.invert as [number, number, number, number, number, number];
    // the point instances are the point instructions, which go back as they came
    response.points = points && time('points', () => buildPointsJs(points, req.customSize));
    if (indexLater) {
      indexLater.lines = lines; // also for the lines with fewer vertices (see `lodMessages`)
    }
    const later = !!indexLater && !!core && !!req.indexTransform;
    if (later) {
      // the point instances leave with the response: the index is made of a copy
      Object.assign(indexLater!, {points: points && points.slice(), lines, polygons});
      response.indexFollows = true;
    }
    if (core) {
      const built = core.buildAll(points, lines, polygons, req.customSize, invert, later ? null : req.indexTransform, req.refOffset, timings);
      response.lines = built.lines;
      response.polygons = built.polygons;
      response.index = built.index;
      if (req.edges && polygons) {
        response.edges = time('edges', () => core.buildLines(edgeInstructions(polygons, req.customSize), req.customSize, invert));
      }
    } else {
      if (req.edges && polygons) {
        response.edges = time('edges', () => buildLinesJs(edgeInstructions(polygons, req.customSize), req.customSize, invert));
      }
      response.lines = lines && time('lines', () => buildLinesJs(lines, req.customSize, invert));
      response.polygons = polygons && time('polygons', () => buildPolygonsJs(polygons, req.customSize));
    }
  } catch (e) {
    response.error = String((e as Error)?.stack ?? e);
  }
  return response;
}
