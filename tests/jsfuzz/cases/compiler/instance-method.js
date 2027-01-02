// The class and its method slot retain their shapes; only the value changes.
(() => {
  class C {}
  const o = new C();
  Object.defineProperty(C, Symbol.hasInstance, {
    value: Function.prototype[Symbol.hasInstance], writable: true
  });
  function check(x, ctor) { return x instanceof ctor }
  let hits = 0;
  for (let i = 0; i < 200; i++) hits += check(o, C);
  C[Symbol.hasInstance] = () => false;
  return [hits, check(o, C), check(o, C)].join();
})()
