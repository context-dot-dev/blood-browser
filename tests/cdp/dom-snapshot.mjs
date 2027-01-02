// node tests/cdp/dom-snapshot.mjs BIN (Node 22+)
import assert from 'node:assert/strict';
process.env.CHROME = process.argv[2];
const { Browser } = await import('../lab/cdp.mjs');

const flags = ['paintOrders', 'offsetRects', 'scrollRects', 'clientRects', 'blendedBackgroundColors', 'textColorOpacities'];
const styles = ['position', 'z-index', 'color'];
const rare = (column, i) => column.value[column.index.indexOf(i)];
const rect = r => assert.ok(r.length === 4 && r.every(Number.isFinite), JSON.stringify(r));

function checkDocument(doc, strings, count) {
  const { nodes, layout } = doc;
  const stringIndex = i => assert.ok(i === -1 || (Number.isInteger(i) && i >= 0 && i < strings.length), String(i));
  for (const key of ['documentURL', 'title', 'baseURL', 'contentLanguage', 'encodingName', 'publicId', 'systemId', 'frameId']) stringIndex(doc[key]);
  for (const key of ['scrollOffsetX', 'scrollOffsetY', 'contentWidth', 'contentHeight']) assert.ok(Number.isFinite(doc[key]));
  const n = nodes.nodeType.length;
  assert.equal(nodes.parentIndex[0], -1);
  assert.equal(nodes.nodeType[0], 9);
  for (const key of ['parentIndex', 'nodeName', 'nodeValue', 'backendNodeId', 'attributes']) assert.equal(nodes[key].length, n, key);
  assert.equal(new Set(nodes.backendNodeId).size, n);
  nodes.parentIndex.slice(1).forEach((parent, i) => assert.ok(parent >= 0 && parent <= i));
  nodes.nodeName.forEach(stringIndex);
  nodes.nodeValue.forEach(stringIndex);
  for (const attrs of nodes.attributes) {
    assert.equal(attrs.length % 2, 0);
    attrs.forEach(stringIndex);
  }
  for (const key of ['shadowRootType', 'textValue', 'inputValue', 'contentDocumentIndex', 'pseudoType', 'pseudoIdentifier', 'currentSourceURL', 'originURL']) {
    const { index, value } = nodes[key];
    assert.equal(index.length, value.length, key);
    index.forEach(i => assert.ok(i >= 0 && i < n));
    if (key === 'contentDocumentIndex') value.forEach(i => assert.ok(i > 0 && i < count));
    else value.forEach(stringIndex);
  }
  for (const key of ['isClickable', 'inputChecked', 'optionSelected']) nodes[key].index.forEach(i => assert.ok(i >= 0 && i < n));
  const l = layout.nodeIndex.length;
  for (const key of ['styles', 'bounds', 'text', ...flags]) assert.equal(layout[key].length, l, key);
  layout.nodeIndex.forEach(i => assert.ok(i >= 0 && i < n));
  layout.stackingContexts.index.forEach(i => assert.ok(i >= 0 && i < l));
  layout.styles.forEach((row, i) => {
    if (nodes.nodeType[layout.nodeIndex[i]] === 1) assert.equal(row.length, styles.length);
    row.forEach(stringIndex);
  });
  layout.text.forEach(stringIndex);
  layout.blendedBackgroundColors.forEach(stringIndex);
  layout.textColorOpacities.forEach(a => assert.ok(a >= 0 && a <= 1));
  layout.paintOrders.forEach(i => assert.ok(Number.isInteger(i) && i >= 0));
  layout.bounds.forEach(rect);
  for (const key of ['offsetRects', 'scrollRects', 'clientRects']) {
    layout[key].forEach((r, i) => nodes.nodeType[layout.nodeIndex[i]] === 1 ? rect(r) : assert.deepEqual(r, []));
  }
}

function checkTextBoxes({ nodes, layout, textBoxes }, strings) {
  for (const key of ['bounds', 'start', 'length']) assert.equal(textBoxes[key].length, textBoxes.layoutIndex.length);
  textBoxes.layoutIndex.forEach((row, i) => {
    rect(textBoxes.bounds[i]);
    const node = layout.nodeIndex[row];
    const start = textBoxes.start[i], length = textBoxes.length[i];
    assert.ok(Number.isInteger(start) && start >= 0 && Number.isInteger(length) && length >= 0);
    // Chromium's generated ::before text has no source DOM string.
    if (nodes.pseudoType.index.includes(node) && nodes.nodeValue[node] === -1) return;
    const source = strings[nodes.nodeValue[node]];
    assert.equal(typeof source, 'string');
    assert.ok(start + length <= source.length, JSON.stringify({ source, start, length }));
  });
}

