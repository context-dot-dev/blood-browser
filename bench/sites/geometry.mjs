// Is everything laid out where it was? Compares two builds box by box on recorded pages:
//   PLAYWRIGHT=/dir node bench/sites/geometry.mjs --rec DIR --before /path/blood-browser --after /path/blood-browser
//     [--only bbc,css] [--edits 40] [--jobs 4] [--live]
// Each page is first kept as the document its scripts had made in Chromium (still.html, beside the recording) and
// loaded without them, so both builds lay out the same tree. Scripting stays on for geometry reads and edits.
// Then come edits at seeded places: classes, inline
// styles, attributes, text, nodes that come, go and move. After every one, all rectangles of all elements and lines
// of text, and all scroll and client sizes, have to be equal. --live compares the page with its scripts instead,
// beside the older build against itself, because such a page needn't come out the same twice.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { boxes, differs, edit } from './boxes.mjs';
import { args, count, playwright, recordings } from './lib.mjs';
import { keep, open, shut } from './replay.mjs';

const o = args(['rec', 'before', 'after', 'only', 'jobs', 'edits', 'live']), edits = count(o.edits ?? 40, 'edits', 0), jobs = count(o.jobs ?? 4, 'jobs');
if (!o.before || !o.after) throw Error('Expected --before BIN --after BIN');
const ids = recordings(o), { chromium } = playwright();

async function trace(bin, dir, still) {
  const browser = await chromium.launch({ executablePath: path.resolve(bin) });
  try {
    const coverage = {};
    const page = await open(browser, dir, still, coverage), out = [['load', JSON.parse(await page.evaluate(boxes))]];
    if (still) for (let i = 0; i < edits; i++) { const what = await page.evaluate(edit, i); out.push([`edit ${i}: ${what}`, JSON.parse(await page.evaluate(boxes))]); }
    if (coverage.problem != null) throw Error('Unsupported replay: ' + coverage.problem);
    if (out.some(([, rows]) => !rows.length)) throw Error('Empty trace');
    return out;
  } finally { await shut(browser); }
}

let bad = 0;
const queue = [...ids];
await Promise.all(Array.from({ length: Math.min(jobs, ids.length) }, async () => {
  for (let id; (id = queue.shift());) {
    try {
      const dir = path.join(path.resolve(o.rec), id);
      if (o.live) {
        const [a, a2, b] = [await trace(o.before, dir, false), await trace(o.before, dir, false), await trace(o.after, dir, false)];
        console.log(id.padEnd(10), a[0][1].length, 'boxes, 1 layout per run | before against itself:', differs(a, a2) ?? 'equal', '| after:', differs(a, b) ?? 'equal');
        continue;
      }
      await keep(chromium, dir);
      const [a, b] = await Promise.all([trace(o.before, dir, true), trace(o.after, dir, true)]), d = differs(a, b);
      if (d) bad++;
      console.log(id.padEnd(10), a[0][1].length, 'initial rows,', a.length, 'layouts,', createHash('sha256').update(JSON.stringify(a)).digest('hex').slice(0, 12), d ?? 'equal');
    } catch (e) { bad++; console.log(id.padEnd(10), 'failed:', e.message.split('\n')[0]); }
  }
}));
process.exitCode = bad ? 1 : 0;
