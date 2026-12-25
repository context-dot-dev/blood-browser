import test from 'node:test';
import assert from 'node:assert/strict';
import {offset,classify} from './residual.mjs';
import {encode} from '../lab/png.mjs';

test('distinguish a vertical translation from a textureless region',()=>{
  const a=new Uint8Array(64*64),b=new Uint8Array(a.length);
  for(let i=0;i<60*64;i++){a[i]=(i*i*31+17*i)%251;b[i+64]=a[i];}
  assert.equal(offset(a,b,64,64,[10,20,50,45]),'y1');
  assert.equal(offset(b,b,64,64,[10,20,50,45]),'aligned');
  assert.equal(offset(new Uint8Array(a.length),b,64,64,[10,20,50,45]),undefined);
});
test('partition mismatches, including overlapping labels and pixels outside boxes',()=>{
  const solid=v=>encode({w:4,h:3,data:Buffer.from(Array(12).fill([v,v,v,255]).flat())});
  const m=classify(solid(255),solid(0),[['text',1,0,2,2],['img',0,-2,3,7]]);
  assert.equal(m.changed,12);
  assert.deepEqual(m.hits,{outside:3,text:2,img:7});
});

import {gaps} from './impact.mjs';
import {textSimilarity} from '../lab/score.mjs';
test('trigram gaps preserve multiplicity and distinguish missing from added text',()=>{
  const delta=(x,y)=>gaps({ref:x.length,got:y.length,dice:textSimilarity(x,y)});
  assert.deepEqual(delta('abcabc','abc'),{lost:3,added:0});
  assert.deepEqual(delta('abcd','abce'),{lost:1,added:1});
  assert.deepEqual(delta('','abcd'),{lost:0,added:2});
});
