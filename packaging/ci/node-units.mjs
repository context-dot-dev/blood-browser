// Linux metadata gate. Counts are floors, not a selection list: removing an existing
// suite or reducing its coverage must be an explicit reviewable change.
import {execFileSync} from 'node:child_process';
import {lstatSync, realpathSync} from 'node:fs';
import {basename, resolve} from 'node:path';
import {run} from 'node:test';
import {spec} from 'node:test/reporters';
import {pipeline} from 'node:stream/promises';

const minimum = {
  'bench/demo/test.mjs': 3,
  'bench/history/test.mjs': 4,
  'bench/live/run.test.mjs': 1,
  'bench/test.mjs': 16,
  'packaging/npm/test/pipe.cjs': 1,
  'packaging/npm/test/update.cjs': 1,
  'packaging/publish.test.mjs': 11,
  'tests/lab/capture_extent.test.mjs': 3,
  'tests/lab/cdp.test.mjs': 3,
  'tests/lab/engine.test.mjs': 2,
  'tests/lab/entrypoints.test.mjs': 1,
  'tests/lab/network.test.mjs': 4,
  'tests/lab/report-baseline.test.mjs': 1,
  'tests/lab/score.test.mjs': 12,
  'tests/lab/util.test.mjs': 1,
  'tests/service/majority.test.mjs': 5,
  'tests/sites/residual.test.mjs': 5,
  'tests/sites/reuse.test.mjs': 2,
};

export async function units(roots, required, integration = new Set()) {
  // Tracked JS/TS (also CJS/MJS/CTS/MTS): test, test-*, *.test, *-test,
  // *_test or any source under test/. Pass literal names, including newlines.
  const index = execFileSync('git', ['ls-files', '-sz', '--', ...roots], {encoding:'utf8'});
  const files = [];
  for (const record of index.split('\0')) {
    const file = record.slice(record.indexOf('\t') + 1);
    if (/(^|\/)node_modules\//.test(file) || integration.has(file)) continue;
    const unit = /\.[cm]?[jt]s$/.test(file) &&
      (/(^|\/)test\//.test(file) || /^(test|test-.*|.*[._-]test)\.[cm]?[jt]s$/s.test(basename(file)));
    if (!unit && !Object.hasOwn(required, file)) continue;
    if (!record.startsWith('100')) throw Error('Not a regular unit source: ' + file);
    files.push(file);
  }
  for (const file of Object.keys(required)) {
    if (!files.includes(file)) throw Error('Missing required unit: ' + file);
  }
  if (!files.length || new Set(files).size !== files.length) throw Error('Empty or duplicate unit inventory');
  for (const file of files) {
    if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) throw Error('Not a regular unit: ' + file);
  }

  // Literal paths, not CLI patterns. Let Node report all failures before rejecting the run.
  const pending = new Map(files.map(file => [resolve(file), required[file] ?? 1]));
  const names = new Set();
  const errors = [];
  let total = 0, summary;
  const stream = run({files, concurrency:3});
  // Resolve worker-local IDs to stable name paths, including nested suites.
  const paths = new Map();
  stream.on('test:start', ({entryFile, testId, parentId, nesting, name}) => {
    const parent = nesting ? paths.get(entryFile + ':' + parentId) : [];
    if (!parent) errors.push('Unknown test parent: ' + name);
    paths.set(entryFile + ':' + testId, [...(parent ?? []), name]);
  });
  stream.on('test:fail', ({file, name}) => errors.push('Failed test: ' + file + ': ' + name));
  stream.on('test:pass', ({entryFile, file, testId, name, details, skip, todo}) => {
    if (skip !== undefined || todo !== undefined) errors.push('Skipped or TODO: ' + file + ': ' + name);
    if (details.type !== 'test') return;
    const path = paths.get(entryFile + ':' + testId);
    const id = JSON.stringify([file, path]);
    if (!path || !pending.has(entryFile) || names.has(id)) errors.push('Unexpected or duplicate test: ' + id);
    names.add(id);
  });
  stream.on('test:summary', data => {
    const {file, counts} = data;
    if (!file) { summary = data; return; }
    if (!pending.has(file) || counts.passed < pending.get(file)) errors.push('Unexpected or incomplete suite: ' + file);
    pending.delete(file);
    total += counts.tests;
  });
  await pipeline(stream.compose(spec), process.stdout, {end:false});
  if (pending.size) errors.push('Missing test summaries: ' + [...pending].join(', '));
  if (!summary?.success || summary.counts.tests !== total || summary.counts.passed !== total || names.size !== total)
    errors.push('Expected every discovered test to pass exactly once (no skips or TODOs)');
  if (errors.length) throw Error(errors.join('\n'));
}

if (import.meta.main === undefined) throw Error('Use current Node 24 for structured test reports');
if (import.meta.main) {
  if (process.argv.length > 2 && process.argv[2] !== 'bench') throw Error('Expected no argument or bench');
  const bench = process.argv[2] === 'bench';
  const required = Object.fromEntries(Object.entries(minimum).filter(([file]) => file.startsWith('bench/') === bench));
  // The mandatory web gate owns all of apps/web. Partition the rest into bench and non-bench.
  await units(bench ? ['bench'] : ['.', ':!bench/**', ':!apps/web/**'], required, new Set([
    'tests/docs/test.mjs',                   // docs integration requires built Blood
    'packaging/npm/test/windows.mjs',          // standalone gate, calls launcher-systems
    'packaging/npm/test/launcher-systems.cjs', // requires a launcher argument
    'packaging/npm/test/check.mjs',            // container driver (test.sh)
    'packaging/windows/test/installed.mjs',    // Windows programs.yml
    'tests/sites/sites.test.mjs',             // needs compiled SITE_BIN; never run partially
    'bench/js/baseline-test.mjs',             // needs a built jsbench and leave to publish executable code
    'bench/js/selfhost-test.mjs',             // the same
  ]));
}
