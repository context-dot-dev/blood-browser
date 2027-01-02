// Run on a Linux x64 host with permission to execute generated code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const binary = process.argv[2];
assert(binary, 'node tests/jsjit/driver.mjs /path/to/blood-browser');
// Run past the cold fuel-sampling window before checking native counters.
const script = '(()=>{let s=0;for(let i=0;i<20000;i++)s+=i;return s})()';
for (const mode of ['unset', '0', 'baseline', 'poison', 'profile']) {
  const env = { ...process.env };
  delete env.BLOOD_JS_TIER;
  delete env.BLOOD_JS_JIT;
  if (mode !== 'unset') env.BLOOD_JS_JIT = mode;
  if (mode === 'poison') Object.assign(env, { BLOOD_JS_JIT: 'baseline', BLOOD_JS_TIER: 'poison=1' });
  const { data, timings } = JSON.parse(execFileSync(binary,
    ['eval', '--html', '', '--script', script, '--json', '--timings'], { env }));
  assert.equal(data, 199990000);
  const count = key => timings['js baseline ' + key + ' #n'];
  if (mode === 'unset' || mode === '0') {
    assert.equal(count('entries'), undefined, mode);
  } else {
    for (const key of ['entries', 'attempts', 'functions', 'bytes'])
      assert.ok(count(key) > 0, mode + ': ' + key);
    assert.equal(count('entries'), ['returns', 'unsupported', 'guard', 'memory', 'poll']
      .reduce((sum, key) => sum + count(key), 0));
  }
}
