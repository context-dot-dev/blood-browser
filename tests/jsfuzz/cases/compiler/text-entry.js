// Vary both inputs across tag, representation, length and end-of-text
// boundaries. A miss must not update the regexp legacy statics.
(() => {
  let score=0, strings=0;
  function find(s,t){return s.indexOf(t)+2*s.includes(t)}
  function test(r,s){return r.test(s) ? 5 : 3}
  function fold(r,s){return r.test(s)||s.includes('xy')}
  const a=/ab/i,b=/AB/,r=/a./i;
  for(let i=0;i<600;i++){
    const s=i&1?'zzABzzz':'ababcccccccabababc';
    score+=find(s,'ab')+test(a,s)+fold(b,s)
  }
  const out=[score];
  const object={toString(){strings++;return 'ab'}};
  for(let l of [0,1,2,14,15,16,17,31,32,33,255,256,257,4095,4096,4097]){
    const p='z'.repeat(l);
    for(let s of [p,p+'AB',p+'ab',p+'a\u0100',p+'abc','\u0100'+p+'ab',('ab'+p).slice(1)]){
      for(let t of ['', 'a','ab','AB','z'.repeat(257),'\u0100',object])score+=find(s,t)
      for(let re of [a,b,r])score+=test(re,s)+fold(re,s)
    }
  }
  // Folding applies only to letters, including after a candidate.
  for(let [re,s] of [[/a@/i,'A`'],[/@a/i,'`a'],[/1a/i,'1A'],[/aA/i,'a'.repeat(31)+'A'],[/ab/i,'a'.repeat(31)+'B']]){
    out.push(test(re,s),test(re,s+'@a'));
  }
  out.push(find('a'.repeat(256)+'b','a'.repeat(255)+'b'));
  const q=/xy/i;
  out.push(test(q,'aXYz'),RegExp.lastMatch,RegExp.leftContext,RegExp.rightContext);
  out.push(test(q,'nothing'),RegExp.lastMatch,RegExp.leftContext,RegExp.rightContext);
  const x={test(s){return s+1}};
  out.push(test(x,1),test(a,object),strings,score);
  let bad=0;
  try{find('abc',/x/)}catch(e){bad+=e instanceof TypeError}
  try{test(a,Symbol())}catch(e){bad+=e instanceof TypeError}
  return out.concat(bad).join()
})()
