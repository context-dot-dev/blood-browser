// Adapter for instructions.mjs --kernels files containing just F factories.
// Keep nonnumeric answers (e.g. extraction results) instead of reducing to NaN.
const K = Object.create(null);
globalThis.__tg = {
  names: Object.keys(F),
  prepare(name) { K[name] = F[name](); return true; },
  once(name, reps) {
    const f = K[name];
    const start = performance.now();
    let sum = 0;
    for (let i = 0; i < reps; i++) {
      const value = f();
      sum = typeof value === 'number' ? (sum + value) % 2147483647 : sum + value;
    }
    return [performance.now() - start, sum];
  },
};
