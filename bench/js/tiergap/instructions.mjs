// User instructions per kernel call, for comparing builds of Blood where wall-clock time can't resolve a difference.
//   sudo apt-get install -y linux-tools-$(uname -r); sudo sysctl -q kernel.perf_event_paranoid=1
//   node bench/js/tiergap/instructions.mjs --engines engines.json [--only a,b] [--calls 40] [--repeats 1] [--ref label] [--out FILE]
// One page load prepares the kernel and calls it 3 times, another calls it `calls` times more; the
// difference divided by `calls` is the cost of a call. Counts repeat to about 0.5% for one binary. They
// say nothing about time by themselves: report them as instructions, next to a timing table.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, or) => { const i = process.argv.indexOf('--' + name); return i < 0 ? or : process.argv[i + 1]; };
const engines = JSON.parse(fs.readFileSync(arg('engines', 'engines.json'), 'utf8')).filter((e) => !/chrome/.test(e.executablePath));
const kernels = fs.readFileSync(arg('kernels', path.join(here, 'kernels.js')), 'utf8');
// Standalone suites (e.g. exits-kernels.js) only provide the factories.
const runner = kernels.includes('globalThis.__tg') ? '' : fs.readFileSync(path.join(here, 'factories.js'), 'utf8');
const only = arg('only', '').split(',').filter(Boolean);
if (!engines.length) throw Error('no Blood engines');
const calls = +arg('calls', 40), repeats = +arg('repeats', 1), ref = arg('ref', engines[0].label), out = arg('out', '');
const available = [...kernels.matchAll(/^F\.(\w+) =/gm)].map((m) => m[1]);
const names = only.length ? only : available;
const labels = engines.map((e) => e.label);
const workers = +arg('jobs', 6);
if (![workers, calls, repeats].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('expected positive jobs, calls and repeats');
if (!names.length || names.some(n => !available.includes(n)) || new Set(names).size !== names.length) throw Error('unknown, empty or duplicate kernel selection');
if (!labels.includes(ref) || labels.some(l => !l) || new Set(labels).size !== labels.length) throw Error('expected unique labels and a known reference');
const fixtures = path.join(here, '..', 'fixtures');
const file = (name) => fs.readFileSync(path.join(fixtures, name), 'utf8');
const files = { '/richards.js': file('richards.js'), '/deltablue.js': file('deltablue.js'), '/react.js': file('react.js'), '/react-dom.js': file('react-dom.js'), '/kernels.js': kernels + '\n' + runner };
const html = `<!doctype html><meta charset="utf-8"><body><script>function BenchmarkSuite(){} function Benchmark(){} function alert(msg){throw Error(msg)}</script>
${Object.keys(files).map((f) => `<script src="${f}"></script>`).join('')}</body>`;
const server = http.createServer((q, s) => { s.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript'); s.end(q.url === '/' ? html : files[q.url] ?? ''); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
async function count(e, name, n) {
  const script = `(()=>{__tg.prepare('${name}');const warm=__tg.once('${name}', 3);return ${n} ? __tg.once('${name}', ${n})[1] : warm[1]})()`;
  const { stdout, stderr } = await run('perf', ['stat', '-x,', '-e', 'instructions:u', '--', e.executablePath, 'eval', url, '--wait-until', 'load', '--script', script, '--json'],
    { env: { ...process.env, ...e.env }, maxBuffer: 1 << 26 });
  const lines = stderr.split('\n').filter(l => l.includes(',instructions:u,'));
  const instructions = Number(lines[0]?.split(',')[0]);
  const { data } = JSON.parse(stdout);
  if (lines.length !== 1 || !(instructions > 0) || !Number.isFinite(instructions) || !Number.isFinite(data))
    throw Error('missing counter or numeric answer');
  return [instructions, data];
}
const jobs = [];
for (let r = 0; r < repeats; r++) for (const name of names) for (const e of engines) jobs.push({ name, e });
const table = Object.create(null), sums = Object.create(null);
let failed = false;
let next = 0;
// Counting is not disturbed by other processes, so several run at once.
await Promise.all(Array.from({ length: workers }, async () => {
  while (next < jobs.length) {
    const { name, e } = jobs[next++];
    try {
      const [[less, warm], [more, answer]] = [await count(e, name, 0), await count(e, name, calls)];
      if (more <= less) throw Error('no positive instruction delta');
      ((table[name] ??= Object.create(null))[e.label] ??= []).push((more - less) / calls);
      (sums[name] ??= new Set()).add(JSON.stringify([warm, answer]));
    } catch (x) { failed = true; console.error(name, e.label, String(x.stderr || x).slice(0, 200)); }
  }
}));
server.close();
if (failed) throw Error('incomplete instruction table');
for (const n of names) if (sums[n].size !== 1) throw Error(n + ': answers differ');
const mean = (xs) => xs.reduce((a, b) => a + b) / xs.length;
console.log(`thousand instructions per call of the kernel, and the ratio to ${ref}\n| kernel | ${labels.join(' | ')} | answers |\n|---|${labels.map(() => '---:').join('|')}|---|`);
for (const n of names) {
  const row = table[n];
  console.log(`| ${n} | ${labels.map(l => `${(mean(row[l]) / 1000).toFixed(1)} (${(mean(row[l]) / mean(row[ref])).toFixed(3)})`).join(' | ')} | agree |`);
}
const ratio = l => Math.exp(mean(names.map(n => Math.log(mean(table[n][l]) / mean(table[n][ref])))));
console.log(`| geometric mean | ${labels.map(l => ratio(l).toFixed(3)).join(' | ')} | |`);
if (out) fs.writeFileSync(out, JSON.stringify(table, null, 1));
