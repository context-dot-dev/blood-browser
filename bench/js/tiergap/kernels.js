'use strict';
// Tier-gap kernels: ordinary JavaScript the way applications write it.
// Each factory does its setup once and returns a function that performs a fixed
// amount of work and returns an integer checksum. No state survives a call.
const F = Object.create(null);

function makeRecords(count) {
  const WORDS = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'ivory', 'juniper', 'kelp', 'linen'];
  const CATS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
  let a = 42;
  const rnd = () => { a = (Math.imul(a, 1103515245) + 12345) | 0; return ((a >>> 8) & 0xffff) / 65536; };
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({
      id: i + 1,
      code: 'REC-' + String(i + 1).padStart(5, '0'),
      name: WORDS[Math.floor(rnd() * 12)] + ' ' + WORDS[Math.floor(rnd() * 12)] + ' ' + (i + 1),
      category: CATS[Math.floor(rnd() * 8)],
      amount: Math.round(rnd() * 100000) / 100,
      quantity: 1 + Math.floor(rnd() * 50),
      tags: [WORDS[Math.floor(rnd() * 12)], WORDS[Math.floor(rnd() * 12)]],
      owner: { id: 1 + Math.floor(rnd() * 40), team: 'team-' + (1 + Math.floor(rnd() * 8)) },
    });
  }
  return out;
}

function checksumRows(rows) {
  let s = rows.length;
  const n = Math.min(rows.length, 50);
  for (let i = 0; i < n; i++) s = (Math.imul(s, 31) + rows[i].id) | 0;
  return s;
}

function makeItems() {
  const items = [];
  for (let i = 0; i < 300; i++) items.push({ id: i, idText: String(i), name: 'item ' + i, amountText: (i * 1.5).toFixed(2) });
  return items;
}

// ---- page code: time is spent executing the page's own bytecode ----

F.prop_mono = () => {
  const objs = [];
  for (let i = 0; i < 1000; i++) objs.push({ x: i, y: i * 2, z: 1 });
  return () => {
    let s = 0;
    for (let r = 0; r < 40; r++) {
      for (let i = 0; i < objs.length; i++) { const o = objs[i]; o.z = (o.x + o.y + r) | 0; s = (s + o.z) | 0; }
    }
    return s;
  };
};

F.prop_poly = () => {
  const objs = [];
  for (let i = 0; i < 1000; i++) {
    const m = i & 3;
    objs.push(m === 0 ? { x: i, a: 1 } : m === 1 ? { b: 2, x: i } : m === 2 ? { c: 3, d: 4, x: i } : { e: 5, f: 6, g: 7, x: i });
  }
  return () => {
    let s = 0;
    for (let r = 0; r < 40; r++) for (let i = 0; i < objs.length; i++) s = (s + objs[i].x) | 0;
    return s;
  };
};

F.call_fn = () => {
  function clamp(v, lo, hi) { if (v < lo) return lo; if (v > hi) return hi; return v; }
  function step(a, b) { let t = a + b; if (t & 1) t += 3; else t -= 1; return clamp(t, -1000000, 1000000); }
  return () => {
    let s = 0;
    for (let i = 0; i < 40000; i++) s = step(s, i & 255);
    return s;
  };
};

F.call_method = () => {
  class Shape {
    constructor(w, h) { this.w = w; this.h = h; }
    area() { return this.w * this.h; }
    scale(k) { this.w = ((this.w * k) % 97) + 1; return this; }
  }
  class Tri extends Shape {
    area() { return (this.w * this.h) >> 1; }
  }
  return () => {
    const xs = [];
    for (let i = 0; i < 1000; i++) xs.push(i % 3 ? new Shape((i % 13) + 1, (i % 7) + 1) : new Tri((i % 11) + 1, (i % 5) + 2));
    let s = 0;
    for (let r = 0; r < 20; r++) for (let i = 0; i < xs.length; i++) s = (s + xs[i].scale(3).area()) | 0;
    return s;
  };
};

F.closure = () => {
  function counter(start) { let n = start; return { inc: () => ++n, add: (k) => (n += k), get: () => n }; }
  return () => {
    let s = 0;
    for (let i = 0; i < 5000; i++) { const c = counter(i); c.inc(); c.add(i & 7); s = (s + c.get()) | 0; }
    return s;
  };
};

F.alloc = () => () => {
  let s = 0;
  for (let i = 0; i < 20000; i++) {
    const p = { x: i, y: i + 1, next: null };
    const q = { x: p.y, y: p.x, next: p };
    const a = [p, q, i];
    s = (s + q.next.x + a.length + q.x) | 0;
  }
  return s;
};

