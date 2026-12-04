/// <reference lib="webworker" />
/**
 * ol-webgpu worker: turns render instructions into GPU buffers and builds the
 * hit index, with the Rust/WASM core (JS fallback if wasm cannot load).
 */
import {type Core, LARGE_MEMORY_BYTES, compileWasm, loadCore} from '../wasm/core.js';
import {type KeptInstructions, lodMessages, responseTransferables, runBuild, runIndex} from './build.js';
import type {BuildRequest, BuildResponse, IndexMessage, InitMessage, LodMessage, ReadyMessage} from './protocol.js';

declare const self: DedicatedWorkerGlobalScope;

let core: Core | null = null;
let module: WebAssembly.Module | null = null;
let resolveInit: (url: string) => void;
const initUrl = new Promise<string>((r) => (resolveInit = r));
let coreReady: Promise<void> = (async () => {
  try {
    // the main thread sends the wasm URL so bundlers resolve it once
    module = await compileWasm(await initUrl);
    core = await loadCore(module);
    self.postMessage({type: 'ready', engine: 'wasm'} satisfies ReadyMessage);
  } catch (e) {
    core = null;
    self.postMessage({type: 'ready', engine: 'js', error: String(e)} satisfies ReadyMessage);
  }
})();

/** Milliseconds without a build after which a large instance is replaced. */
const IDLE = 5000;
let idleTimer = 0;

/**
 * The memory of a wasm instance only grows, so after the buffers of a
 * large layer were built it would stay that large for good. Nothing is
 * kept in it between builds: when no build came for a while, a large
 * instance makes way for a new one and its memory goes back to the system.
 */
function recycleWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = self.setTimeout(() => {
    if (core && module && core.memoryBytes > LARGE_MEMORY_BYTES) {
      const fresh = loadCore(module);
      coreReady = fresh.then(
        (c) => {
          core = c;
        },
        () => {}, // the instance on hand keeps working
      );
    }
  }, IDLE);
}

/**
 * The lines of a build with fewer vertices (see `lodMessages`), one
 * resolution at a time: builds that were asked meanwhile go first.
 * @param instances the floats of the line buffers of the build, counted before they left
 */
async function sendLods(req: BuildRequest, response: BuildResponse, lines: Float32Array | null | undefined, builder: Core | null, instances: number) {
  if (!req.lods) {
    return;
  }
  const done: LodMessage = {type: 'lod', id: req.id, resolution: 0, lines: null, starts: null, last: true, time: 0};
  if (!builder || !lines || !instances || response.error) {
    self.postMessage(done);
    return;
  }
  // a segment is an instance of 11 numbers and the custom ones
  const full = instances / (11 + req.customSize);
  try {
    for (const message of lodMessages(req, lines, full, builder)) {
      const l = message.lines;
      self.postMessage(message, l ? [l.indices.buffer as ArrayBuffer, l.vertices.buffer as ArrayBuffer, l.instances.buffer as ArrayBuffer] : []);
      if (!message.last) {
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
  } catch {
    // the layer draws the lines as they are
    self.postMessage(done);
  }
}

self.onmessage = async (event: MessageEvent<BuildRequest | InitMessage>) => {
  const req = event.data;
  if (req.type === 'init') {
    resolveInit(req.wasmUrl);
    return;
  }
  await coreReady;
  // the buffers go out first: the layer is drawn while the hit index is made
  const kept: Partial<KeptInstructions> = {};
  const builder = core;
  const response = runBuild(req, builder, kept);
  const segments = response.lines ? response.lines.instances.length : 0;
  if (response.indexFollows && !response.error) {
    self.postMessage(response, responseTransferables(response));
    const {index, time} = runIndex(req, kept as KeptInstructions, builder!);
    if (!index && module) {
      // as after a build that failed: the next one gets a new instance
      coreReady = loadCore(module).then(
        (c) => {
          core = c;
        },
        () => {},
      );
    }
    recycleWhenIdle();
    self.postMessage({type: 'index', id: req.id, index, time} satisfies IndexMessage, index ? [index.buffer as ArrayBuffer] : []);
    await sendLods(req, response, kept.lines, index ? builder : null, segments);
    recycleWhenIdle();
    return;
  }
  response.indexFollows = false;
  if (response.error && core && module) {
    // whatever went wrong (out of memory, mostly), the next build gets a new instance
    coreReady = loadCore(module).then(
      (c) => {
        core = c;
      },
      () => {},
    );
  }
  recycleWhenIdle();
  self.postMessage(response, responseTransferables(response));
  await sendLods(req, response, kept.lines, builder, segments);
  recycleWhenIdle();
};
