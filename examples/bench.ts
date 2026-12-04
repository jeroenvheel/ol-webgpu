/**
 * Benchmark: CPU pipeline stages (ol JS vs Rust/WASM) and end-to-end layers.
 * Results are printed on the page and exposed as `window.__bench` for
 * `npm run bench` (bench/run.js).
 */
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import type Feature from 'ol/Feature.js';
import type BaseLayer from 'ol/layer/Base.js';
import WebGLVectorLayer from 'ol/layer/WebGLVector.js';
import MixedGeometryBatch from 'ol/render/webgl/MixedGeometryBatch.js';
import {convertStyleToShaders} from 'ol/render/webgl/VectorStyleRenderer.js';
import {
  generateLineStringRenderInstructions,
  generatePointRenderInstructions,
  generatePolygonRenderInstructions,
  getCustomAttributesSize,
} from 'ol/render/webgl/renderinstructions.js';
import VectorSource from 'ol/source/Vector.js';
import {create as createTransform, makeInverse, scale, translate} from 'ol/transform.js';
import LabelsArray from 'ol/webgl/LabelsArray.js';
import {loadCore} from '../src/wasm/core.js';
import {buildLinesJs, buildPointsJs, buildPolygonsJs} from '../src/worker/fallback.js';
import {benchStyle, makeLines, makePoints, makePolygons} from './synthetic.js';
import {layerFactories} from './layers.js';
import {ShaderBuilder} from 'ol/render/webgl/ShaderBuilder.js';

const params = new URLSearchParams(location.search);
const sizes = {
  points: Number(params.get('points') ?? 1_000_000),
  lines: Number(params.get('lines') ?? 200_000),
  polygons: Number(params.get('polygons') ?? 100_000),
};
const layerNames = (params.get('layers') ?? 'ol').split(',').filter(Boolean);
// style variants to isolate shader costs: full | fill | stroke | simple
const styleVariant = params.get('style') ?? 'full';
const baseStyle: any =
  styleVariant === 'fill'
    ? {'fill-color': benchStyle['fill-color']}
    : styleVariant === 'stroke'
      ? {'stroke-color': benchStyle['stroke-color'], 'stroke-width': benchStyle['stroke-width']}
      : styleVariant === 'simple'
        ? {'fill-color': '#1b9e77aa', 'stroke-color': '#d95f02', 'stroke-width': 1, 'circle-radius': 3, 'circle-fill-color': '#7570b3'}
        : benchStyle;
// &strokeWidth=1: every stroke that wide, to see what the width of a stroke costs
const strokeWidth = params.get('strokeWidth');
const style: any = strokeWidth && 'stroke-width' in baseStyle ? {...baseStyle, 'stroke-width': Number(strokeWidth)} : baseStyle;
// &scale=0.5: a map of half the width and half the height (at the zoom of the benchmark most of the data is
// still in view then: for what the pixels cost see &pixelRatio)
const mapScale = Number(params.get('scale') ?? 1);
if (mapScale !== 1) {
  const el = document.getElementById('map')!;
  const box = el.getBoundingClientRect();
  el.style.width = box.width * mapScale + 'px';
  el.style.height = box.height * mapScale + 'px';
}
// &pixelRatio=0.5: the same map with a quarter of the pixels (and strokes half as wide in them), to see what
// the pixels cost. With `simplify` fewer pixels also mean fewer vertices: add &simplify=false to see the pixels alone.
const pixelRatio = params.has('pixelRatio') ? Number(params.get('pixelRatio')) : undefined;
// &floor=v|f|vf: the stroke shaders with a vertex (v) or a fragment (f) shader that does next to nothing:
// plain quads 4 px wide in one colour, without joins and caps. The frame that is left is what any
// stroke shader costs at least on this GPU; what a frame loses is the most a lighter shader can give.
const floor = params.get('floor') ?? '';
if (floor) {
  const cut = (source: string | null, body: string) => source && source.slice(0, source.lastIndexOf('void main(void)')) + 'void main(void) {' + body + '}';
  const proto = ShaderBuilder.prototype as any;
  if (floor.includes('v')) {
    const vertex = proto.getStrokeVertexShader;
    proto.getStrokeVertexShader = function () {
      return cut(
        vertex.call(this),
        `
  float startEndRatio = a_localPosition.x * 0.5 + 0.5;
  vec2 segmentStartPx = worldToPx(a_segmentStart);
  vec2 segmentEndPx = worldToPx(a_segmentEnd);
  vec2 tangentPx = normalize(segmentEndPx - segmentStartPx);
  vec2 normalPx = vec2(-tangentPx.y, tangentPx.x);
  vec2 positionPx = mix(segmentStartPx, segmentEndPx, startEndRatio) + (tangentPx * a_localPosition.x - normalPx * a_localPosition.y) * 2.0;
  gl_Position = pxToScreen(positionPx);
  v_segmentStartPx = segmentStartPx;
  v_segmentEndPx = segmentEndPx;
  v_angleStart = -1.0;
  v_angleEnd = -1.0;
  v_width = 2.0;
  v_hitColor = vec4(1.0);
  v_distancePx = 0.0;
  v_measureStart = 0.0;
  v_measureEnd = 0.0;
`,
      );
    };
  }
  if (floor.includes('f')) {
    const fragment = proto.getStrokeFragmentShader;
    proto.getStrokeFragmentShader = function () {
      return cut(fragment.call(this), ' gl_FragColor = vec4(0.8, 0.2, 0.1, 1.0) * u_globalAlpha; ');
    };
  }
}
const logEl = document.getElementById('log')!;
const lines: string[] = [];
function log(s: string) {
  lines.push(s);
  logEl.textContent = lines.join('\n');
  console.log(s);
}