F.array_iter = () => {
  const rows = [];
  for (let i = 0; i < 2000; i++) rows.push({ id: i, amount: (i * 37) % 1000, qty: i % 9, tag: i % 3 === 0 ? 'a' : 'b' });
  return () => {
    let s = 0;
    for (let r = 0; r < 10; r++) {
      for (const row of rows) { if (row.tag === 'a') s += row.amount * row.qty; else s -= row.qty; }
    }
    return s | 0;
  };
};

F.array_hof = () => {
  const rows = [];
  for (let i = 0; i < 2000; i++) rows.push({ id: i, amount: (i * 37) % 1000, qty: i % 9, status: i % 4 });
  return () => {
    let s = 0;
    for (let r = 0; r < 4; r++) {
      const total = rows
        .filter((x) => x.status !== r)
        .map((x) => ({ id: x.id, total: x.amount * x.qty, label: x.status }))
        .reduce((acc, x) => acc + x.total + x.label, 0);
      s = (s + total) | 0;
    }
    return s;
  };
};

F.spread = () => {
  function merge(base, { a = 1, b = 2, ...rest }) { return { ...base, a, b, n: Object.keys(rest).length }; }
  function sum(...xs) { let t = 0; for (const x of xs) t += x; return t; }
  return () => {
    let s = 0;
    const base = { p: 1, q: 2, r: 3 };
    for (let i = 0; i < 3000; i++) {
      const o = merge(base, { a: i, c: 1, d: 2 });
      const [x, y, ...z] = [o.a, o.b, o.p, o.q, o.n];
      s = (s + sum(x, y, ...z)) | 0;
    }
    return s;
  };
};

F.try_catch = () => {
  function risky(i) { if ((i & 63) === 0) throw new Error('x' + i); return i; }
  return () => {
    let s = 0;
    for (let i = 0; i < 20000; i++) {
      try { s += risky(i); } catch (e) { s -= e.message.length; } finally { s ^= 1; }
    }
    return s | 0;
  };
};

// A virtual DOM in the shape frameworks use: build element trees, then diff them. No real DOM.
F.vdom = () => {
  const EMPTY = {};
  function h(type, props, ...children) { return { type, props: props || EMPTY, children, key: props && props.key !== undefined ? props.key : null }; }
  function Row(item, selected) {
    return h('tr', { key: item.id, className: selected ? 'sel' : '' },
      h('td', null, item.idText), h('td', { title: item.name }, item.name), h('td', null, item.amountText));
  }
  function Table(items, sel) { return h('table', { className: 'grid' }, h('tbody', null, ...items.map((it) => Row(it, it.id === sel)))); }
  function diff(a, b, out) {
    if (typeof a === 'string' || typeof b === 'string') { if (a !== b) out.push(1); return; }
    if (a.type !== b.type) { out.push(2); return; }
    const pa = a.props, pb = b.props;
    for (const k in pb) if (pa[k] !== pb[k]) out.push(3);
    for (const k in pa) if (!(k in pb)) out.push(4);
    const ca = a.children, cb = b.children, n = Math.min(ca.length, cb.length);
    for (let i = 0; i < n; i++) diff(ca[i], cb[i], out);
    for (let i = n; i < cb.length; i++) out.push(5);
    for (let i = n; i < ca.length; i++) out.push(6);
  }
  const items = makeItems();
  return () => {
    let prev = Table(items, 0), s = 0;
    for (let r = 0; r < 3; r++) {
      const next = Table(items, (r * 7 + 1) % 300);
      const out = [];
      diff(prev, next, out);
      prev = next;
      s = (Math.imul(s, 31) + out.length + next.children[0].children.length) | 0;
    }
    return s;
  };
};

// Octane's two object-oriented kernels, unmodified (loaded as separate scripts).
F.richards = () => () => { runRichards(); return 1; };
F.deltablue = () => () => { deltaBlue(); return 1; };

// The search from the issue's app, written three equivalent ways. All three must give one checksum.
F.search_regex = () => {
  const records = makeRecords(20000);
  return () => {
    const re = new RegExp('harbor', 'i');
    const rows = records.filter((r) => re.test(r.name) || re.test(r.code) || r.tags.some((t) => re.test(t)));
    return checksumRows(rows.slice().sort((a, b) => b.amount - a.amount));
  };
};

F.search_includes = () => {
  const records = makeRecords(20000);
  const has = (text, q) => text.toLowerCase().includes(q);
  const key = (r) => r.amount;
  return () => {
    const q = 'harbor';
    const rows = records.filter((r) => has(r.name, q) || has(r.code, q) || r.tags.some((t) => has(t, q)));
    return checksumRows(rows.slice().sort((a, b) => key(b) - key(a)));
  };
};

