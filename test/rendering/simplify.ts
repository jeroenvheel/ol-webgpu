/**
 * Strokes with fewer vertices (`simplify.html?layer=webgl2|webgpu`): a layer
 * of many segments gets its lines again with the vertices left out that do
 * not show at a resolution, after its build, and draws those where they
 * fit. Result in window.__simplify: {name: {ok, detail}}.
 */
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import LineString from 'ol/geom/LineString.js';
import Polygon from 'ol/geom/Polygon.js';
import VectorSource from 'ol/source/Vector.js';
import {frame, renderersSettled} from './settled.js';
import WebGL2VectorLayer from '../../src/layer/WebGL2VectorLayer.js';
import WebGPUVectorLayer from '../../src/layer/WebGPUVectorLayer.js';

const params = new URLSearchParams(location.search);
const Layer = params.get('layer') === 'webgpu' ? WebGPUVectorLayer : WebGL2VectorLayer;

// resolution 1, centre 0,0: the pixel of (X, Y) is (128 + X, 128 - Y)
const CORNERS = 32;
/** A ring of `CORNERS` corners: at a radius of 3 they are 0.6 apart. */
const ring = (cx: number, cy: number, radius: number) => {
  const out: number[][] = [];
  for (let k = 0; k <= CORNERS; k++) {
    const a = ((k % CORNERS) / CORNERS) * 2 * Math.PI;
    out.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return out;
};
const makeFeatures = () => {
  const features: Feature[] = [];
  // 30 by 30 rings, 8 apart: 28 800 segments
  for (let i = 0; i < 30; i++) {
    for (let j = 0; j < 30; j++) {
      features.push(new Feature({geometry: new Polygon([ring(-116 + i * 8, -116 + j * 8, 3)]), name: `ring ${i},${j}`, kind: (i + j) % 2}));
    }
  }
  // a line that is straight but for a tenth of a pixel, and one that is not: 2 000 segments each
  const wave = (y: number, height: number) => {
    const out: number[][] = [];
    for (let k = 0; k <= 2000; k++) {
      out.push([-120 + k * 0.12, y + height * Math.sin(k / 8)]);
    }
    return out;
  };
  features.push(new Feature({geometry: new LineString(wave(124, 0.1)), name: 'flat', kind: 2}));
  features.push(new Feature({geometry: new LineString(wave(-124, 2)), name: 'wave', kind: 2}));
  return features;
};
const SEGMENTS = 30 * 30 * CORNERS + 2 * 2000;
const STYLE = {
  'fill-color': ['match', ['get', 'kind'], 0, '#fdae6188', 1, '#abd9e988', '#00000000'],
  'stroke-color': ['match', ['get', 'kind'], 0, '#d7191c', 1, '#2c7bb6', '#1a9641'],
  'stroke-width': 1.5,
};

const view = new View({center: [0, 0], resolution: 1});
const map = new Map({target: 'map', pixelRatio: 1, controls: [], layers: [], view});

/** Until the map is drawn, with the strokes with fewer vertices of its layers in. */
const settle = async () => {
  map.render();
  const pending = () => map.getLayers().getArray().some((l: any) => l.getRenderer()?.lodsPending);
  for (let i = 0; i < 5 || !(map.isRendered() && renderersSettled()) || pending(); i++) {
    await frame();
    if (i > 900) {
      throw new Error('the map did not settle');
    }
  }
  map.renderSync();
};
const probe = document.createElement('canvas').getContext('2d', {willReadFrequently: true})!;
probe.canvas.width = probe.canvas.height = 256;
const image = () => {
  map.renderSync();
  probe.clearRect(0, 0, 256, 256);
  for (const canvas of document.querySelectorAll('#map canvas')) {
    probe.drawImage(canvas as HTMLCanvasElement, 0, 0);
  }
  return probe.getImageData(0, 0, 256, 256).data;
};
/** The share of the pixels of two images that differ clearly, and how much the images differ on average (0 to 255). */
const differ = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  let pixels = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
    pixels += d > 96 ? 1 : 0;
    sum += d;
  }
  return {clearly: +((pixels / (a.length / 4)) * 100).toFixed(3), mean: +(sum / (a.length / 4)).toFixed(3), drawn: a.some((v) => v > 0)};
};
const add = (options: Record<string, unknown> = {}, features = makeFeatures(), style: unknown = STYLE) => {
  map.getLayers().clear();
  const layer = new Layer({source: new VectorSource({features}), style: style as any, ...options});
  map.addLayer(layer);
  return layer;
};
const state = (layer: any) => {
  const r = layer.getRenderer();
  return {lods: r.strokeLods as Array<{resolution: number; segments: number}>, drawn: r.strokeLodDrawn as number, pending: r.lodsPending as boolean};
};
const VIEWS: Record<string, [number[], number]> = {built: [[0, 0], 1], in16: [[3, 3], 1 / 16], out4: [[0, 0], 4]};
const show = (name: string) => {
  view.setCenter(VIEWS[name][0]);
  view.setResolution(VIEWS[name][1]);
};

