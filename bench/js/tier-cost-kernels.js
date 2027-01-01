'use strict';
// Exercise repeated transitions between script and the runtime. Run with
// node bench/js/tiergap/instructions.mjs --engines engines.json --kernels bench/js/tier-cost-kernels.js
const F = {};

F.yield_values = () => {
  function* squares(n) {
    for (let i = 0; i < n; i++) yield i * i;
  }
  return () => {
    let total = 0;
    for (const n of squares(2500)) total += n;
    return total;
  };
};

F.send_values = () => {
  function* fold() {
    let sum = 0;
    for (;;) sum = (sum + (yield sum)) & 255;
  }
  return () => {
    const it = fold();
    it.next();
    let result = 0;
    for (let i = 0; i < 1800; i++) result += it.next(i).value;
    return result;
  };
};

F.delegate = () => {
  function* rows(blocks) {
    for (const block of blocks) yield* block;
  }
  const blocks = Array.from({ length: 64 }, (_, n) => [n, n + 4, n + 2, n - 1]);
  return () => {
    let sum = 0;
    for (let r = 0; r < 5; r++) for (const n of rows(blocks)) sum += n;
    return sum;
  };
};

F.scan_codes = () => {
  const text = 'key=1042&count=005&'.repeat(400);
  return () => {
    let sum = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 48 && c <= 57) sum += c - 48;
    }
    return sum;
  };
};

F.fields = () => {
  const line = 'a,latitude,temperature,b,'.repeat(300);
  return () => {
    let from = 0, end, total = 0;
    while ((end = line.indexOf(',', from)) !== -1) {
      const field = line.slice(from, end);
      total += field.charCodeAt(0) + field.length;
      from = end + 1;
    }
    return total;
  };
};

F.headers = () => {
  const text = 'Name: user\nValue: 12345\n'.repeat(300);
  return () => {
    let sum = 0;
    for (let i = 0; i < text.length;) {
      const end = text.indexOf('\n', i);
      const value = text.slice(text.indexOf(':', i) + 1, end).trim();
      sum += value.length;
      i = end + 1;
    }
    return sum;
  };
};

F.key_churn = () => {
  const keys = Array.from({ length: 384 }, (_, i) => 'n:' + i);
  return () => {
    const table = Object.create(null);
    let sum = 0;
    for (let i = 0; i < keys.length; i++) table[keys[i]] = i;
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k in table) { sum += table[k]; delete table[k]; }
        else table[k] = i + round;
      }
    }
    return sum;
  };
};

F.histogram = () => () => {
  const counts = {};
  for (let i = 0; i < 2200; i++) {
    const k = 'group-' + (i % 173);
    counts[k] = (counts[k] || 0) + 1;
  }
  let sum = 0;
  for (const k in counts) sum += counts[k] * counts[k];
  return sum;
};

F.key_read = () => {
  const o = {};
  const keys = Array.from({ length: 512 }, (_, i) => 'field' + i);
  for (let i = 0; i < keys.length; i++) o[keys[i]] = i;
  for (let i = 0; i < keys.length; i += 3) delete o[keys[i]];
  return () => {
    let sum = 0;
    for (let i = 0; i < 4000; i++) {
      const k = keys[i & 511];
      if (k in o) sum += o[k];
    }
    return sum;
  };
};

F.captures = () => {
  const text = 'abc:123; xy:9; '.repeat(350);
  return () => {
    const pair = /([a-z]+):(\d+)/g;
    let m, sum = 0;
    while ((m = pair.exec(text))) sum += m.index + m[1].length + Number(m[2]);
    return sum;
  };
};

F.match_lines = () => {
  const lines = ['GET /a', 'PUT /b', 'idle', 'POST /foo'];
  const request = /^([A-Z]+) \/(\w+)/;
  return () => {
    let count = 0;
    for (let i = 0; i < 1000; i++) {
      const m = lines[i & 3].match(request);
      if (m) count += m[1].length + m[2].length;
    }
    return count;
  };
};

F.redact = () => {
  const ids = ['id=123,key=42', 'key=22', 'x=0'];
  return () => {
    let n = 0;
    for (let i = 0; i < 600; i++) n += ids[i % 3].replace(/(\w+)=\d+/g, '$1=*').length;
    return n;
  };
};

F.attributes = () => {
  const el = document.createElement('a');
  el.setAttribute('href', '#start');
  return () => {
    let n = 0;
    for (let i = 0; i < 1400; i++) {
      if (el.hasAttribute('href')) n += el.getAttribute('href').length;
      if (el.hasAttribute('hidden')) n--;
    }
    return n;
  };
};

F.node_walk = () => {
  const list = document.createElement('ul');
  for (let i = 0; i < 40; i++) list.appendChild(document.createElement('li'));
  return () => {
    let n = 0;
    for (let r = 0; r < 30; r++)
      for (let x = list.firstElementChild; x; x = x.nextElementSibling)
        if (list.contains(x)) n += x.nodeName.length;
    return n;
  };
};

F.node_move = () => {
  const parent = document.createElement('div');
  const child = document.createElement('span');
  return () => {
    let n = 0;
    for (let i = 0; i < 300; i++) {
      parent.appendChild(child);
      n += parent.childNodes.length;
      parent.removeChild(child);
      n += parent.childNodes.length;
    }
    return n;
  };
};
