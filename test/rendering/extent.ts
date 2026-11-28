/**
 * The `extent` of a layer (`extent.html?layer=webgl2|webgpu`): nothing of
 * the layer is drawn or hit outside it, as with ol's Canvas layers. Result
 * in window.__extent: {name: {ok, detail}}.
 */
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import LineString from 'ol/geom/LineString.js';
import Point from 'ol/geom/Point.js';
import Polygon from 'ol/geom/Polygon.js';
import VectorSource from 'ol/source/Vector.js';
import {frame, renderersSettled} from './settled.js';
import WebGL2VectorLayer from '../../src/layer/WebGL2VectorLayer.js';
import WebGPUVectorLayer from '../../src/layer/WebGPUVectorLayer.js';

const params = new URLSearchParams(location.search);
const Layer = params.get('layer') === 'webgpu' ? WebGPUVectorLayer : WebGL2VectorLayer;

// resolution 1, centre 0,0: the pixel of (X, Y) is (128 + X, 128 - Y)
const EXTENT = [-60, -40, 60, 40];
// each kind of thing lies across an edge of the extent
const features = [
  // a fill over the left edge
  new Feature({geometry: new Polygon([[[-100, -30], [-20, -30], [-20, 30], [-100, 30], [-100, -30]]]), name: 'fill', kind: 'fill'}),
  // a stroke over the top edge
  new Feature({geometry: new LineString([[0, 0], [0, 100]]), name: 'stroke', kind: 'stroke'}),
  // a symbol on the right edge
  new Feature({geometry: new Point([60, 0]), name: 'symbol', kind: 'symbol'}),
  // a label on the bottom edge
  new Feature({geometry: new Point([0, -40]), name: 'label', kind: 'label', text: '████'}),
];
const style = [
  {filter: ['==', ['get', 'kind'], 'fill'], style: {'fill-color': '#d7191c'}},
  {filter: ['==', ['get', 'kind'], 'stroke'], style: {'stroke-color': '#2c7bb6', 'stroke-width': 16}},
  {filter: ['==', ['get', 'kind'], 'symbol'], style: {'circle-radius': 20, 'circle-fill-color': '#1a9641'}},
  {filter: ['==', ['get', 'kind'], 'label'], style: {'text-value': ['get', 'text'], 'text-font': 'bold 30px sans-serif', 'text-fill-color': '#404040'}},
];
const layer = new Layer({source: new VectorSource({features}), style: style as any, extent: EXTENT});
const view = new View({center: [0, 0], resolution: 1});
const map = new Map({target: 'map', pixelRatio: 1, controls: [], layers: [layer], view});

const settle = async () => {
  map.render();
  for (let i = 0; i < 5 || !(map.isRendered() && renderersSettled()); i++) {
    await frame();
    if (i > 600) {
      throw new Error('the map did not settle');
    }
  }
};
const probe = document.createElement('canvas').getContext('2d', {willReadFrequently: true})!;
probe.canvas.width = probe.canvas.height = 256;
/** The alpha at a coordinate of the map, of all its canvases together, and what is hit there. */
const at = (x: number, y: number) => {
  map.renderSync();
  probe.clearRect(0, 0, 256, 256);
  for (const canvas of document.querySelectorAll('#map canvas')) {
    probe.drawImage(canvas as HTMLCanvasElement, 0, 0);
  }
  const pixel = map.getPixelFromCoordinate([x, y]).map(Math.round);
  return {alpha: probe.getImageData(pixel[0], pixel[1], 1, 1).data[3], hits: map.getFeaturesAtPixel(pixel).map((f) => f.get('name'))};
};
// per kind: a place 5 units inside the extent and one 5 units outside it, both on the feature
const PLACES: Record<string, [number[], number[]]> = {
  fill: [[-55, 0], [-65, 0]],
  stroke: [[0, 35], [0, 45]],
  symbol: [[55, 0], [65, 0]],
  label: [[0, -35], [0, -45]],
};
const look = () => Object.fromEntries(Object.entries(PLACES).map(([kind, [inside, outside]]) => [kind, {inside: at(inside[0], inside[1]), outside: at(outside[0], outside[1])}]));
const cut = (seen: ReturnType<typeof look>) => Object.values(seen).every((s) => s.inside.alpha === 255 && s.outside.alpha === 0);
const whole = (seen: ReturnType<typeof look>) => Object.values(seen).every((s) => s.inside.alpha === 255 && s.outside.alpha === 255);

(async () => {
  const results: Record<string, {ok: boolean; detail: string}> = {};
  const check = (name: string, ok: boolean, detail: unknown) => (results[name] = {ok, detail: JSON.stringify(detail)});
  try {
    await settle();
    const first = look();
    check('fills, strokes, symbols and labels are cut off at the extent of the layer', cut(first), first);
    check(
      'what is outside the extent is not hit, what is inside is',
      Object.entries(first).every(([kind, s]) => s.inside.hits.join() === kind && s.outside.hits.length === 0),
      first,
    );

    // the extent turns with the view
    view.setRotation(Math.PI / 6);
    await settle();
    const turned = look();
    check('also in a view that is turned', cut(turned), turned);
    view.setRotation(0);

    // and stays where it is when the view moves and zooms
    view.setCenter([10, 5]);
    view.setResolution(0.8);
    await settle();
    const moved = look();
    check('and in a view that moved and zoomed', cut(moved), moved);
    view.setCenter([0, 0]);
    view.setResolution(1);

    // without an extent all of it is drawn again, and with another one that one counts
    layer.setExtent(undefined);
    await settle();
    const without = look();
    check('a layer that loses its extent is drawn whole', whole(without) && without.symbol.outside.hits.join() === 'symbol', without);
    layer.setExtent(EXTENT);
    await settle();
    const again = look();
    check('and is cut off again when it gets one', cut(again), again);
  } catch (e) {
    check('no error', false, String(e));
  }
  (window as any).__extent = results;
})();