(async () => {
  const results: Record<string, {ok: boolean; detail: string}> = {};
  const check = (name: string, ok: boolean, detail: unknown) => (results[name] = {ok, detail: JSON.stringify(detail)});
  try {
    // every vertex in every view: what the others are compared with
    const plain = add({simplify: false});
    const every: Record<string, Uint8ClampedArray> = {};
    for (const name of Object.keys(VIEWS)) {
      show(name);
      await settle();
      every[name] = image();
    }
    const off = state(plain);
    check('without `simplify` the lines are drawn as they are', off.lods.length === 0 && off.drawn === 0 && !off.pending, off);

    show('built');
    const layer = add();
    await settle();
    const made = state(layer);
    const own = made.lods.find((l) => l.resolution === 1);
    check(
      'a layer of many segments gets lines with fewer vertices after its build',
      !!own && own.segments * 2 < SEGMENTS && made.lods.every((l, i) => i === 0 || (l.resolution > made.lods[i - 1].resolution && l.segments < made.lods[i - 1].segments)),
      {segments: SEGMENTS, ...made},
    );
    check('all of them together are not more than the lines themselves', made.lods.reduce((sum, l) => sum + l.segments, 0) <= SEGMENTS, made.lods);
    check('the view of the build is drawn with them', made.drawn === 1, made);
    const built = differ(image(), every.built);
    check('and looks as with every vertex', built.drawn && built.clearly < 1 && built.mean < 20, built);
    const pixel = map.getPixelFromCoordinate([-116 + 3, -116]);
    const hits = map.getFeaturesAtPixel(pixel).map((f) => f.get('name'));
    check('the features are hit where they are', hits.join() === 'ring 0,0', hits);

    show('in16');
    await settle();
    const near = state(layer);
    const nearDiffers = differ(image(), every.in16);
    check('a view much finer than they are for is drawn with every vertex', near.drawn === 0 && nearDiffers.drawn && nearDiffers.clearly === 0 && nearDiffers.mean === 0, {...near, ...nearDiffers});

    show('out4');
    await settle();
    const far = state(layer);
    const farDiffers = differ(image(), every.out4);
    check('a coarser view with the ones for it, or those of the build', far.drawn >= 1 && far.drawn <= 4 && farDiffers.drawn && farDiffers.clearly < 1 && farDiffers.mean < 20, {...far, ...farDiffers});
    check('no build was needed for the other views', (layer.getRenderer() as any).builds === 1, (layer.getRenderer() as any).builds);

    // more features: the lines with fewer vertices are those of the new build
    show('built');
    layer.getSource()!.addFeature(new Feature({geometry: new Polygon([ring(124, 124, 3)]), name: 'more', kind: 0}));
    await settle();
    const more = state(layer);
    const moreOwn = more.lods.find((l) => l.resolution === 1);
    check('after a change of the features they are made again', !!own && !!moreOwn && moreOwn.segments > own.segments && more.drawn === 1, more);

    // a z-index: the parts of the lines per number are those of the lines with fewer vertices
    const zStyle = {...STYLE, 'z-index': ['get', 'kind'], 'stroke-width': 3};
    const overlapping = () => {
      const features = makeFeatures();
      // rings of the other kind half over each of the first row: which is on top shows
      for (let i = 0; i < 30; i++) {
        features.push(new Feature({geometry: new Polygon([ring(-116 + i * 8 + 3, -116, 3)]), name: `over ${i}`, kind: (i + 1) % 2}));
      }
      return features;
    };
    add({simplify: false}, overlapping(), zStyle);
    await settle();
    const zEvery = image();
    const zLayer = add({}, overlapping(), zStyle);
    await settle();
    const z = state(zLayer);
    const zLevels = ((zLayer.getRenderer() as any).buffers.strokeLods as Array<{levels: unknown[] | null}>).map((l) => l.levels?.length ?? 0);
    const zDiffers = differ(image(), zEvery);
    check(
      'with a z-index they are drawn number by number too',
      z.drawn === 1 && zLevels.length > 0 && zLevels.every((n) => n === 3) && zDiffers.drawn && zDiffers.clearly < 1 && zDiffers.mean < 20,
      {...z, levels: zLevels, ...zDiffers},
    );

    // a dash runs on with every vertex
    const dashed = add({}, makeFeatures(), {...STYLE, 'stroke-line-dash': [4, 4]});
    await settle();
    const dash = state(dashed);
    check('strokes with a dash keep every vertex', dash.lods.length === 0 && dash.drawn === 0 && !dash.pending, dash);

    // a small layer has nothing to gain
    const small = add({}, makeFeatures().slice(0, 100));
    await settle();
    const few = state(small);
    check('a layer of few segments is drawn as it is', few.lods.length === 0 && few.drawn === 0 && !few.pending, few);
  } catch (e) {
    check('no error', false, String((e as Error)?.stack ?? e));
  }
  (window as any).__simplify = results;
})();