F.search_loop = () => {
  const records = makeRecords(20000);
  return () => {
    const q = 'harbor', rows = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      let hit = r.name.toLowerCase().indexOf(q) >= 0 || r.code.toLowerCase().indexOf(q) >= 0;
      for (let j = 0; !hit && j < r.tags.length; j++) hit = r.tags[j].toLowerCase().indexOf(q) >= 0;
      if (hit) rows.push(r);
    }
    rows.sort((a, b) => { const d = b.amount - a.amount; return d < 0 ? -1 : d > 0 ? 1 : 0; });
    return checksumRows(rows);
  };
};

// ---- built-in bound: time is spent inside the engine's own library code ----

F.strings = () => {
  const words = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'ivory', 'juniper', 'kelp', 'linen'];
  return () => {
    let s = 0;
    for (let i = 0; i < 3000; i++) {
      const name = words[i % 12] + ' ' + words[(i * 7) % 12] + ' ' + i;
      const key = `${name.toUpperCase()}:${i & 15}`;
      if (key.toLowerCase().includes('harbor')) s += key.length;
      const parts = name.split(' ');
      s += parts[0].charCodeAt(0) + parts.join('-').indexOf('-') + (name.startsWith('am') ? 1 : 0);
    }
    return s;
  };
};

F.map_set = () => {
  const keys = [];
  for (let i = 0; i < 500; i++) keys.push('k' + i);
  return () => {
    const m = new Map(), seen = new Set();
    let s = 0;
    for (let r = 0; r < 8; r++) {
      for (let i = 0; i < keys.length; i++) { const k = keys[i]; m.set(k, (m.get(k) || 0) + i); if (!seen.has(k)) seen.add(k); }
    }
    for (const [k, v] of m) s = (s + v + k.length) | 0;
    return s + seen.size;
  };
};

F.json = () => {
  const rows = makeRecords(500);
  return () => {
    const text = JSON.stringify(rows);
    const back = JSON.parse(text);
    return (text.length + back.length + back[499].owner.id) | 0;
  };
};

// ---- real React 18 (production build) against the real DOM ----

function reactParts() {
  const e = React.createElement;
  function Cell({ text }) { return e('td', null, text); }
  function Row({ item, selected }) {
    return e('tr', { className: selected ? 'sel' : undefined },
      e(Cell, { text: item.idText }), e(Cell, { text: item.name }), e(Cell, { text: item.amountText }));
  }
  function App({ items, sel }) {
    return e('table', null, e('tbody', null, items.map((it) => e(Row, { key: it.id, item: it, selected: it.id === sel }))));
  }
  return { e, App, items: makeItems() };
}

F.react_update = () => {
  const { e, App, items } = reactParts();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = ReactDOM.createRoot(host);
  ReactDOM.flushSync(() => root.render(e(App, { items, sel: 0 })));
  return () => {
    // Three re-renders that end on the selection the next call starts from.
    let s = 0;
    for (const sel of [1, 8, 0]) {
      ReactDOM.flushSync(() => root.render(e(App, { items, sel })));
      s += host.querySelectorAll('tr.sel').length;
    }
    return s * 1000 + host.getElementsByTagName('td').length;
  };
};

F.react_mount = () => {
  const { e, App, items } = reactParts();
  return () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    ReactDOM.flushSync(() => root.render(e(App, { items, sel: 3 })));
    const n = host.getElementsByTagName('td').length + host.querySelectorAll('tr.sel').length;
    ReactDOM.flushSync(() => root.unmount());
    host.remove();
    return n;
  };
};

// ---- numeric controls: the two shapes the existing native tier is documented to cover ----

F.num_loop = () => () => {
  let s = 0;
  for (let i = 0; i < 200000; i++) s += (i ^ 31);
  return s % 1000003;
};

F.num_dense = () => {
  const xs = [];
  for (let i = 0; i < 20000; i++) xs.push(i % 1000);
  return () => xs.map((x) => x * 2 + 1).filter((x) => x % 3 !== 0).reduce((a, x) => a + x, 0) % 1000003;
};

const K = Object.create(null);
globalThis.__tg = {
  names: Object.keys(F),
  groups: {
    page: ['prop_mono', 'prop_poly', 'call_fn', 'call_method', 'closure', 'alloc', 'array_iter', 'array_hof', 'spread',
      'try_catch', 'vdom', 'richards', 'deltablue', 'search_regex', 'search_includes', 'search_loop'],
    builtin: ['strings', 'map_set', 'json'],
    react: ['react_update', 'react_mount'],
    numeric: ['num_loop', 'num_dense'],
  },
  prepare(name) { K[name] = F[name](); return true; },
  once(name, reps) {
    const f = K[name];
    let s = 0;
    const t0 = performance.now();
    for (let i = 0; i < reps; i++) s = (s + f()) % 2147483647;
    return [performance.now() - t0, s];
  },
};
