// Linux x64: node tests/jsjit/late-names.mjs /path/to/blood-browser
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';

function exercise() {
  const d = document, body = d.body, results = {};
  function direct(o) { return o.lateName }
  function computed(o, key) { return o[key] }
  function method(o) { try { return o.lateName?.() } catch (e) { return e.name } }
  function has(o, key) { return key in o }
  function own(o, key) { return Object.prototype.hasOwnProperty.call(o, key) }
  function globalRead() { return typeof lateName === 'undefined' ? undefined : lateName }
  function globalWrite(v) { lateName = v; return lateName }
  function sample(label, o, change, key = 'lateName') {
    function snapshot() {
      const v = computed(o, key);
      const text = x => x == null ? '-' : x.nodeName || String(x);
      return [text(direct(o)), text(v), text(method(o)), has(o, key), own(o, key),
        o === window ? text(globalRead()) : '-'];
    }
    let before;
    for (let i = 0; i < 165; ++i) before = snapshot();
    change();
    results[label] = [before, snapshot()];
  }
  const form = d.createElement('form');
  form.name = 'lateName';
  sample('document', d, () => body.appendChild(form));
  form.remove();
  sample('window', window, () => body.appendChild(form));
  for (let i = 0; i < 165; i++) globalWrite(i);
  results.shadow = [globalRead(), delete window.lateName, globalRead() === form];
  const add = () => {
    const field = d.createElement('input');
    field.name = 'lateName';
    form.appendChild(field);
  };
  sample('form', form, add);
  form.replaceChildren();
  sample('controls', form.elements, add);
  form.replaceChildren();
  sample('children', form.children, add);
  form.replaceChildren();
  sample('nodes', form.childNodes, add, 0);
  sample('attributes', form.attributes, () => form.setAttribute('lateName', 'attr'), 'latename');
  sample('dataset', form.dataset, () => form.setAttribute('data-late-name', 'set'));
  sample('style', form.style, () => form.style.color = 'red', 'color');
  sample('styleIndex', form.style, () => form.style.width = '5px', 1);
  sample('storage', localStorage, () => localStorage.setItem('lateName', 'stored'));
  const select = d.createElement('select');
  sample('options', select.options, () => {
    const option = d.createElement('option');
    option.id = 'lateName';
    select.appendChild(option);
  });
  sample('all', d.all, () => form.remove());
  sample('plugins', navigator.plugins, () => {}, 0);
  sample('mime', navigator.mimeTypes, () => {}, 0);
  return results;
}

// A real origin for Storage, a fresh process for each mode.
const server = createServer((_, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<body>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const run = async mode => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(https?|all|no)_proxy$/i.test(k)) delete env[k];
  delete env.BLOOD_JS_JIT;
  delete env.BLOOD_JS_TIER;
  if (mode !== 'unset') env.BLOOD_JS_JIT = mode;
  if (mode === 'poison') Object.assign(env, { BLOOD_JS_JIT: 'baseline', BLOOD_JS_TIER: 'poison=1' });
  const { stdout } = await promisify(execFile)(process.argv[2], ['eval', url, '--wait-until', 'load',
    '--script', '(' + exercise + ')()'], { env, timeout: 30000 });
  return JSON.parse(stdout);
};
try {
  const reference = await run('unset');
  assert.deepEqual(reference.document[0], ['-', '-', '-', false, false, '-']);
  assert.deepEqual(reference.shadow, [164, true, true]);
  for (const [label, pair] of Object.entries(reference)) {
    // The two immutable plugin lists may be empty in headless mode.
    if (!['plugins', 'mime', 'shadow'].includes(label)) assert.notDeepEqual(pair[0], pair[1], label);
  }
  assert.deepEqual(reference.document[1].slice(0, 4), ['FORM', 'FORM', 'TypeError', true]);
  for (const mode of ['0', 'baseline', 'poison']) assert.deepEqual(await run(mode), reference, mode);
} finally { server.close(); }
