import test from 'node:test';
import assert from 'node:assert/strict';
import { boxes, differs } from './boxes.mjs';
import { median } from './lib.mjs';

test('incomplete durations cannot produce a complete median', () => {
  assert.equal(median([undefined, undefined, 1000, undefined, undefined]), null);
  assert.equal(median([0, NaN]), null);
  assert.equal(median([0, 1000]), 500);
});

function element(localName, width, ...childNodes) {
  return { nodeType: 1, localName, childNodes, getClientRects: () => [{ width }] };
}
function doc(root) {
  return { documentElement: root, readyState: 'complete', createRange: () => ({}) };
}
test('nested same-origin frames contribute inner geometry even in open shadow trees', () => {
  const inner = element('p', 10);
  const frame = child => ({ ...element('iframe', 100), contentDocument: doc(child) });
  const host = { ...element('div', 100), shadowRoot: { childNodes: [frame(frame(inner))] } };
  globalThis.document = doc(host);
  try {
    const trace = () => [['load', JSON.parse(boxes())]];
    const before = trace();
    inner.getClientRects = () => [{ width: 20 }];
    assert.ok(differs(before, trace()));
  } finally { delete globalThis.document; }
});

test('embedded documents are measured or rejected, never silently skipped', () => {
  for (const tag of ['frame', 'iframe', 'object', 'embed']) {
    const node = element(tag, 20);
    globalThis.document = doc(node);
    try {
      assert.throws(boxes, /inaccessible/);
      node.contentDocument = doc(element('svg', 5, element('foreignObject', 4, element('p', 3))));
      assert.ok(JSON.parse(boxes()).some(row => row[0] === 'p'));
    } finally { delete globalThis.document; }
  }
});

test('each sample rereads geometry inside details and hidden wrappers', () => {
  const hidden = element('div', 0);
  globalThis.document = doc(element('details', 40, hidden));
  try {
    const before = JSON.parse(boxes());
    hidden.getClientRects = () => [{ width: 40 }];
    assert.ok(differs([['load', before]], [['load', JSON.parse(boxes())]]));
  } finally { delete globalThis.document; }
});

test('style edits can target foreign namespace elements without a style object', async () => {
  const { edit } = await import('./boxes.mjs');
  const attrs = new Map([['style', 'color:red']]);
  const foreign = { getAttribute: name => attrs.get(name), setAttribute: (name, value) => attrs.set(name, value) };
  globalThis.document = { body: { querySelectorAll: () => [foreign] } };
  globalThis.window = {};
  try {
    assert.equal(edit(2), 'style');
    assert.match(attrs.get('style'), /^color:red;.+/);
  } finally { delete globalThis.document; delete globalThis.window; }
});
