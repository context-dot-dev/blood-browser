// What a script can see of a layout, edits to change it, and the first difference between two of them.

/// In the page: every box a script can see, in document order.
export function boxes() {
  const out = [];
  const rects = list => Array.from(list, r => [r.x, r.y, r.width, r.height]);
  function visit(doc) {
    if (!doc?.documentElement || doc.readyState !== 'complete') throw Error('Unsupported geometry: incomplete document');
    if (doc.defaultView?.__layoutScriptError) throw Error('Unsupported geometry: script error');
    const range = doc.createRange();
    const walk = n => {
      if (n.nodeType === 3) { range.selectNodeContents(n); const r = rects(range.getClientRects()); if (r.length) out.push(['#text', r]); return; }
      if (n.nodeType === 1) out.push([n.localName, rects(n.getClientRects()), n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight, n.clientWidth, n.clientHeight, n.scrollWidth, n.scrollHeight]);
      if (n.shadowRoot) for (const c of n.shadowRoot.childNodes) walk(c);
      for (const c of n.childNodes) walk(c);
      if (['iframe', 'frame', 'object', 'embed'].includes(n.localName)) {
        let child;
        try { child = n.contentDocument ?? n.getSVGDocument?.(); } catch {}
        if (!child) throw Error('Unsupported geometry: inaccessible ' + n.localName);
        if (child.documentElement?.classList?.contains('reftest-wait')) throw Error('Unsupported geometry: child still waiting');
        out.push(['#document', n.localName]);
        visit(child);
        out.push(['#end']);
      }
    };
    walk(doc.documentElement);
  }
  visit(document);
  // As text: Playwright would otherwise walk the list with a script of its own.
  return JSON.stringify(out);
}

/// In the page: edit number `i`. Nothing here depends on geometry, so both builds do the same.
export function edit(arg) {
  const { index: i, still } = typeof arg === 'number' ? { index: arg } : arg;
  let s = Math.imul(i + 1, 0x9e3779b1) | 1;
  const next = n => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) % n; };
  const elements = (document.body ?? document.documentElement).querySelectorAll('*');
  const all = still ? Array.from(elements).filter(e => e !== still && !e.contains(still) && !still.contains(e)) : elements;
  const pick = () => all[next(all.length)];
  if (!all.length) return 'empty';
  const e = pick(), f = pick(), held = window.__held ??= [];
  const css = ['display:none', 'width:137px', 'padding:3px 7px', 'color:red', 'float:left', 'position:absolute;top:5px;left:9px',
    'margin-top:-11px', 'font-size:21px', 'display:flex', 'overflow:hidden;height:40px', 'border:2px solid', 'position:relative;left:4px',
    'transform:translate(3px,4px)', 'line-height:2', 'display:inline-block', 'white-space:nowrap', 'max-width:50%', 'height:30%'];
  switch (next(9)) {
    case 0: case 1: {
      const change = ';' + css[next(css.length)];
      if (e.style) e.style.cssText += change;
      else e.setAttribute('style', (e.getAttribute('style') ?? '') + change);
      return 'style';
    }
    case 2: e.setAttribute('class', f.getAttribute('class') ?? ''); return 'class';
    case 3: e.removeAttribute('class'); return 'no class';
    case 4: { const t = document.createTreeWalker(e, 4).nextNode(); if (t) t.data = t.data.slice(next(9)) + ' some other words'; return 'text'; }
    case 5: { const c = f.cloneNode(f.querySelectorAll('*').length < 200); e.parentNode.insertBefore(c, e); return 'insert'; }
    case 6: if (e.querySelectorAll('*').length < 300) { held.push([e, e.parentNode]); e.remove(); } return 'remove';
    case 7: { const h = held.pop(); if (h?.[1].isConnected) h[1].insertBefore(h[0], still?.parentNode === h[1] ? still : null); return 'put back'; }
    default: e.setAttribute(['hidden', 'aria-expanded', 'data-x', 'dir', 'title'][next(5)], ['true', 'rtl'][next(2)]); return 'attribute';
  }
}

const text = x => JSON.stringify(x);
/// Lists of [step, boxes].
export function differs(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]?.[1] ?? [], y = b[i]?.[1] ?? [];
    if (text(x) === text(y)) continue;
    let n = 0, first;
    for (let k = 0; k < Math.max(x.length, y.length); k++) if (text(x[k]) !== text(y[k])) { n++; first ??= `box ${k}: ${text(x[k])?.slice(0, 160)} is now ${text(y[k])?.slice(0, 160)}`; }
    return `${a[i]?.[0]}: ${n} of ${x.length} boxes differ, ${first}`;
  }
}

/// Keep the original nodes on the page, not serialized across the protocol.
/// The largest proper subtree is rooted at a direct child; count descendants
/// in one pass, including text and the contents of open shadow roots.
export function largeEdits(still) {
  const root = document.body ?? document.documentElement;
  const children = Array.from(root.childNodes);
  const anchor = still && children.find(n => n === still || n.contains(still));
  const original = children.filter(n => n !== anchor);
  let largest, max = 0;
  for (const child of original) {
    const stack = [child];
    let size = 0;
    while (stack.length) {
      const node = stack.pop();
      size++;
      for (const next of node.childNodes) stack.push(next);
      if (node.shadowRoot) stack.push(node.shadowRoot);
    }
    if (size > max) { largest = child; max = size; }
  }
  function replacement() {
    const next = document.createElementNS(root.namespaceURI, root.localName === 'svg' ? 'g' : 'div');
    next.textContent = 'replacement';
    return next;
  }
  return step => {
    if (step === 'remove') {
      if (largest) root.removeChild(largest);
    } else if (anchor) {
      // Keep the harness node connected, including during replacement.
      for (const child of Array.from(root.childNodes)) if (child !== anchor) root.removeChild(child);
      if (step === 'replace') root.insertBefore(replacement(), anchor);
      else {
        let before = anchor;
        for (const child of children) {
          if (child === anchor) before = null;
          else root.insertBefore(child, before);
        }
      }
    } else if (step === 'replace') {
      root.replaceChildren(replacement());
    } else {
      const fragment = document.createDocumentFragment();
      for (const child of original) fragment.appendChild(child);
      root.replaceChildren(fragment);
    }
  };
}
