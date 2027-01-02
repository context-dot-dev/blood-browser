// node tests/jsjit/realm.mjs /path/to/jsbench
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const run = count => spawnSync(process.argv[2], ['realm', String(count)], {
  encoding: 'utf8', env: { ...process.env, BLOOD_JS_JIT: '0' }
});
const empty = run(0);
assert.equal(empty.status, 2, empty.stderr);
assert.equal(empty.stdout, '');
const single = run(1);
assert.equal(single.status, 0, single.stderr);
assert.match(single.stdout.trim(), /^(\d+)\t\1\t\d+$/);
