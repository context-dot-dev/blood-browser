// Everything a change to the site must pass: types, lint, a build, and its links. `npm run check`.
import { spawn } from 'node:child_process';

// Require one successful completion for each existing page check. Keep this
// baseline independent of the test registration loop so lost rows fail CI.
function chromeComplete(out) {
  const required = [
    'tabs by keyboard, and copying',
    'one theme for both parts of the site',
    'search finds a page without a server',
    'the phone menu opens and closes',
    'the landing page works without scripts',
  ];
  for (const path of ['/', '/docs']) for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark']) {
    required.push(`${path} at ${width} in ${theme}: width, shift, contrast`);
  }
  const done = [...out.matchAll(/^ok   (.+)$/gm)].map((m) => m[1]);
  // The baseline alone cannot detect an early exit after the original cases.
  const receipts = [...out.matchAll(/^Web Chrome suite complete: (.+)$/gm)];
  let registered;
  if (receipts.length === 1 && out.trimEnd().endsWith(receipts[0][0])) {
    try { registered = JSON.parse(receipts[0][1]); } catch { /* malformed receipt */ }
  }
  if (!Array.isArray(registered) || registered.length !== done.length ||
      new Set(registered).size !== registered.length || /^FAIL /m.test(out)) {
    console.error('Invalid or missing Chrome completion receipt');
    return false;
  }
  const missing = [...required, ...registered].filter((name) => !done.includes(name));
  if (missing.length) console.error('Missing Chrome checks:', missing);
  if (new Set(done).size !== done.length) console.error('Duplicate Chrome completion');
  return !missing.length && new Set(done).size === done.length;
}

const run = (name) => new Promise((ok) => {
  let out = '';
  const from = Date.now();
  // Use npm's JS entry point, not the Windows npm.cmd shim or a shell.
  const cli = process.env.npm_execpath;
  const p = spawn(cli ? process.execPath : 'npm', [...(cli ? [cli] : []), 'run', '--silent', name], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  });
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code, signal) => {
    const passed = code === 0 &&
      (name !== 'test:chrome' || chromeComplete(out)) &&
      (name !== 'test:node' || /^Web Node suite complete$/m.test(out));
    console.log(`${passed ? 'ok  ' : 'FAIL'} ${name} ${((Date.now() - from) / 1000).toFixed(1)} s`);
    if (signal) console.error(`${name} terminated by ${signal}`);
    if (out) console.log(out);
    ok(passed);
  });
});
// Node tests and lint don't need the build. Chrome, types and site audits do.
const testsOnly = process.argv.includes('--tests-only');
const tests = testsOnly || process.argv.includes('--test');
const tasks = [];
if (tests) tasks.push(run('test:node'));
if (!testsOnly) tasks.push(run('lint'));
const built = testsOnly || await run('build');
if (built && !testsOnly) tasks.push(run('types'), run('links'), run('rivals'));
if (built && tests) tasks.push(run('test:chrome'));
const results = await Promise.all(tasks);
process.exitCode = built && results.every(Boolean) ? 0 : 1;
