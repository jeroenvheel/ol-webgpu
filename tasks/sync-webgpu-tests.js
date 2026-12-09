// Copies rendering cases of OpenLayers' WebGPU renderer (the `webgpu-renderer`
// branch, not released) into test/rendering/cases-webgpu. They draw flat
// styles with `ol/layer/Vector`, so they also run with the ol-webgpu layers
// and with ol's Canvas layer of the installed ol (see
// test/rendering/vectorLayer.ts). The imports are rewritten to `ol` from npm,
// the check for WebGPU is taken out (the WebGL2 layer needs none), and so is
// the wait for the internals of upstream's renderer: the runner waits for
// ours.
//
// Usage: npm run sync-webgpu-tests -- path/to/openlayers
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** The cases with flat styles on a vector layer that ol 10.11 can draw too. */
const CASES = [
  'webgpu-background',
  'webgpu-declutter-groups',
  'webgpu-layer-opacity',
  'webgpu-text-declutter',
  'webgpu-vector-antimeridian',
  'webgpu-vector-draw-order',
  'webgpu-vector-fill-stroke-order',
  'webgpu-vector-line-cap-join',
  'webgpu-vector-sharp-join',
  'webgpu-vector-thin-stroke-rotation',
  'webgpu-vector-z-index',
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const upstream = process.argv[2];
const src = upstream && join(upstream, 'test', 'rendering', 'cases');
if (!src || !existsSync(join(src, CASES[0]))) {
  console.error('usage: npm run sync-webgpu-tests -- path/to/openlayers (a checkout of the webgpu-renderer branch)');
  process.exit(1);
}
const commit = execFileSync('git', ['-C', upstream, 'rev-parse', '--short=10', 'HEAD'], {encoding: 'utf8'}).trim();
const dest = join(root, 'test', 'rendering', 'cases-webgpu');

rmSync(dest, {recursive: true, force: true});
for (const name of CASES) {
  const from = join(src, name);
  const to = join(dest, name);
  mkdirSync(to, {recursive: true});
  const main = readFileSync(join(from, 'main.js'), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/import\s+(\w+)\s+from\s+'(?:\.\.\/)+src\/ol\/layer\/Vector\.js';/, "import $1 from '../../vectorLayer.ts';")
    .replace(/import \{preferRenderer\} from '[^']+';\n/, '')
    .replace(/preferRenderer\('webgpu'\);\n\n?/, '')
    .replace(/'(?:\.\.\/)+src\/ol\//g, "'ol/")
    .replace('if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) {', 'if (false) {')
    .replace(/(function onComplete\(\) \{\n)[\s\S]*?( *map\.un\('rendercomplete', onComplete\);)/, '$1$2');
  for (const left of ['preferRenderer', 'navigator.gpu', '.helper', 'buffers_', '/src/ol/']) {
    if (main.includes(left)) {
      console.error(`${name}: "${left}" is still in main.js after rewriting it`);
      process.exit(1);
    }
  }
  writeFileSync(join(to, 'main.js'), `// synced from openlayers webgpu-renderer (${commit}) test/rendering/cases/${name}\n${main}`);
  // not every case has its image in the branch
  if (existsSync(join(from, 'expected.png'))) {
    cpSync(join(from, 'expected.png'), join(to, 'expected.png'));
  }
}
writeFileSync(join(dest, 'UPSTREAM_COMMIT'), `${commit}\n`);
console.log(`synced ${CASES.length} cases from openlayers webgpu-renderer ${commit}:\n  ${CASES.join('\n  ')}`);
