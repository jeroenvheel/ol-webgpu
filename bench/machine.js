// The numbers of one machine in one go: the benchmark (three runs), what of a
// frame is the fill and what the stroke, and what a frame costs with a quarter
// of the pixels and with thin strokes. Writes bench/machine-<date>-<gpu>.md, to compare
// GPUs with (see docs/benchmark.md).
//
// Usage: npm run bench:machine -- [--runs=3] [--quick (one run, no ol layer)]
//        [--channel=chrome] [--headed] [--browser-args=--use-angle=gl,…]
// On a laptop with two GPUs Chromium takes the integrated one, for WebGL and
// WebGPU alike; --browser-args=--force_high_performance_gpu takes the other.
// Takes 15 to 30 minutes. Close what else uses the GPU, and on a laptop plug
// it in: on battery the GPU is slowed down.
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
const flag = (name) => flags.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const quick = !!flag('quick');
const runs = quick ? 1 : Number(flag('runs')?.split('=')[1] ?? 3);
// passed on to every run as they are
const passOn = ['channel', 'headed', 'browser-args', 'timeout'].map(flag).filter(Boolean);

for (const name of ['ol_gpu_core.wasm', 'ol_gpu_shader.wasm']) {
  if (!existsSync(join(root, 'src', 'wasm', name))) {
    console.error(
      `src/wasm/${name} is not there. Build it with "npm run build:wasm" (needs Rust with the\n` +
        'wasm32-unknown-unknown target), or copy the two .wasm files of src/wasm/ from a machine that has them.',
    );
    process.exit(1);
  }
}

const KINDS = ['points', 'lines', 'polygons'];
const BACKENDS = ['webgl2', 'webgpu'];
let env = null;
const files = [];

/** One run of bench/run.js; its results, or null when it failed. */
function run(label, args) {
  process.stdout.write(`${label} … `);
  const t0 = Date.now();
  const out = spawnSync(process.execPath, ['bench/run.js', ...args, ...passOn], {cwd: root, encoding: 'utf8'});
  const text = `${out.stdout}\n${out.stderr}`;
  const file = /results written to (.*\.json)/.exec(text)?.[1]?.trim();
  let results = null;
  try {
    results = JSON.parse(readFileSync(file, 'utf8'));
    files.push(file.replace(/\\/g, '/').split('/').pop());
  } catch {
    // no results file
  }
  console.log(results?.error ? `failed: ${results.error}` : results ? `${((Date.now() - t0) / 1000).toFixed(0)} s` : 'failed: no results');
  env ??= results?.env ?? null;
  return results;
}

const median = (values) => {
  const v = values.filter((x) => typeof x === 'number' && isFinite(x)).sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : NaN;
};
const fmt = (x, digits = 0) => (typeof x === 'number' && isFinite(x) ? x.toFixed(digits) : 'failed');
const of = (results, kind, layer, field) => results?.layers?.[kind]?.[layer]?.[field];
const cell = (list, kind, layer, field, digits) => {
  const values = list.map((r) => of(r, kind, layer, field));
  const all = values.map((x) => fmt(x, digits)).join(' / ');
  return list.length > 1 ? `${fmt(median(values), digits)} (${all})` : all;
};
const only = (kind) => KINDS.map((k) => `--${k}=${k === kind ? '' : 0}`).filter((a) => !a.endsWith('='));

// 1. the benchmark
const bench = [];
for (let i = 0; i < runs; i++) {
  const layers = i === 0 && !quick ? 'ol,webgl2,webgpu' : 'webgl2,webgpu';
  bench.push(run(`benchmark, run ${i + 1} of ${runs} (${layers})`, [`--layers=${layers}`]));
}

// 2. what of a frame is the fill and what the stroke; 3. fewer pixels and thin strokes, with every
// vertex (with `simplify` fewer pixels are fewer vertices too)
const SPLIT = [
  ['polygons', 'fill only', ['--style=fill']],
  ['polygons', 'stroke only', ['--style=stroke']],
  ['polygons', 'fill and stroke, one colour and width 1', ['--style=simple']],
  ['polygons', 'stroke only, every vertex', ['--style=stroke', '--simplify=false']],
  ['polygons', 'stroke only, every vertex, a quarter of the pixels', ['--style=stroke', '--simplify=false', '--pixelRatio=0.5']],
  ['polygons', 'stroke only, every vertex, all strokes 1 px wide', ['--style=stroke', '--simplify=false', '--strokeWidth=1']],
  ['polygons', 'stroke only, every vertex, a vertex shader that does next to nothing', ['--style=stroke', '--simplify=false', '--floor=v']],
  ['polygons', 'stroke only, every vertex, a fragment shader that does next to nothing', ['--style=stroke', '--simplify=false', '--floor=f']],
  ['polygons', 'stroke only, every vertex, both', ['--style=stroke', '--simplify=false', '--floor=vf']],
  ['lines', 'one colour and width 1', ['--style=simple']],
  ['lines', 'every vertex', ['--simplify=false']],
  ['lines', 'every vertex, a quarter of the pixels', ['--simplify=false', '--pixelRatio=0.5']],
  ['lines', 'every vertex, all strokes 1 px wide', ['--simplify=false', '--strokeWidth=1']],
  ['lines', 'every vertex, a vertex shader that does next to nothing', ['--simplify=false', '--floor=v']],
  ['lines', 'every vertex, a fragment shader that does next to nothing', ['--simplify=false', '--floor=f']],
  ['lines', 'every vertex, both', ['--simplify=false', '--floor=vf']],
  ['points', 'one colour and radius 3', ['--style=simple']],
  ['points', 'a quarter of the pixels', ['--pixelRatio=0.5']],
];
const split = SPLIT.map(([kind, label, args]) => ({
  kind,
  label,
  results: run(`${kind}: ${label}`, ['--layers=webgl2,webgpu', ...only(kind), ...args]),
}));

