// Every way of calling from a function with 240 to 263 variables. The short form of an instruction has one byte for a
// register, so what belongs to a call lies on both sides of register 256 in these: callee, receiver, arguments, result.
// Each has to give what it gives with 240, each time, and leave the variables alone. With the tier off, with the numeric
// worker and with all of it compiled.
import { spawn } from 'node:child_process';

const script = `(()=>{const bad=[],ref={};
const ways={
 call:'f.a[0](F,L)', callthis:'K.m2(F,L)', bare:'B(F,L)', bare0:'B()', inv0:'K.m0()', inv1f:'K.m1(F)', inv1l:'K.m1(L)', str:'S.at(Z)',
 spread:'K.ms(...R)', bspread:'B(...R)', nw:'new C(F,L).r()', nw0:'new C0().r()', nspread:'new C(...R).r()', getter:'K.g(F)', getter0:'K.g()',
 dotcall:'B.call(K,F,L)', dotcall0:'B.call()', dotcall1:'B.call(K)', callm:'K.m1.call(K,L)', apply:'B.apply(K,[F,L])', nat:'Math.max(F,L)', natcall:'H.call(K,"k")', has:'K.hasOwnProperty("k")', hasl:'K.hasOwnProperty(Q)',
 opt:'K?.m1(L)', optc:'K.m1?.(L)', tag:'T\`a\${L}b\`', nested:'B(B(F,L),K.m1(L))', many:'M(F,L,F,L,F,L,F,L)', idx:'K[Q2](F)', push:'P(L)', set:'W.has(L)', arrow:'(x=>x+1)(L)', sl:'SL(L)', evalm:'E(L)',
};
const env=\`const B=function(a,b){return 'B'+(this===undefined?'u':this===globalThis?'g':this&&this.k)+a+b+arguments.length},SL=function(a){return (this===globalThis)+'|'+a};
const T=function(s,x){return s[0]+x+s[1]+(this===globalThis)},M=function(...x){return x.join()+(this===globalThis)};
class C{constructor(a,b){this.a=a;this.b=b}r(){return 'C'+this.a+this.b}}class C0{constructor(){this.a=new.target===C0}r(){return this.a}}
const K={k:7,m0(){return 'm0'+this.k+arguments.length},m1(a){return 'm1'+this.k+a+arguments.length},m2(a,b){return 'm2'+this.k+a+b},ms(...x){return 'ms'+this.k+x},get g(){const k=this.k;return function(a){return 'g'+k+(this&&this.k)+a+arguments.length}}};
const f={a:[function(a,b){return (this===f.a)+'|'+a+b}]},R=[3,4],H=Object.prototype.hasOwnProperty,S='abc',W=new Set([5]),P=x=>[x].push(x),E=x=>x;\`;
for(const strict of ['','"use strict";'])for(const name in ways)for(const form of ['r','t','x'])for(let n=240;n<264;n++){
  const vars=Array.from({length:n},(_,i)=>'v'+i+'='+(i==n-1?5:i?'i'+(i%3):1));
  const names='Z=1,Q="k",Q2="m1"';
  const src=ways[name].replace(/\\bF\\b/g,'v0').replace(/\\bL\\b/g,'v'+(n-1)).replace(/\\bZ\\b/g,'v0');
  const check=\`if(v0!==1||v\${n-1}!==5||v1!==i1||v2!==i2||v\${n-2}!==i\${(n-2)%3})throw 'variables';\`;
  const body=form=='t'?\`return \${src}\`:form=='r'?\`const r=\${src};\${check}return r\`:\`const r=''+\${src}+\${src};\${check}return r\`;
  const text=\`(()=>{\${strict}\${env}const i0=10,i1=11,i2=12,\${names};return function(K0){let \${vars.join()};\${body}}})()\`;
  let first;
  try{const g=(0,eval)(text);for(let t=0;t<6;t++){const v=String(g(0));if(t==0)first=v;else if(v!==first){bad.push(strict.length+name+form+n+': turn '+t+' '+v.slice(0,60)+' for '+first.slice(0,60));break}}}
  catch(e){first='threw '+e}
  const key=strict+name+form;ref[key]??=first;if(first!==ref[key])bad.push(strict.length+name+form+n+': '+first.slice(0,60)+' for '+ref[key].slice(0,60));
}
// A built-in used as an accessor may fall back to its original native after
// warming. There is no argument window before the destination of a GET.
const a=[7,8,9];
for(let i=0;i<30;i++)a.at(0);
Object.defineProperty(a,'first',{get:Array.prototype.at});
function params(o,x,y){const n=o.first;return x===11&&y===22&&n===7}
function locals(o){let x=11,y=22;const n=o.first;return x===11&&y===22&&n===7}
function literal(o){return [1,2,o.first,4].join(',')==='1,2,7,4'}
for(let i=0;i<100;i++){
  if(!params(a,11,22)||!locals(a)||!literal(a)){bad.push('built-in accessor clobbered the caller on turn '+i);break}
}
return bad.length?bad.length+': '+bad.slice(0,8).join(' ; '):Object.keys(ref).length+' alike'})()`;

export async function registers(bin, check) {
  for (const [jit, tier] of [['0', ''], ['1', ''], ['baseline', 'heat=1 exit=0']]) {
    const child = spawn(bin, ['eval', '--html', '', '--script', script], { env: { ...process.env, BLOOD_JS_JIT: jit, BLOOD_JS_TIER: tier }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (x) => { out += x; }); child.stderr.on('data', (x) => { out += x; });
    const status = await new Promise((done) => child.on('close', done));
    // The portable smoke suite also runs where baseline isn't supported.
    // Never call a fallback a compiled pass or skip an explicit request.
    if (jit === 'baseline' && status === 4 && out.includes('baseline execution unavailable') &&
        !['baseline', 'profile'].includes(process.env.BLOOD_JS_JIT)) {
      console.error('skip compiled register probe: baseline execution unavailable');
      continue;
    }
    check(`js: calls from functions of about 256 registers, ${jit === '0' ? 'interpreted' : jit === '1' ? 'numeric' : 'compiled'}`, status === 0 && out.trim() === '"210 alike"', out.slice(0, 1500));
  }
}
