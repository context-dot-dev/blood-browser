# Built-ins that call back, as bytecode

With the tier on (`BLOOD_JS_JIT=baseline` or `opt`) the built-ins below run from JavaScript that ships in the
engine, so the tier compiles their loop and calls the callback like any function. With it off they are the natives
they always were.

`Array.prototype`: forEach, map, filter, some, every, find, findIndex, findLast, findLastIndex, reduce, reduceRight,
flatMap, sort, toSorted, slice, indexOf, includes, at. `Map.prototype.forEach`, `Set.prototype.forEach`.

`pkg/engine/js/selfhost.blood` has the texts, their little language (a table at its top), the interpreter's side of
its instructions and what compiled code does for them. A name like `$element` is an instruction chosen when the text is
compiled, never a lookup, so a page can't intercept it. The compiler refuses a text that names anything else.

## How a native becomes a closure

A realm gets natives only. Their cells have room for a closure (`Def.text`). On its third call, or the first with 64
elements or more, `selfhost` parses and compiles the text and rewrites the cell: same object, same properties and
shape facts, class function instead of native. `Func.first_site` is NIL for the functions of a text, which have no
property sites. By that the rest of the engine leaves them out of error stacks, `caller`, script lists and coverage,
prints `[native code]`, and never lets one take its caller's frame in a tail call.

With the tier off no cell has that room and nothing is rewritten. Every built-in above then has the place in
`rt.quick` that it had before there were texts: a number for the six that the older tiers know by name (forEach,
map, filter, reduce, sort and slice of arrays), none for the others. `hot_native` calls the numbered ones as the
natives they are (`hot_text`), also through `call`, and `forward_call` doesn't ask for a text.

## When the native still runs

Each text begins with `$native()`. It hands the call to the native

- where the tier is off or can't run: a native up the stack that provides `RunGenerated.Off`, coverage, another realm;
- while the function itself was retired and waits;
- when the callback isn't a compiled function of the realm, or one not seen yet: bound, native, async, refused or given
  up by the tier. The loop would leave compiled code for each element, which costs more than the native.

The native reads its receiver and itself from the caller's window. A compiled call of a plain name passes an undefined
receiver in a register and leaves that place as it was, so `selfhost_native` writes both from the frame first. The
arguments are always in the window, those beyond `argc` read as undefined, and new.target is set to undefined.

slice, indexOf, includes and at have no callback. They begin with `$begin()`, which goes on only in compiled code, and use
`$native_only()` for arguments that need converting, a slice of more than 48 elements and a search of more than 32.

`$sort()` also wants an ordinary array of 32 to 1,000,000 elements and a comparator the native has no shortcut for: not
`x - y`, nor `x.k - y.k` while the first two are small integers. A sort looks at its comparator again between runs, and
`$finish` lets the native go on from its state.

## What compiled code needed

- `baseline.blood`: one line sends instructions from SH_NATIVE on to `selfhost_lower`, which is in selfhost.blood and uses
  the operations of `Lower`; ten names there are open to the package for that.
- The call stub (`bench/js/abi/native.s`): a callee with first_site -1 is pushed although the site is a tail call, and
  mode 4 gives arrow functions of modules an undefined receiver. `tier_driver.blood` has one line for that mode.
- `break` and `continue` that pass no handler or scope are a jump (`jump_out` in bytecode.blood).

## What a callback costs

In user instructions, from the loop, through entry, body and return, to the next element. forEach with an empty callback:
238. The hand-written loop: 272, of which 67 are the loop without the call. The native took 514. No driver takes part.

## How deep callbacks can go

Every level that passes through a native, in either direction, counts in `rt.depth` and ends at `native_limit` (320 in the
browser). A level that runs as compiled code or bytecode only is a frame, and frames end at 16,000. Both throw the same
RangeError. So a recursion through forEach ends at 320 levels where the native runs, at 5,333 where the text does (three
frames a level), and in between where they alternate (619 to 639 with one native in two levels). The machine's stack only
grows with `rt.depth`: 320 levels need less than 4 MB of its 8 with the tier on, 3 MB with it off.

## What a native costs from compiled code

User instructions of one call, interpreter and `exit=0` (so that the code stays compiled), on the trunk at 7993f32:
charCodeAt 768 and 837, slice of a string 1028 and 1036, indexOf of a string 1383 and 1489, Math.sqrt 821 and 1372,
element.id 1832 and 2447. Leaving and coming back is 570 to 860 of that. A call of a script function is 205, and an
operation done in place 25 to 105.

Of 1,278,062 such calls in the reporter's flow on 69e870d, 955,014 were RegExp.prototype.test. Then came String and
padStart (59,811 each), appendChild, createElement and setAttribute (40,726, 40,328, 29,800), Math.round (19,937) and
indexOf of a string (19,443). test, indexOf, includes and round are in place now; what makes text or works on the
document has to leave.

`test` is in place for a pattern of which every ASCII character stands for itself, with or without `i`: `plain_text` in
regexp_native.blood marks it in the seal of the RegExp, and `bench/js/abi/search.s` searches 16 characters at a time and
notes the place for RegExp.$1 and its like. 2,570 instructions became 115 for a search that finds nothing. The same
source, assembled with FIND, is indexOf and includes.

## The lists of the sort

`$at`, `$put` and `$shift` read, write and move up cells of a list that the text made with `$list`. They check the index
and nothing else, so they are only for lists that no script can have. A comparison of an object sort is about 410
instructions: 197 for the call of the comparator, about 50 in it, the rest in the sort.

## Left native

- Typed arrays: their data isn't in the JS heap, so every element leaves compiled code; the hand-written loop is
  slower there than the native.
- Array.from with a function: mostly called on `{ length }`, a Set or a NodeList, whose elements leave too.
- replace, JSON.parse revivers, promise reactions, listeners, accessors: they enter through `enter_directly` in
  call.blood, one function in place of apply, execute and push_frame for a compiled function of the realm.

## Checks

    blood test pkg/engine/js pkg/jsjit
    node bench/js/selfhost-test.mjs jsbench [gc]          # against the natives and node, also under forced collection
    node bench/js/tiergap/instructions.mjs --engines F    # instructions per kernel call
    BLOOD_JS_JIT=baseline jsbench realm 400               # median and fastest ns, heap bytes of an empty realm

A test262 file calls a method once or twice, which doesn't reach the text. Add a harness file that calls each method
on 70 elements twice.
