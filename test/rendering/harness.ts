/**
 * Loads one synced upstream case (`?case=name&layer=...`) and exposes
 * `window.__olgpuSettled()` so the runner can wait until ol-webgpu renderers
 * have built their buffers and drawn them.
 */
import 'ol/ol.css';
import {renderersSettled} from './settled.js';

const params = new URLSearchParams(location.search);
const name = params.get('case');

(window as any).__olgpuSettled = () => renderersSettled();

if (!(window as any).render) {
  // opened manually in a browser: no runner
  (window as any).render = (opts: unknown) => console.log('render()', opts);
}

const cases = import.meta.glob(['./cases/*/main.js', './cases-webgpu/*/main.js']);
const load = cases[`./cases/${name}/main.js`] ?? cases[`./cases-webgpu/${name}/main.js`];
if (!load) {
  document.body.textContent = `unknown case ${name}`;
} else {
  load().catch((e) => {
    console.error(e);
    (window as any).render({error: String(e?.stack ?? e)});
  });
}
