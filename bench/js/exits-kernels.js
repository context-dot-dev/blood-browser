// Loops that leave compiled code every few bytecodes, or that it cannot run:
// python3 bench/js/instructions.py off=BIN on=BIN:baseline --kernels bench/js/exits-kernels.js
const F = {};

F.array_methods = () => {
  return () => {
    let t = 0;
    for (let i = 0; i < 2000; i++) {
      const a = [i, i + 1, i + 2, 7];
      a.push(i & 3); a.unshift(9); t += a.pop() + a.shift() + a.indexOf(7) + a.length;
      t += a.slice(1).length + a.concat([1, 2]).length + (a.includes(i) ? 1 : 0) + a.splice(1, 1)[0] + a.reverse()[0];
    }
    return t;
  };
};

F.dom_getters = () => {
  const root = document.createElement('div');
  for (let i = 0; i < 40; i++) {
    const c = document.createElement(i & 1 ? 'span' : 'p');
    c.className = 'c' + (i % 5); c.id = 'n' + i; c.setAttribute('data-k', String(i)); c.textContent = 'text ' + i; root.appendChild(c);
  }
  return () => {
    let t = 0;
    for (let round = 0; round < 20; round++)
      for (let c = root.firstChild; c; c = c.nextSibling)
        t += c.className.length + c.id.length + c.nodeType + (c.tagName === 'P' ? 1 : 2) + c.childNodes.length;
    return t;
  };
};

F.dom_methods = () => {
  const root = document.createElement('div');
  for (let i = 0; i < 30; i++) { const c = document.createElement('b'); c.setAttribute('k', String(i)); root.appendChild(c); }
  return () => {
    let t = 0;
    for (let i = 0; i < 400; i++) {
      const c = root.children[i % 30];
      t += Number(c.getAttribute('k')) + (c.hasAttribute('z') ? 1 : 0) + (root.contains(c) ? 1 : 0);
      c.setAttribute('v', String(i & 7));
    }
    return t;
  };
};

F.char_scan = () => {
  const text = Array.from({ length: 300 }, (_, i) => 'let name' + i + ' = ' + i * 3 + ' + call(x, "s' + i + '");').join('\n');
  return () => {
    let i = 0, words = 0, numbers = 0, other = 0, sum = 0;
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) { const from = i; while (i < text.length && /[a-z0-9]/i.test(text[i])) i++; words++; sum += text.slice(from, i).length; }
      else if (c >= 48 && c <= 57) { let n = 0; while (i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) n = n * 10 + text.charCodeAt(i++) - 48; numbers++; sum += n; }
      else { other++; i++; }
    }
    return words + ':' + numbers + ':' + other + ':' + sum;
  };
};

F.generators = () => {
  function* range(n) { for (let i = 0; i < n; i++) yield i; }
  function* pairs(it) { let last = 0; for (const x of it) { yield [last, x]; last = x; } }
  return () => {
    let t = 0;
    for (let k = 0; k < 60; k++) for (const [a, b] of pairs(range(40))) t += a * b + 1;
    return t;
  };
};

F.machine = () => {
  const code = [1, 0, 1, 1, 2, 3, 4, 1000, 5, 4, 6];
  return () => {
    let total = 0;
    for (let k = 0; k < 4; k++) {
      const stack = []; let pc = 0, acc = k, n = 0;
      for (;;) {
        const op = code[pc++];
        switch (op) {
          case 1: stack.push(code[pc++] + acc); break;
          case 2: stack.push(stack.pop() + stack.pop()); break;
          case 3: acc = (acc + stack.pop()) & 1023; break;
          case 4: if (n++ >= code[pc++]) pc = 10; break;
          case 5: pc = code[pc] - 4; break;
          case 6: total += acc; pc = -1; break;
        }
        if (pc < 0) break;
      }
    }
    return total;
  };
};

F.accessors_super = () => {
  class A { constructor(x) { this._x = x; } get x() { return this._x; } set x(v) { this._x = v; } area() { return this._x * 2; } }
  class B extends A { constructor(x) { super(x); this.k = 1; } area() { return super.area() + this.k; } }
  return () => {
    let t = 0;
    for (let i = 0; i < 1500; i++) { const o = i & 1 ? new A(i) : new B(i); o.x = o.x + 1; t += o.area() + o.x; }
    return t;
  };
};

F.string_building = () => {
  return () => {
    let n = 0;
    for (let i = 0; i < 1500; i++) {
      const s = ('item-' + i).padStart(12, '.').replace('.', '_');
      n += s.trim().length + s.charAt(3).length + s.substring(2, 6).length + s.lastIndexOf('.') + s.split('-').length;
    }
    return n;
  };
};

F.dictionary = () => {
  const keys = Array.from({ length: 200 }, (_, i) => 'key' + (i * 7919 % 1000));
  return () => {
    const d = {};
    for (let r = 0; r < 5; r++) for (const k of keys) d[k] = (d[k] || 0) + r;
    let t = 0;
    for (const k in d) { if (k in d && Object.prototype.hasOwnProperty.call(d, k)) t += d[k]; if (t & 1) delete d[k]; }
    return t + Object.keys(d).length;
  };
};
