(() => {
  let reads = 0;
  const proto = { get item() { ++reads; return this.id * 3; } };
  const inherited = Object.create(proto);
  inherited.id = 7;
  const own = { id: 8, get item() { ++reads; return this.id; } };
  const data = Object.create({ item: 12 });
  const values = [own, inherited, data];
  return () => {
    reads = 0;
    let sum = 0;
    for (let i = 0; i < 90; ++i) sum += values[i % 3].item;
    return sum * 100 + reads;
  };
})()