const browser = await Browser.launch();
try {
  const page = await browser.page({ width: 800, height: 600 });
  const capture = async params => {
    const snapshot = await page.send('DOMSnapshot.captureSnapshot', params);
    for (const doc of snapshot.documents) checkTextBoxes(doc, snapshot.strings);
    return snapshot;
  };
  await page.send('DOMSnapshot.enable');
  for (const invalid of [{}, { computedStyles: false }, { computedStyles: [1] }, { computedStyles: ['not-a-property'] }, { computedStyles: [], includePaintOrder: 'yes' }]) {
    await assert.rejects(capture(invalid), /computedStyles|includePaintOrder|Invalid parameters|invalid CSS property/);
  }
  await page.eval(`
    document.title = 'Demo "quoted"';
    document.body.innerHTML = \`
      <style>
        body { margin:0; height:3000px }
        .layer { position:absolute; left:30px; top:500px; width:120px; height:60px; color:rgb(1,2,3) }
        #high { z-index:9; opacity:0.5; background:red }
        #low { z-index:2 }
        #scroller { width:90px; height:35px; border:3px solid; overflow:auto }
        iframe { position:absolute; z-index:4; top:400px }
      </style>
      <div id="high" class="layer">A😀B</div><div id="low" class="layer"><span style="position:relative;z-index:99">nested</span></div>
      <div id="negative" style="position:absolute;z-index:-1"></div><p id="hidden" hidden>omitted</p>
      <div id="scroller"><div style="height:300px">scroll</div></div>
      <div id="openHost"><em id="slotted">light</em></div><div id="closedHost"></div>
      <input id="field" value="old"><input id="check" type="checkbox"><textarea id="area">old</textarea>
      <select id="choose"><option>first</option><option id="second">second</option></select>
      <iframe id="frame" srcdoc="<title>child</title><p>inside</p>"></iframe>
    \`;
    const el = id => document.getElementById(id);
    el('openHost').attachShadow({mode:'open'}).innerHTML='<b id="inOpen">shown</b><slot></slot>';
    el('closedHost').attachShadow({mode:'closed'}).innerHTML='<i id="inClosed">hidden root</i>';
    el('field').value='edited'; el('check').checked=true; el('area').value='typed'; el('choose').selectedIndex=1;
    el('scroller').scrollTop=20; scrollTo(0,300); true
  `);
  for (let i = 0; i < 100 && !(await page.eval("document.querySelector('iframe').contentDocument?.title === 'child'")); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const basic = await capture({ computedStyles: [] });
  for (const key of flags) assert.ok(!(key in basic.documents[0].layout), key);
  await page.eval("document.getElementById('high').style.width='145px'");
  const { documents, strings } = await capture({
    computedStyles: styles, includePaintOrder: true, includeDOMRects: true,
    includeBlendedBackgroundColors: true, includeTextColorOpacities: true,
  });
  assert.equal(documents.length, 2);
  assert.equal(new Set(strings).size, strings.length);
  for (const d of documents) checkDocument(d, strings, documents.length);
  const [main, child] = documents;
  const { nodes, layout, textBoxes } = main;
  const id = key => {
    const result = nodes.attributes.findIndex(attrs => attrs.some((a, i) => i % 2 === 0 && strings[a] === 'id' && strings[attrs[i + 1]] === key));
    assert.ok(result >= 0, key);
    return result;
  };
  const row = key => layout.nodeIndex.indexOf(id(key));
  const paint = key => layout.paintOrders[row(key)];
  assert.equal(strings[main.title], 'Demo "quoted"');
  assert.equal(main.scrollOffsetY, 300);
  assert.ok(main.contentHeight >= 3000);
  assert.equal(rare(nodes.contentDocumentIndex, id('frame')), 1);
  assert.equal(strings[child.title], 'child');
  assert.notEqual(strings[child.frameId], strings[main.frameId]);
  assert.equal(strings[rare(nodes.shadowRootType, id('inOpen'))], 'open');
  assert.equal(strings[rare(nodes.shadowRootType, id('inClosed'))], 'closed');
  assert.equal(rare(nodes.shadowRootType, id('slotted')), undefined);
  assert.equal(strings[rare(nodes.inputValue, id('field'))], 'edited');
  assert.equal(strings[rare(nodes.textValue, id('area'))], 'typed');
  assert.deepEqual(nodes.inputChecked.index, [id('check')]);
  assert.deepEqual(nodes.optionSelected.index, [id('second')]);
  assert.equal(row('hidden'), -1);
  assert.ok(paint('negative') < paint('scroller'));
  const high = row('high');
  assert.deepEqual(layout.styles[high].map(i => strings[i]), ['absolute', '9', 'rgb(1, 2, 3)']);
  assert.deepEqual(layout.bounds[high], [30, 500, 145, 60]);
  assert.deepEqual(layout.offsetRects[high], [30, 500, 145, 60]);
  assert.equal(layout.scrollRects[row('scroller')][1], 20);
  assert.deepEqual(layout.clientRects[row('scroller')].slice(0, 2), [3, 3]);
  assert.equal(layout.textColorOpacities[high], 0.5);
  assert.equal(layout.paintOrders[high], layout.paintOrders[layout.text.findIndex(i => strings[i] === 'A😀B')]);
  assert.ok(layout.stackingContexts.index.includes(high));
  const nested = layout.nodeIndex.findIndex(i => strings[nodes.nodeName[i]] === 'SPAN');
  assert.ok(paint('low') < layout.paintOrders[nested] && layout.paintOrders[nested] < paint('frame'));
  assert.ok(paint('frame') < child.layout.paintOrders[0] && child.layout.paintOrders[0] < paint('high'));
  const text = layout.text.findIndex(i => strings[i] === 'A😀B');
  assert.equal(textBoxes.layoutIndex.reduce((n, index, i) => n + (index === text ? textBoxes.length[i] : 0), 0), 4);
  const { node } = await page.send('DOM.describeNode', { backendNodeId: nodes.backendNodeId[id('high')] });
  assert.equal(node.nodeName, 'DIV');
  // Isolate this stacking context so the exact Chromium layer numbers
  // don't depend on controls or compositing elsewhere in the page.
  await page.eval(`
    document.body.innerHTML = '<style>html::before{content:"prefix"}</style><section style="position:relative;z-index:2"><aside style="position:absolute;z-index:-2"></aside>mid</section>';
    true
  `);
  const layers = await capture({ computedStyles: [], includePaintOrder: true });
  const layerDoc = layers.documents[0];
  const layerNames = layerDoc.layout.nodeIndex.map(i => layers.strings[layerDoc.nodes.nodeName[i]]);
  assert.deepEqual(['SECTION', 'ASIDE', '#text'].map(name => layerDoc.layout.paintOrders[layerNames.indexOf(name)]), [2, 3, 2]);

  await page.eval(`
    document.body.innerHTML = '<style>p{text-transform:uppercase;font:16px monospace}div::first-letter{font-size:32px}</style><p>ß  A</p><p style="width:23px">ß  A</p><p style="width:1px;word-break:break-all">ß  A</p><div>Abc</div>';
    true
  `);
  const split = await capture({ computedStyles: [] });
  const { nodes: source, layout: lines, textBoxes: parts } = split.documents[0];
  const textRows = lines.nodeIndex.flatMap((node, i) => source.nodeType[node] === 3 ? [i] : []);
  const pieces = row => parts.layoutIndex.flatMap((r, i) => r === row ? [i] : []);
  const offsets = row => pieces(row).map(i => [parts.start[i], parts.length[i]]);
  const [plain, wrapped, broken, letter] = textRows;
  assert.deepEqual(textRows.map(r => split.strings[source.nodeValue[lines.nodeIndex[r]]]), ['ß  A', 'ß  A', 'ß  A', 'Abc']);
  assert.deepEqual([plain, wrapped].map(r => split.strings[lines.text[r]]), ['SS  A', 'SS  A']);
  const blood = (await browser.conn.send('Browser.getVersion')).revision.startsWith('blood-browser ');
  // Blink counts the two rendered S characters in the first box and
  // restarts at the DOM offset for the space. Blood uses DOM lengths.
  assert.deepEqual(offsets(plain), blood ? [[0, 2], [3, 1]] : [[0, 2], [1, 1], [3, 1]]);
  assert.deepEqual(offsets(wrapped), [[0, blood ? 1 : 2], [3, 1]]);
  assert.deepEqual(offsets(broken), [[0, 1], [0, 1], [3, 1]]);
  const [ss, a] = pieces(wrapped).map(i => parts.bounds[i]);
  assert.ok(ss[1] < a[1] && ss[2] > 1.8 * a[2] && a[2] > 0);
  // Blink assigns the initial to a pseudo-element and starts the tail
  // at zero. Blood keeps the two pieces under the original text node.
  assert.equal(split.strings[lines.text[letter]], blood ? 'Abc' : 'bc');
  assert.deepEqual(offsets(letter), blood ? [[0, 1], [1, 2]] : [[0, 2]]);
  if (blood) {
    const [initial, tail] = pieces(letter).map(i => parts.bounds[i]);
    const [x, , width] = lines.bounds[letter];
    assert.ok(initial[2] > 0 && initial[3] > tail[3]);
    assert.ok(x <= initial[0] && x + width >= tail[0] + tail[2] - 0.01);
  } else {
    assert.ok(source.nodeName.some(i => split.strings[i] === '::first-letter'));
  }

  const baseWidth = await page.eval(`
    document.body.innerHTML = \`
      <style>div::first-letter{font-size:32px}</style>
      <div>A <section>B</section></div>
      <p style="text-transform:capitalize">hel<span>lo</span> <i>world</i></p>
      <em style="text-transform:uppercase">e\u0301x</em>
    \`;
    const marked = document.querySelector('em').firstChild, range = document.createRange();
    range.setStart(marked, 0);
    range.setEnd(marked, 1);
    range.getBoundingClientRect().width
  `);
  assert.ok(baseWidth > 0);
  const context = await capture({ computedStyles: [], includePaintOrder: true });
  const { nodes: dom, layout: boxes, textBoxes: runs } = context.documents[0];
  const textRow = value => {
    const i = boxes.nodeIndex.findIndex(n => context.strings[dom.nodeValue[n]] === value);
    assert.ok(i >= 0, value);
    return i;
  };
  const rendered = value => context.strings[boxes.text[textRow(value)]];
  assert.deepEqual(['hel', 'lo', 'world', 'e\u0301x'].map(rendered), ['Hel', 'lo', 'World', 'E\u0301X']);
  assert.ok(baseWidth < boxes.bounds[textRow('e\u0301x')][2]);
  // The whitespace after A is discarded before the block. Blink's
  // pseudo-element and Blood's text row both retain the visible initial.
  const initial = blood ? textRow('A ') : boxes.nodeIndex.findIndex(n => context.strings[dom.nodeName[n]] === '::first-letter');
  assert.ok(initial >= 0 && boxes.bounds[initial][2] > 0);
  assert.equal(boxes.paintOrders[initial], boxes.paintOrders[textRow('B')]);
  if (blood) {
    assert.equal(rendered('A '), 'A ');
    assert.deepEqual(runs.layoutIndex.flatMap((r, i) => r === initial ? [[runs.start[i], runs.length[i]]] : []), [[0, 1]]);
  }

  const selected = await page.eval(`(() => {
    document.body.innerHTML = \`
      <style>div::first-letter{font-size:32px}</style>
      <div>Abc</div><div>A <section>B</section></div>
      <p lang="tr" style="text-transform:lowercase">I\u0307x</p>
      <article lang="el" style="text-transform:uppercase">α\u0345x</article>
    \`;
    const [word, single] = document.querySelectorAll('div'), turkish = document.querySelector('p');
    const greek = document.querySelector('article');
    const rects = (el, from, to) => {
      const r = document.createRange();
      r.setStart(el.firstChild, from);
      r.setEnd(el.firstChild, to);
      return Array.from(r.getClientRects(), q => [q.x, q.y, q.width, q.height]);
    };
    return {
      first: rects(word, 0, 1), both: rects(word, 0, 2), tail: rects(word, 1, 2),
      single: rects(single, 0, 1), caret: rects(word, 1, 1),
      base: rects(turkish, 0, 1), dotted: rects(turkish, 0, 2), dot: rects(turkish, 1, 2),
      alpha: rects(greek, 0, 1), iota: rects(greek, 1, 2), pair: rects(greek, 0, 2),
    };
  })()`);
  assert.equal(selected.first.length, 1);
  assert.equal(selected.tail.length, 1);
  assert.ok(selected.first[0][2] > 0 && selected.tail[0][2] > 0 && selected.first[0][3] > selected.tail[0][3]);
  assert.deepEqual(selected.both, [...selected.first, ...selected.tail]);
  assert.ok(selected.single[0][2] > 0);
  assert.equal(selected.caret.length, 1);
  assert.equal(selected.caret[0][2], 0);
  assert.ok(selected.base[0][2] > 0);
  assert.deepEqual(selected.base, selected.dotted);
  assert.equal(selected.dot[0][2], 0);
  const [alpha] = selected.alpha, [iota] = selected.iota;
  assert.ok(alpha[2] > 0 && iota[2] > 0 && Math.abs(alpha[0] + alpha[2] - iota[0]) < 0.05);
  assert.ok(Math.abs(selected.pair[0][2] - alpha[2] - iota[2]) < 0.05);
  const casing = await capture({ computedStyles: [] });
  const { layout: caseLayout, textBoxes: caseBoxes } = casing.documents[0];
  const caseRanges = text => {
    const row = caseLayout.text.findIndex(i => casing.strings[i] === text);
    assert.ok(row >= 0, text);
    return caseBoxes.layoutIndex.flatMap((r, i) => r === row ? [[caseBoxes.start[i], caseBoxes.length[i]]] : []);
  };
  assert.deepEqual(caseRanges('ix'), [[0, 1], [2, 1]]);
  assert.deepEqual(caseRanges('ΑΙX'), [[0, 3]]);

  await page.eval(`
    document.documentElement.lang = 'it';
    document.body.innerHTML = \`
      <p>   A😀B</p><p> a   b  c  </p>
      <div style="width:400px"><article style="width:50%;height:auto;margin:0 auto;transform:translateX(25%)"><div style="height:20px"></div></article></div>
      <img><button disabled onclick="void 0"></button><fieldset disabled><input></fieldset>
      <div contenteditable><strong>edited</strong></div>
      <section><iframe srcdoc="<title>unslotted</title><p>live but unpainted</p>"></iframe></section>
    \`;
    document.querySelector('section').attachShadow({mode:'open'}).innerHTML='<b></b>'; true
  `);
  for (let i = 0; i < 100 && !(await page.eval("document.querySelector('iframe').contentDocument?.title === 'unslotted'")); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const extra = await capture({ computedStyles: ['width', 'height', 'margin-left', 'transform'], includePaintOrder: true });
  const [outer, unslotted] = extra.documents;
  assert.equal(extra.documents.length, 2);
  assert.equal(extra.strings[unslotted.title], 'unslotted');
  assert.ok(unslotted.nodes.nodeValue.some(i => extra.strings[i] === 'live but unpainted'));
  assert.deepEqual(unslotted.layout.bounds, [[0, 0, 0, 0]]);
  assert.equal(unslotted.contentWidth, 0);
  assert.equal(unslotted.contentHeight, 0);
  assert.equal(outer.contentLanguage, -1);
  const index = name => outer.nodes.nodeName.findIndex(i => extra.strings[i] === name);
  assert.equal(index('IFRAME'), -1);
  assert.deepEqual(outer.nodes.contentDocumentIndex.index, []);
  assert.equal(rare(outer.nodes.currentSourceURL, index('IMG')), -1);
  const clickable = name => outer.nodes.isClickable.index.includes(index(name));
  assert.ok(index('BUTTON') >= 0 && !clickable('BUTTON'));
  assert.ok(index('INPUT') >= 0 && !clickable('INPUT'));
  assert.ok(clickable('STRONG'));
  const article = outer.layout.nodeIndex.indexOf(index('ARTICLE'));
  assert.deepEqual(outer.layout.styles[article].map(i => extra.strings[i]), ['200px', '20px', '100px', 'matrix(1, 0, 0, 1, 50, 0)']);
  const ranges = text => {
    const row = outer.layout.text.findIndex(i => extra.strings[i] === text);
    assert.ok(row >= 0, text);
    const boxes = outer.textBoxes;
    return boxes.layoutIndex.flatMap((r, i) => r === row ? [[boxes.start[i], boxes.length[i]]] : []);
  };
  assert.deepEqual(ranges('   A😀B'), [[3, 4]]);
  assert.deepEqual(ranges(' a   b  c  '), [[1, 2], [5, 2], [8, 1]]);
  await page.eval(`document.head.innerHTML = '<meta http-equiv="Content-Language" content="fr">'; true`);
  const metadata = await capture({ computedStyles: [] });
  assert.equal(metadata.strings[metadata.documents[0].contentLanguage], 'fr');
  await page.send('DOMSnapshot.disable');
  console.log('DOMSnapshot: schema, live state, frames, shadow DOM, text, scroll, styles, metadata and stacking passed');
} finally {
  await browser.close();
}
