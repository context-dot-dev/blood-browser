// taskset -c 4-11 node bench/js/baseline.mjs /path/to/jsbench [iterations]
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, , bench, iterations = '20'] = process.argv;
const source = readFileSync(new URL('./tiergap/kernels.js', import.meta.url), 'utf8');
const scripts = {};
for (const name of ['prop_mono', 'prop_poly', 'array_iter', 'num_loop']) {
  const start = source.indexOf('F.' + name + ' = ');
  const end = source.indexOf('\n};', start);
  if (start < 0 || end < 0) throw Error(name);
  scripts[name] = '(' + source.slice(source.indexOf('=', start) + 1, end + 2) + ')()';
}
// Richards WorkerTask.run's packet fill, and Packet.addTo's list walk.
// Repeat the inner operations instead of measuring the scheduler.
scripts.richards_fill = `(() => {
  const task = {v2:0}, packet = {a2:[0,0,0,0]};
  return () => {
    task.v2 = 0;
    for (var r = 0; r < 10000; r++) {
      for (var i = 0; i < 4; i++) {
        task.v2++;
        if (task.v2 > 26) task.v2 = 1;
        packet.a2[i] = task.v2;
      }
    }
    return packet.a2[3];
  };
})()`;
scripts.richards_walk = `(() => {
  let queue = null;
  for (let i=0; i<100; i++) queue = {link:queue, id:i+1};
  return () => {
    let count = 0;
    for (let r=0; r<400; r++) {
      let peek, next = queue;
      while ((peek = next.link) != null) next = peek;
      count += next.id;
    }
    return count;
  };
})()`;
scripts.reverse = `() => {
  let total = 0, cursor = 200000;
  while (cursor > 0) { cursor--; total += cursor ^ 31; }
  return total % 1000003;
}`;
scripts.reverse_props = `(() => {
  const points = [];
  for (let k=0; k<1000; k++) points.push({a:k,b:k*2,c:1});
  return () => {
    let total = 0, round = 0;
    do {
      let j = 1000;
      while (j > 0) {
        const p = points[--j];
        p.c = p.a + p.b + round;
        total += p.c;
      }
    } while (++round < 40);
    return total;
  };
})()`;
const dir = mkdtempSync(join(tmpdir(), 'baseline-'));
// Node times the same file. Its program is fixed text: a kernel reaches it as a path, never as code assembled here.
const runner = join(dir, 'node-runner.cjs');
try {
  writeFileSync(runner, `const [, , file, count] = process.argv;
const fn = (0, eval)(require('node:fs').readFileSync(file, 'utf8'));
for (let i = 0; i < 20; i++) fn();
let start = process.hrtime.bigint(), result;
for (let i = 0; i < Number(count); i++) result = fn();
console.log(result, Number(process.hrtime.bigint() - start) / Number(count));
`);
  console.log('kernel result interp_ns compiled_ns compile_ns static bytes dynamic ret unsupported numeric memory poll jitless_ns node_ns');
  for (const [name, expression] of Object.entries(scripts)) {
    const file = join(dir, name + '.js');
    const js = "'use strict';\n(" + expression + ')';
    writeFileSync(file, js);
    const line = execFileSync(bench, ['baseline', file, iterations], {encoding:'utf8'}).trim();
    const node = flags => {
      const [result, ns] = execFileSync(process.execPath, [...flags, runner, file, iterations], {encoding:'utf8'}).trim().split(' ');
      if (result !== line.split('\t')[0]) throw Error(name + ' checksum: ' + result + ' vs ' + line);
      return Math.round(Number(ns));
    };
    console.log(name, line.replaceAll('\t', ' '), node(['--jitless']), node([]));
  }
} finally { rmSync(dir, {recursive:true}); }
