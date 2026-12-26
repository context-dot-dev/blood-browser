import assert from 'node:assert/strict';

import {filterRegex, jsLiteral} from './util.mjs';
for (const [pattern, value, expected] of [['.*','x',true],['foo.*bar','fooZZbar',false],['foo|bar','bar',true],['^foo','foobar',true],['bar$','foobar',true]]) assert.equal(filterRegex(pattern).test(value), expected);
assert.deepEqual(Function(`return ${jsLiteral({quote:'\"', tag:'<x>'})}`)(), {quote:'\"', tag:'<x>'});
console.log('lab util filters and literals: ok');