// the report
const gpu = env?.gpu ?? 'unknown GPU';
const date = new Date().toISOString().slice(0, 10);
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {cwd: root, encoding: 'utf8'}).stdout?.trim() || 'unknown';
const md = [];
md.push(`# The benchmark on ${gpu} (${date})`, '');
md.push(`\`npm run bench:machine${flags.length ? ' -- ' + flags.join(' ') : ''}\` at \`${commit}\` (${version}).`, '');
md.push(`- GPU: ${gpu}`, `- WebGPU: ${env?.webgpu}`, `- Cores: ${env?.cores}`, `- Browser: ${env?.userAgent}`, '');
md.push('## The benchmark', '', `Milliseconds, lower is better.${runs > 1 ? ` The median of ${runs} runs, and the runs.` : ''}`, '');
md.push('| Data set | | WebGL2 | WebGPU |', '|---|---|---|---|');
for (const kind of KINDS) {
  const size = bench.find((r) => r?.sizes)?.sizes?.[kind];
  const name = `${size >= 1e6 ? size / 1e6 + 'M' : size / 1000 + 'k'} ${kind}`;
  for (const [field, label, digits] of [
    ['ready', 'ready', 0],
    ['stall', 'stall', 0],
    ['frame', 'frame', 1],
    ['pick', 'pick', 2],
  ]) {
    md.push(`| ${field === 'ready' ? name : ''} | ${label} | ${BACKENDS.map((b) => cell(bench, kind, b, field, digits)).join(' | ')} |`);
  }
}
const ol = bench.find((r) => of(r, 'points', 'ol', 'ready') !== undefined);
if (ol) {
  md.push('', "ol's `WebGLVector` layer, one run:", '', '| Data set | ready | frame | pick |', '|---|---|---|---|');
  for (const kind of KINDS) {
    md.push(`| ${kind} | ${fmt(of(ol, kind, 'ol', 'ready'))} | ${fmt(of(ol, kind, 'ol', 'frame'), 1)} | ${fmt(of(ol, kind, 'ol', 'pick'), 2)} |`);
  }
}
md.push('', '## What a frame is made of', '', 'A frame while the view moves, in milliseconds, one run each.', '');
md.push('| Data set | Setup | WebGL2 | WebGPU |', '|---|---|---|---|');
for (const kind of ['polygons', 'lines', 'points']) {
  md.push(`| ${kind} | as the benchmark | ${BACKENDS.map((b) => cell(bench, kind, b, 'frame', 1)).join(' | ')} |`);
  for (const row of split.filter((s) => s.kind === kind)) {
    md.push(`| | ${row.label} | ${BACKENDS.map((b) => fmt(of(row.results, kind, b, 'frame'), 1)).join(' | ')} |`);
  }
}
md.push(
  '',
  '"Every vertex" is `simplify: false`. "A quarter of the pixels" is the same map at a pixel ratio of',
  '0.5: what a frame loses there is the cost of pixels (the fragment shaders), what is left that of',
  'the vertices and of the frame itself. The shaders that do next to nothing draw plain quads in one',
  'colour: what a frame loses with them is the most a lighter stroke shader can give on this GPU.',
  '',
  `Results of the runs: ${files.map((f) => `\`${f}\``).join(', ')} (not committed).`,
  '',
);

// 'ANGLE (AMD, AMD Radeon R9 200 Series (0x…) Direct3D11 …, D3D11)' becomes 'amd-radeon-r9-200-series'
const slug = (/ANGLE \([^,]+, ([^,(]+)/.exec(gpu)?.[1] ?? gpu)
  .replace(/[^a-z0-9]+/gi, '-')
  .replace(/^-|-$/g, '')
  .toLowerCase()
  .slice(0, 40);
const file = join(root, 'bench', `machine-${date}-${slug || 'gpu'}.md`);
writeFileSync(file, md.join('\n'));
console.log(`\n${md.join('\n')}\nreport written to ${file}`);
