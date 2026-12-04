/**
 * Lines with fewer vertices for coarser views: what the core leaves out,
 * which resolutions get lines of their own, and how they reach the layer.
 */
import {beforeAll, describe, expect, it, vi} from 'vitest';
import {type Core, mapLineStarts} from '../../src/wasm/core.js';
import {LOD_MIN_SEGMENTS, lodMessages} from '../../src/worker/build.js';
import {WorkerClient} from '../../src/worker/client.js';
import type {BuildRequest, LodMessage} from '../../src/worker/protocol.js';
import {loadTestCore} from './helpers.js';

let core: Core;
beforeAll(async () => {
  core = await loadTestCore();
});

const IDENTITY: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
/** Floats of a line instance without its custom attributes. */
const INSTANCE = 11;

/** Instructions of lines with one custom attribute (their number): attribute, vertex count, x, y, m per vertex. */
const instructions = (lines: number[][][]) => {
  const out: number[] = [];
  lines.forEach((line, i) => {
    out.push(i, line.length);
    for (const [x, y] of line) {
      out.push(x, y, 0);
    }
  });
  return new Float32Array(out);
};
/** A line along x of `n` segments of length 1 that goes `height` up and down. */
const zigzag = (n: number, height: number, y = 0) => Array.from({length: n + 1}, (_, k) => [k, y + (k % 2) * height]);
/** The vertex counts of the lines in instructions with one custom attribute. */
const counts = (data: Float32Array) => {
  const out: number[] = [];
  for (let i = 0; i + 1 < data.length; i += 2 + data[i + 1] * 3) {
    out.push(data[i + 1]);
  }
  return out;
};

describe('Core.simplifiedLines', () => {
  it('leaves out the vertices within the tolerance and builds the buffers of what is left', () => {
    const data = instructions([zigzag(100, 0.1), zigzag(100, 5, 20)]);
    const made = core.simplifiedLines(data, 1, IDENTITY, 0.5 * 0.5, Infinity);
    // the first line becomes one segment, the second keeps all hundred
    expect(made.segments).toBe(101);
    expect(made.set!.instances.length).toBe(101 * (INSTANCE + 1));
    expect(made.starts).toBeNull();
  });

  it('gives no buffers when more segments are left than is worth it', () => {
    const data = instructions([zigzag(100, 0.1), zigzag(100, 5, 20)]);
    const made = core.simplifiedLines(data, 1, IDENTITY, 0.5 * 0.5, 100);
    expect(made.segments).toBe(101);
    expect(made.set).toBeNull();
    // and the core is as it was: a build after it has its own buffers only
    expect(core.buildLines(instructions([zigzag(3, 5)]), 1, IDENTITY).instances.length).toBe(3 * (INSTANCE + 1));
  });

  it('measures the tolerance in the units of the transform', () => {
    const data = instructions([zigzag(100, 0.1)]);
    // ten times as large: the corners are a whole unit from the line
    const made = core.simplifiedLines(data, 1, [10, 0, 0, 10, 0, 0], 0.5 * 0.5, Infinity);
    expect(made.segments).toBe(100);
  });

  it('gives the starts of the draw levels in segments of the lines with fewer vertices', () => {
    const data = instructions([zigzag(100, 0.1), zigzag(100, 5, 20), zigzag(50, 0.1, 40)]);
    const made = core.simplifiedLines(data, 1, IDENTITY, 0.5 * 0.5, Infinity, new Uint32Array([0, 100, 200, 250]));
    expect(Array.from(made.starts!)).toEqual([0, 1, 101, 102]);
  });
});

describe('mapLineStarts', () => {
  it('maps the first segment of a line to the first segment of that line', () => {
    const original = instructions([zigzag(4, 0), zigzag(6, 0), [[0, 0]], zigzag(2, 0)]);
    const simplified = instructions([zigzag(1, 0), zigzag(2, 0), [[0, 0]], zigzag(2, 0)]);
    expect(counts(original)).toEqual([5, 7, 1, 3]);
    // starts at the lines, and one past the last
    expect(Array.from(mapLineStarts(original, simplified, 1, new Uint32Array([0, 4, 10, 12])))).toEqual([0, 1, 3, 5]);
  });

  it('gives the end for starts past the lines', () => {
    const original = instructions([zigzag(4, 0)]);
    const simplified = instructions([zigzag(1, 0)]);
    expect(Array.from(mapLineStarts(original, simplified, 1, new Uint32Array([0, 4, 4, 9])))).toEqual([0, 1, 1, 1]);
  });
});

