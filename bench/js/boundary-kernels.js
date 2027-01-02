'use strict';
// Runtime-heavy loops and script callbacks. Run with
// node bench/js/tiergap/instructions.mjs --engines engines.json --kernels bench/js/boundary-kernels.js
const F = {};

F.log_records = () => {
  const text = Array.from({ length: 150 }, (_, i) =>
    '2026-04-' + (10 + i % 20) + ' ' + (i % 3 ? 'post' : 'read') + ' /v2/part-' + i +
    ' ' + (i % 4 ? 200 : 404) + ' ' + (100 + i * 7) + 'ms').join('\n');
  const record = /^(\d+)-(\d+)-(\d+) (\w+) \/(v\d+)\/(\w+)-(\d+) (\d+) (\d+)ms$/gm;
  const version = /v\d+/y;
  return () => {
    let n = 0;
    for (const match of text.matchAll(record)) {
      n += Number(match[7]) + Number(match[8]) + Number(match[9]);
      if (match[4] === 'post') n++;
    }
    const verbs = text.match(/post|read/g);
    const labeled = text.replace(/\b(post|read)\b/g, (_, verb) => verb.toUpperCase());
    const words = text.split(/[\s/]+/);
    version.lastIndex = text.indexOf('/') + 1;
    return n + verbs.length + labeled.length + words.length +
      version.exec(text)[0].length + /([a-z]+)(\d+)/.exec('size32')[1].length;
  };
};

F.parse_tables = () => {
  const query = Array.from({ length: 120 }, (_, i) =>
    'site%2F' + i + '=test%20value%3D' + i * 2).join('&');
  const csv = Array.from({ length: 120 }, (_, i) =>
    [i, i % 3 ? ' open ' : ' closed ', i / 4].join(',')).join('\n');
  return () => {
    const params = {};
    for (const item of query.split('&')) {
      const sep = item.indexOf('=');
      const key = decodeURIComponent(item.slice(0, sep));
      params[key] = decodeURIComponent(item.slice(sep + 1));
    }
    let sum = 0;
    for (const line of csv.split('\n')) {
      const cells = line.split(',');
      const id = parseInt(cells[0], 10);
      const state = cells[1].trim();
      const cents = Math.round(Number(cells[2]) * 100);
      sum += state === 'open' ? id + cents : -id;
    }
    const keys = Object.keys(params);
    return sum + keys.length + ('  ' + params[keys[4]]).replace(/[= ]/g, ' ').trimStart().padEnd(20).length;
  };
};

F.render_rows = () => {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const escape = value => String(value).replace(/[&<>"]/g, ch => entities[ch]);
  const tag = text => `<i>${text}</i>`;
  const row = r => `<li title="${escape(r.note)}">${escape(r.name)}: ${r.cost.toFixed(2)} ${r.tags.map(tag).join(' ')}</li>`;
  const rows = Array.from({ length: 400 }, (_, i) => ({
    name: 'Box ' + i + ' & lid', note: i % 3 ? 'size <10>' : '"odd"',
    cost: i / 7, tags: ['parts', i % 2 ? 'in' : 'out']
  }));
  return () => {
    const html = rows.map(row).join('\n');
    let hash = 17;
    for (let i = 0; i < html.length; i++) hash = Math.imul(hash ^ html.charCodeAt(i), 31);
    return hash;
  };
};
