'use strict';
// Runtime boundaries, measured both with normal retirement and with exit=0.
// Use instructions.mjs --kernels bench/js/runtime-kernels.js.
const F = {};

F.dom_queries = () => {
  const box = document.createElement('section');
  const kids = [];
  for (let i = 0; i < 48; i++) {
    const node = box.appendChild(document.createElement('a'));
    node.setAttribute('href', '#item-' + i);
    if (i & 1) node.setAttribute('hidden', '');
    kids.push(node);
  }
  return () => {
    let n = 0;
    for (let i = 0; i < 900; i++) {
      const node = kids[i % kids.length];
      if (box.contains(node) && node.hasAttribute('href')) n += node.getAttribute('href').length;
      if (node.hasAttribute('hidden')) n++;
    }
    return n;
  };
};

F.dom_updates = () => {
  const el = document.createElement('span');
  const attrs = ['title', 'data-number', 'name'];
  return () => {
    let n = 0;
    for (let i = 0; i < 700; i++) {
      const k = attrs[i % attrs.length];
      el.setAttribute(k, String(i));
      n += el.getAttribute(k).length;
      el.removeAttribute(k);
      if (el.hasAttribute(k)) n++;
    }
    return n;
  };
};

F.dom_traverse = () => {
  const root = document.createElement('div');
  const nodes = [];
  for (let i = 0; i < 36; i++) {
    const x = document.createElement('b');
    root.appendChild(x);
    nodes.push(x);
  }
  return () => {
    let n = 0;
    for (let i = 0; i < 600; i++) {
      const x = nodes[i % nodes.length];
      if (root.contains(x) && x.parentNode === root) n += x.nodeType;
      if (x.hasChildNodes()) n++;
    }
    return n;
  };
};

F.dict_rotate = () => {
  const keys = Array.from({length: 384}, (_, i) => 'path/' + i);
  return () => {
    const dict = {};
    let n = 0;
    for (let i = 0; i < keys.length; i++) dict[keys[i]] = i;
    for (let i = 0; i < 1600; i++) {
      const k = keys[i % keys.length];
      if (k in dict) { n += dict[k]; delete dict[k]; }
      else dict[k] = i;
    }
    return n + Object.keys(dict).length;
  };
};

F.dict_accum = () => {
  const names = Array.from({length: 512}, (_, i) => 'p' + (i * 43 % 167));
  return () => {
    const o = Object.create(null);
    let s = 0;
    for (let r = 0; r < 4; r++) for (const k of names) {
      o[k] = (o[k] || 0) + 1;
      s += o[k];
    }
    return s + Object.keys(o).length;
  };
};

F.rx_objects = () => {
  const lines = Array.from({length: 280}, (_, i) => 'site' + (i % 5) + ' ' + i + ': item-' + (i % 23));
  const line = /^(\w+) (\d+): (\w+)-(\d+)$/;
  return () => {
    const records = [];
    let sum = 0;
    for (const str of lines) {
      const m = line.exec(str);
      if (m) records.push({site: m[1], n: Number(m[2]), type: m[3], no: Number(m[4])});
      const parts = str.match(/\d+/g);
      sum += parts.length;
    }
    for (const row of records) sum += row.site.length + row.n + row.no;
    return sum;
  };
};

F.text_rows = () => {
  const src = Array.from({length: 180}, (_, i) => 'k' + i + '=note' + (i % 9) + '\n').join('');
  return () => {
    const rows = [];
    let n = 0;
    for (let p = 0; p < src.length;) {
      const start = p;
      while (p < src.length && src.charCodeAt(p) !== 61) p++;
      const end = src.indexOf('\n', p);
      rows.push({k: src.slice(start, p), v: src.slice(p + 1, end)});
      p = end + 1;
    }
    for (const row of rows) n += row.k.length + row.v.length;
    return n;
  };
};