describe('lodMessages', () => {
  const request = (lines: Float32Array, resolution = 1): BuildRequest => ({
    type: 'build',
    id: 7,
    points: null,
    lines: lines.buffer as ArrayBuffer,
    polygons: null,
    customSize: 1,
    refOffset: 0,
    invert: IDENTITY,
    indexTransform: null,
    lods: {resolution, pixelRatio: 1, starts: null},
  });
  const segmentsOf = (m: LodMessage) => m.lines!.instances.length / (INSTANCE + 1);
  /** Lines of 100 segments, in groups of four: two with corners 0.2 high, one 0.8 and one 3, so each resolution leaves more out. */
  const terrain = (lines: number) => instructions(Array.from({length: lines}, (_, i) => zigzag(100, [0.2, 0.2, 0.8, 3][i % 4], i * 50)));

  it('makes nothing for few segments, and says that it is done', () => {
    const data = terrain(10);
    const messages = [...lodMessages(request(data), data, 1000, core)];
    expect(messages).toEqual([{type: 'lod', id: 7, resolution: 0, lines: null, starts: null, last: true, time: 0}]);
  });

  it('makes lines for the resolution of the build first, then coarser, and ends with `last`', () => {
    const data = terrain(300);
    const full = 300 * 100;
    expect(full).toBeGreaterThanOrEqual(LOD_MIN_SEGMENTS);
    const messages = [...lodMessages(request(data), data, full, core)];
    const made = messages.filter((m) => m.lines);
    expect(messages.map((m) => m.last)).toEqual([...made.map(() => false), true]);
    expect(messages.every((m) => m.id === 7)).toBe(true);
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(made[0].resolution).toBe(1);
    // each is worth it next to the finer one it comes after
    const byResolution = [...made].sort((a, b) => a.resolution - b.resolution);
    let finer = full;
    for (const m of byResolution) {
      expect(segmentsOf(m)).toBeLessThanOrEqual(finer * 0.6);
      finer = segmentsOf(m);
    }
    // and all together are not more than the lines themselves
    expect(made.reduce((sum, m) => sum + segmentsOf(m), 0)).toBeLessThanOrEqual(full);
  });

  it('takes the tolerance from the resolution of the build and the pixel ratio', () => {
    const data = terrain(300);
    const coarse = [...lodMessages(request(data, 8), data, 300 * 100, core)].filter((m) => m.lines);
    const fine = [...lodMessages(request(data, 1), data, 300 * 100, core)].filter((m) => m.lines);
    const at = (list: LodMessage[], resolution: number) => list.find((m) => m.resolution === resolution);
    expect(at(coarse, 8)).toBeDefined();
    expect(segmentsOf(at(coarse, 8)!)).toBeLessThan(segmentsOf(at(fine, 1)!));
    const dense = request(data, 8);
    dense.lods!.pixelRatio = 8;
    const sharp = [...lodMessages(dense, data, 300 * 100, core)].filter((m) => m.lines);
    // 8 device pixels a pixel at resolution 8 is what resolution 1 is at 1
    expect(segmentsOf(at(sharp, 8)!)).toBe(segmentsOf(at(fine, 1)!));
  });

  it('makes nothing when no vertex can be left out', () => {
    const data = instructions(Array.from({length: 300}, (_, i) => zigzag(100, 400, i * 1000)));
    const messages = [...lodMessages(request(data), data, 300 * 100, core)];
    expect(messages.filter((m) => m.lines).map((m) => m.resolution)).toEqual([]);
    expect(messages[messages.length - 1].last).toBe(true);
  });
});

describe('WorkerClient and the lines with fewer vertices', () => {
  class FakeWorker extends EventTarget {
    messages: {type: string}[] = [];
    postMessage(message: {type: string}) {
      this.messages.push(message);
    }
    terminate() {}
    answer(data: unknown) {
      const event = new Event('message') as Event & {data: unknown};
      event.data = data;
      this.dispatchEvent(event);
    }
    fail() {
      const event = new Event('error') as Event & {message: string};
      event.message = 'gone';
      this.dispatchEvent(event);
    }
  }
  const setup = () => {
    const worker = new FakeWorker();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = new WorkerClient({wasmUrl: 'core.wasm'}, {createWorker: () => worker as unknown as Worker, loadCore: () => loadTestCore()});
    return {worker, client};
  };
  const request = (lods = true): Omit<BuildRequest, 'type' | 'id'> => ({
    points: null,
    lines: instructions([zigzag(4, 0)]).buffer as ArrayBuffer,
    polygons: null,
    customSize: 1,
    refOffset: 0,
    invert: IDENTITY,
    indexTransform: null,
    ...(lods ? {lods: {resolution: 1, pixelRatio: 1, starts: null}} : {}),
  });
  const answer = (sent: BuildRequest) => ({type: 'build', id: sent.id, points: null, lines: null, polygons: null, index: null, engine: 'wasm', timings: {}});
  const lod = (sent: BuildRequest, resolution: number, last = false): LodMessage => ({type: 'lod', id: sent.id, resolution, lines: null, starts: null, last, time: 0});

  it('gives them as they come, until the last', async () => {
    const {worker, client} = setup();
    const got: LodMessage[] = [];
    const build = client.build(request(), undefined, (m) => got.push(m));
    const sent = worker.messages.find((m) => m.type === 'build') as BuildRequest;
    worker.answer(answer(sent));
    await build;
    worker.answer(lod(sent, 1));
    worker.answer(lod(sent, 2));
    worker.answer(lod(sent, 0, true));
    worker.answer(lod(sent, 4));
    expect(got.map((m) => [m.resolution, m.last])).toEqual([[1, false], [2, false], [0, true]]);
  });

  it('says that none come when the worker fails before the last', async () => {
    const {worker, client} = setup();
    const got: LodMessage[] = [];
    const build = client.build(request(), undefined, (m) => got.push(m));
    const sent = worker.messages.find((m) => m.type === 'build') as BuildRequest;
    worker.answer(answer(sent));
    await build;
    worker.answer(lod(sent, 1));
    worker.fail();
    expect(got.map((m) => m.last)).toEqual([false, true]);
    expect(got[1].lines).toBeNull();
  });

  it('says that none come for a build on the main thread', async () => {
    const {worker, client} = setup();
    worker.fail();
    const got: LodMessage[] = [];
    await client.build(request(), undefined, (m) => got.push(m));
    expect(got.map((m) => [m.lines, m.last])).toEqual([[null, true]]);
  });
});