function time<T>(fn: () => T): [T, number] {
  const t0 = performance.now();
  const r = fn();
  return [r, performance.now() - t0];
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

function glInfo() {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) {
    return 'no webgl2';
  }
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

/** Forces the GPU to finish by reading a pixel of the map's layer canvases. */
const syncCanvas = document.createElement('canvas');
syncCanvas.width = syncCanvas.height = 1;
const syncCtx = syncCanvas.getContext('2d', {willReadFrequently: true})!;
function gpuSync() {
  for (const c of document.querySelectorAll('#map canvas')) {
    syncCtx.drawImage(c as HTMLCanvasElement, 0, 0, 1, 1, 0, 0, 1, 1);
  }
  syncCtx.getImageData(0, 0, 1, 1);
}

async function stageBench(name: string, features: Feature[], kind: 'points' | 'lines' | 'polygons') {
  const out: Record<string, number> = {};
  const batch = new MixedGeometryBatch();
  out.batch = time(() => batch.addFeatures(features))[1];

  const shaders = convertStyleToShaders(style, {});
  const customAttributes: Record<string, any> = {
    hitColor: {size: 2, callback: () => [0, 0]},
  };
  for (const s of shaders) {
    Object.assign(customAttributes, s.attributes);
  }
  const customSize = getCustomAttributesSize(customAttributes);
  const transform = createTransform();
  scale(transform, 1 / 2e7, 1 / 2e7);
  translate(transform, 0, 0);
  const invert = makeInverse(createTransform(), transform);
  const labels = new LabelsArray();

  let instr: Float32Array;
  if (kind === 'points') {
    [instr, out.instructions] = time(() =>
      generatePointRenderInstructions(batch.pointBatch, new Float32Array(0), labels, customAttributes, transform),
    );
  } else if (kind === 'lines') {
    [instr, out.instructions] = time(() =>
      generateLineStringRenderInstructions(batch.lineStringBatch, new Float32Array(0), labels, customAttributes, transform),
    );
  } else {
    [instr, out.instructions] = time(() =>
      generatePolygonRenderInstructions(batch.polygonBatch, new Float32Array(0), labels, customAttributes, transform),
    );
  }

  const core = await loadCore();
  const js = {points: buildPointsJs, lines: buildLinesJs, polygons: buildPolygonsJs}[kind];
  const rs = {
    points: (i: Float32Array, c: number) => core.buildPoints(i, c),
    lines: (i: Float32Array, c: number) => core.buildLines(i, c, invert),
    polygons: (i: Float32Array, c: number) => core.buildPolygons(i, c),
  }[kind];
  // warm-up both, then take the best of 3
  js(instr, customSize, invert);
  rs(instr, customSize);
  out.tessellateJs = Infinity;
  out.tessellateWasm = Infinity;
  for (let k = 0; k < 3; k++) {
    out.tessellateJs = Math.min(out.tessellateJs, time(() => js(instr, customSize, invert))[1]);
    out.tessellateWasm = Math.min(out.tessellateWasm, time(() => rs(instr, customSize))[1]);
  }

  // hit index (Rust) build + queries
  const refOffset = 0;
  const [index, buildTime] = time(() =>
    core.buildIndex(
      kind === 'points' ? instr : null,
      kind === 'lines' ? instr : null,
      kind === 'polygons' ? instr : null,
      customSize,
      refOffset,
    ),
  );
  out.indexBuildWasm = buildTime;
  out.indexBytesMB = (index.byteLength / 1e6);
  const queries = 1000;
  const [, qt] = time(() => {
    for (let q = 0; q < queries; q++) {
      core.queryIndex(Math.random() * 1.8 - 0.9, Math.random() * 0.9 - 0.45, 1e-4);
    }
  });
  out.indexQueryWasm = qt / queries;

  log(`${name}: ${Object.entries(out).map(([k, v]) => `${k}=${v.toFixed(k === 'indexQueryWasm' ? 4 : 1)}`).join('  ')}`);
  return out;
}

async function layerBench(layerName: string, features: Feature[]) {
  const target = document.getElementById('map')!;
  const source = new VectorSource({useSpatialIndex: false});
  const [, addTime] = time(() => source.addFeatures(features));
  const layer: BaseLayer = layerFactories[layerName]({source, style, smoothFill: params.get('smooth') === 'true', simplify: params.get('simplify') !== 'false'});
  const view = new View({center: [0, 0], zoom: 1});
  const map = new Map({target, layers: [], view, pixelRatio});
  await nextFrame();

  const t0 = performance.now();
  // the longest time the page got no frame while the layer was made
  let stall = 0;
  let lastTick = t0;
  let watching = true;
  const tick = () => {
    const now = performance.now();
    stall = Math.max(stall, now - lastTick);
    lastTick = now;
    if (watching) {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
  map.addLayer(layer);
  await new Promise<void>((resolve) => map.once('rendercomplete', () => resolve()));
  watching = false;
  stall = Math.max(stall, performance.now() - lastTick);
  gpuSync();
  const ready = performance.now() - t0;

  // The strokes with fewer vertices come in after the first frame (see the `simplify`
  // option): the frames are timed with them, as a map draws most of its frames.
  const renderer: any = (layer as any).getRenderer?.();
  const l0 = performance.now();
  while (renderer?.lodsPending && performance.now() - l0 < 15000) {
    await nextFrame();
  }
  const lods = renderer?.lodsPending === undefined ? 0 : performance.now() - l0;
  if (renderer?.strokeLods?.length) {
    console.log(`  ${layerName}: strokes with fewer vertices at ${renderer.strokeLods.map((l: any) => `${(l.resolution / view.getResolution()!).toFixed(3)}x: ${l.segments}`).join(", ")}`);
  }

  // frame time while interacting (no buffer rebuild)
  view.beginInteraction();
  const frames = 30;
  let frameTotal = 0;
  for (let i = 0; i < frames; i++) {
    view.setCenter([i * 1000, 0]);
    const f0 = performance.now();
    map.renderSync();
    gpuSync();
    frameTotal += performance.now() - f0;
    await nextFrame();
  }
  view.endInteraction();

  // picking: first pick right away, then wait until the picker has measured
  // data-driven sizes (ol-webgpu layers only), then the steady state
  const size = map.getSize()!;
  const center = [size[0] / 2, size[1] / 2];
  const p0 = performance.now();
  map.forEachFeatureAtPixel(center, () => true);
  const pickFirst = performance.now() - p0;
  const w0 = performance.now();
  while (renderer?.isPickingReady && !renderer.isPickingReady((map as any).frameState_) && performance.now() - w0 < 20_000) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const pickReady = renderer?.isPickingReady ? performance.now() - w0 : 0;

  let pickTotal = 0;
  let hits = 0;
  const picks = 200;
  for (let i = 0; i < picks; i++) {
    const pixel = [Math.random() * size[0], Math.random() * size[1]];
    const p0 = performance.now();
    map.forEachFeatureAtPixel(pixel, () => {
      hits++;
      return true;
    });
    pickTotal += performance.now() - p0;
  }

  map.setTarget(undefined);
  map.dispose();
  layer.dispose();
  (window as any).gc?.();
  await nextFrame();
  const out = {sourceAdd: addTime, ready, stall, lods, strokeLod: renderer?.strokeLodDrawn ?? 0, frame: frameTotal / frames, pickFirst, pickReady, pick: pickTotal / picks, pickHits: hits};
  log(`  ${layerName}: ${Object.entries(out).map(([k, v]) => `${k}=${v.toFixed(2)}`).join('  ')}`);
  return out;
}

async function main() {
  const results: any = {
    env: {userAgent: navigator.userAgent, gpu: glInfo(), webgpu: 'gpu' in navigator, cores: navigator.hardwareConcurrency},
    sizes,
    stages: {},
    layers: {},
  };
  (window as any).__benchPartial = results; // read by bench/run.js if the page dies
  log(`GPU: ${results.env.gpu}   WebGPU: ${results.env.webgpu}`);
  const datasets: Array<['points' | 'lines' | 'polygons', () => Feature[]]> = [
    ['points', () => makePoints(sizes.points)],
    ['lines', () => makeLines(sizes.lines)],
    ['polygons', () => makePolygons(sizes.polygons)],
  ];
  for (const [kind, make] of datasets) {
    if (!sizes[kind]) {
      continue;
    }
    let features: Feature[] | null = make();
    results.stages[kind] = await stageBench(`${kind} (${sizes[kind]})`, features, kind);
    results.layers[kind] = {};
    for (const name of layerNames) {
      console.log(`  ${name}: running`);
      results.layers[kind][name] = await layerBench(name, features);
    }
    features = null;
    (window as any).gc?.();
    await nextFrame();
  }
  (window as any).__bench = results;
  log('done');
}

main().catch((e) => {
  log(`ERROR ${e?.stack ?? e}`);
  (window as any).__bench = {error: String(e?.stack ?? e)};
});
