/**
 * `thinStrokes` (`thin.html?layer=webgl2|webgpu`): a stroke narrower than a
 * pixel has the ink of its width wherever it runs. Result in window.__thin:
 * {name: {ok, detail}}.
 */
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import LineString from 'ol/geom/LineString.js';
import VectorSource from 'ol/source/Vector.js';
import {frame, renderersSettled} from './settled.js';
import WebGL2VectorLayer from '../../src/layer/WebGL2VectorLayer.js';
import WebGPUVectorLayer from '../../src/layer/WebGPUVectorLayer.js';

const params = new URLSearchParams(location.search);
const Layer = params.get('layer') === 'webgpu' ? WebGPUVectorLayer : WebGL2VectorLayer;

// Resolution 1, centre 0,0: the pixel of (X, Y) is (128 + X, 128 - Y), so a
// line at a whole Y runs between two rows of pixels and one at Y + 0.5 over
// the middle of a row.
const LINES = [
  {name: 'between two rows', y: 100, width: 0.5},
  {name: 'a quarter off', y: 80.25, width: 0.5},
  {name: 'over a row', y: 60.5, width: 0.5},
  {name: 'a quarter of a pixel wide', y: 40, width: 0.25},
  {name: 'a quarter wide, over a row', y: 20.5, width: 0.25},
  {name: 'three pixels wide', y: -20, width: 3},
  {name: 'a pixel wide, a third off', y: -40.33, width: 1},
];
/** The lines from `x` on, 100 long. */
const lines = (x: number) => LINES.map(({y, width}) => new Feature({geometry: new LineString([[x, y], [x + 100, y]]), width}));
const style = {'stroke-color': '#000000', 'stroke-width': ['get', 'width']};
const even = new Layer({source: new VectorSource({features: lines(-115)}), style, thinStrokes: true});
const plain = new Layer({source: new VectorSource({features: lines(15)}), style});
const map = new Map({target: 'map', pixelRatio: 1, controls: [], layers: [even, plain], view: new View({center: [0, 0], resolution: 1})});

(async () => {
  const results: Record<string, {ok: boolean; detail: string}> = {};
  const check = (name: string, ok: boolean, detail: unknown) => (results[name] = {ok, detail: JSON.stringify(detail)});
  try {
    map.render();
    for (let i = 0; i < 5 || !(map.isRendered() && renderersSettled()); i++) {
      await frame();
      if (i > 600) {
        throw new Error('the layers did not settle');
      }
    }
    map.renderSync();
    const probe = document.createElement('canvas').getContext('2d', {willReadFrequently: true})!;
    probe.canvas.width = 256;
    probe.canvas.height = 256;
    for (const canvas of document.querySelectorAll('#map canvas')) {
      probe.drawImage(canvas as HTMLCanvasElement, 0, 0);
    }
    const data = probe.getImageData(0, 0, 256, 256).data;
    /** The alphas of the rows around a line, of the columns in its middle (not its ends). */
    const rows = (x: number, y: number) => {
      const out: number[][] = [];
      for (let row = Math.floor(128 - y) - 4; row <= Math.floor(128 - y) + 4; row++) {
        out.push(Array.from({length: 60}, (_, k) => data[(row * 256 + 128 + x + 20 + k) * 4 + 3]));
      }
      return out;
    };
    /** The ink of a line: its alpha over its length, in pixels. */
    const ink = (x: number, y: number) => Math.round((rows(x, y).flat().reduce((sum, a) => sum + a, 0) / 255 / 60) * 1000) / 1000;
    const measured = LINES.map((line) => ({...line, even: ink(-115, line.y), plain: ink(15, line.y)}));
    const thin = measured.filter((m) => m.width < 1);

    check(
      'with thinStrokes a stroke narrower than a pixel has the ink of its width wherever it runs',
      thin.every((m) => Math.abs(m.even - m.width) <= 0.03),
      thin.map((m) => [m.name, m.width, m.even]),
    );
    // what the option is for: without it the same stroke is lighter or darker by where it runs
    const half = measured.filter((m) => m.width === 0.5).map((m) => m.plain);
    check('without it the ink of such a stroke differs with where it runs', Math.max(...half) - Math.min(...half) > 0.25, thin.map((m) => [m.name, m.width, m.plain]));
    const wide = LINES.filter((line) => line.width >= 1);
    check(
      'a stroke of a pixel or more has the same pixels with and without',
      wide.every((line) => JSON.stringify(rows(-115, line.y)) === JSON.stringify(rows(15, line.y))) && measured.filter((m) => m.width >= 1).every((m) => Math.abs(m.plain - m.width) <= 0.03),
      measured.filter((m) => m.width >= 1).map((m) => [m.name, m.width, m.even, m.plain]),
    );
  } catch (e) {
    check('thinStrokes page finished', false, String(e));
  }
  (window as any).__thin = results;
})();
