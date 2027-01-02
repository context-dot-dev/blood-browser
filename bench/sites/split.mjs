// Where the cycles of a profile went, by part of the engine:
//   node bench/sites/split.mjs DIR/bbc-main.data [...] [--top 12] [--source /checkout/the/binary/was/built/from]
// The binary needs its names: build it with `blood build app.main --symbols`. Samples in std and libc
// (allocation, copying, maps) have a category of their own.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { args, count, here } from './lib.mjs';

const main = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const o = main ? args(['source', 'top', 'parts'], true) : {}, source = path.resolve(o.source ?? path.join(here, '../..')), top = count(o.top ?? 12, 'top');
/// Which file of a package a function is in: one namespace spans many.
const files = {};
for (const dir of ['engine/js', 'engine/web']) {
  const at = files[dir] = new Map();
  for (const f of fs.readdirSync(path.join(source, 'pkg', dir))) {
    if (!f.endsWith('.blood') || f.includes('_tests')) continue;
    for (const m of fs.readFileSync(path.join(source, 'pkg', dir, f), 'utf8').matchAll(/^(?:pub |priv )?fn ([\w.]+)/gm)) {
      const name = m[1]; if (!at.has(name)) at.set(name, f.slice(0, -6));
    }
  }
}
const JS = [[/^(heap|dom_weak|checkpoint|shed)/, 'js collector'], [/^(parser|lexer|ast|bytecode|scope|early_regex|lexical|inline|script_cache)/, 'js parse+compile'],
  [/^(interpreter|fast|quick|call|object|shape|value|operators|index|runtime|convert|arguments|peek|predicate|frame_program|forward_call|scalar|nested|class|generator|async)/, 'js interpreter'],
  [/^(jit|flow|affine|producer)/, 'js tier driver'], [/./, 'js built-ins']];
const WEB = [[/^(page_render|css_|sheet|anim|geom|observe|relayout)/, 'web style+geometry'], [/^(dom_mutate|dom_|html_|page_parse|insert)/, 'web dom'], [/^(load|net|fetch|resource|script_load|nav|http)/, 'web loading'], [/./, 'web bindings']];
const PACKAGES = { css: 'style', layout: 'layout', dom: 'dom', html: 'html parsing', paint: 'paint', raster: 'paint', fonts: 'fonts+shaping', image: 'images', avif: 'images',
  net: 'network', netio: 'network', http: 'network', tls: 'network', tls12: 'network', brotli: 'network', app: 'app+protocol', cli: 'app+protocol', extract: 'app+protocol', regex: 'app+protocol', bind: 'app+protocol', jsjit: 'js tier driver' };

export function part(symbol, dso) {
  if (/^\[JIT\]|^(\/\/anon|\[anon|anon_inode|\/memfd|perf-)/.test(dso) || /anon|memfd/.test(dso)) return ['js generated code', symbol];
  const m = symbol.match(/^blood\$([a-z0-9_]+?)\.(.+?)(?:[$_.][0-9a-f]{16,})?(?:\.llvm\.\d+)?$/);
  if (!m) return [/libc|ld-linux|libm/.test(dso) ? 'std+libc' : symbol.startsWith('qfnthunk') ? 'web bindings' : 'other', symbol];
  // A name begins with the package and then the namespace, which are nearly always the same word.
  const words = m[1].split('_'), name = m[2].replace(/\$[0-9a-f]+$/, '').replace(/_[0-9a-f]{16,}$/, '');
  if (m[1] === 'std' || words[0] === 'std') return ['std+libc', 'std.' + name];
  if (words[0] === 'engine') {
    const js = words[1] === 'js', file = files[js ? 'engine/js' : 'engine/web'].get(name) ?? name;
    return [(js ? JS : WEB).find(r => r[0].test(file))[1], (js ? 'js.' : 'web.') + name];
  }
  return [PACKAGES[words[0]] ?? words[0], words[0] + '.' + name];
}

export function split(file) {
  const lines = execFileSync('perf', ['script', '-i', file, '-F', 'comm,period,ip,sym,dso', '-G'], { maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).split('\n');
  const parts = new Map(), names = new Map();
  let all = 0, samples = 0;
  for (const l of lines) {
    const m = l.match(/^\s*(.+?)\s+(\d+)\s+([0-9a-f]+)\s+(.*?)\s+\(([^()]*(?:\([^()]*\))?[^()]*)\)\s*$/);
    if (!l.trim()) continue;
    if (!m) throw Error('Unparsed perf sample in ' + file);
    samples++;
    const n = +m[2], [p, name] = part(m[4], m[5]);
    all += n; parts.set(p, (parts.get(p) ?? 0) + n);
    const key = p + '\t' + name; names.set(key, (names.get(key) ?? 0) + n);
  }
  if (!all) throw Error('No samples in ' + file);
  return { all, samples, parts, names };
}

if (main) {
  if (!o._.length) throw Error('Expected profile.data [...]');
  const rows = o._.map(f => [path.basename(f, '.data'), split(f)]), order = new Map();
  for (const [, r] of rows) for (const [p, n] of r.parts) order.set(p, (order.get(p) ?? 0) + n / r.all);
  const cols = [...order].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  console.log('| Page | Samples | Gcycles | ' + cols.join(' | ') + ' |\n|---|' + '---:|'.repeat(cols.length + 2));
  for (const [id, r] of rows) console.log(`| ${id} | ${r.samples} | ${(r.all / 1e9).toFixed(2)} | ` + cols.map(c => ((r.parts.get(c) ?? 0) / r.all * 100).toFixed(1)).join(' | ') + ' |');
  for (const c of o.parts ? o.parts.split(',') : cols.slice(0, 3)) {
    const sum = new Map();
    for (const [, r] of rows) for (const [k, n] of r.names) if (k.startsWith(c + '\t')) { const f = k.split('\t')[1]; sum.set(f, (sum.get(f) ?? 0) + n / r.all / rows.length * 100); }
    console.log(`\n${c} (${rows.length} profiles): ` + [...sum].sort((a, b) => b[1] - a[1]).slice(0, top).map(([f, n]) => `${f} ${n.toFixed(2)}`).join(', '));
  }
}
