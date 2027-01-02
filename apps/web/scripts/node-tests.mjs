// Use Node's default discovery and native reporter. A clean process exit alone
// also accepts empty files, skips and todos, which aren't a full web gate.
import { globSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const bench = resolve('tests/bench.test.mjs');
const required = new Set([
  "no result, no comparison; an empty directory is a mistake",
  "sample figures never reach an ordinary build",
  "formatting sample metadata cannot make it publishable",
  "test pages: medians per engine, then over pages",
  "quick, contended and incomplete runs are refused",
  "a duplicate or out-of-range round cannot stand in for a missing measurement",
  "the public demo: Blood Browser and headless Chromium only, and a failure is shown, not dropped",
  "the demo is refused when contended, unfinished or of another revision",
  "recorded pages: each browser says what it waited for and how many pages it got right",
  "recorded pages are refused when discarded, generated or below the content gate",
  "Markdown a second: medians of three rounds, and failed pages are said",
  "HTML a second appears once it was measured, and only from an undisturbed run of its own",
  "an unknown wait is shown as it is",
  "the page can carry all of it: nothing in it is undefined",
  "a missing sample cannot be hidden by the other rounds in a median",
  "demo/raw.jsonl rejects invalid cpuSec before conversion",
  "demo/raw.jsonl rejects invalid duration before conversion",
  "pages/scripts.jsonl rejects invalid cpuPerPage before conversion",
  "full/raw.jsonl rejects invalid perPageCpuSec before conversion",
]);
const seen = new Set();
// Snapshot Node's default JS/TS test patterns. Each worker must finish:
// a helper can exit(0) after one pass without emitting a file summary.
const files = globSync('**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}', {
  exclude: (path) => path.split(sep).includes('node_modules'),
});
const pending = new Set(files.map((file) => resolve(file)));
const stream = run({ files });
process.exitCode = 1;
let invalid = false;
// The reporter's start events are ordered even for concurrent suites.
// Parent IDs vary by runtime and distinguish identically named suites.
const ancestry = [];
stream.on('test:start', ({ nesting, name }) => { ancestry[nesting] = name; });
stream.on('test:fail', () => { invalid = true; });
stream.on('test:pass', ({ name, file, nesting, details, skip, todo }) => {
  // Skipped suites need not contribute to the summary's skipped count.
  if (skip !== undefined || todo !== undefined) {
    console.error('Skipped or pending:', file, name);
    invalid = true;
  }
  // Earlier Node 22 releases mark suites but omit type for ordinary tests.
  if ((details.type ?? 'test') !== 'test') return;
  const key = JSON.stringify([file, ...ancestry.slice(0, nesting), name]);
  if (seen.has(key)) {
    console.error('Duplicate test:', file, name);
    invalid = true;
  }
  seen.add(key);
  if (file === bench && nesting === 0) required.delete(name);
});
let summarized = false;
stream.on('test:summary', ({ file, success, counts }) => {
  if (!success || !counts.tests || counts.passed !== counts.tests || counts.skipped || counts.todo) {
    console.error('Incomplete test run:', file ?? 'web', counts);
    invalid = true;
  }
  if (file) {
    if (!pending.delete(file)) {
      console.error('Unexpected or repeated file summary:', file);
      invalid = true;
    }
    return;
  }
  summarized = true;
  for (const path of pending) console.error('Missing test file summary:', path);
  for (const name of required) console.error('Missing bench.test.mjs case:', name);
  if (seen.size !== counts.tests) console.error('Unique completions:', seen.size, 'expected:', counts.tests);
  if (!invalid && !pending.size && !required.size && seen.size === counts.tests) {
    process.exitCode = 0;
    console.log('Web Node suite complete');
  }
});
stream.on('end', () => {
  if (!summarized) console.error('Missing node:test summary; cannot verify all test files completed.');
});
stream.compose(spec).pipe(process.stdout);
