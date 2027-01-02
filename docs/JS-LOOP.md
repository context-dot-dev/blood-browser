# The interpreter loop

`hot_run` in `pkg/engine/js/hot.blood` executes the frequent instructions; `interpret_all` in `interpreter.blood`, the
one loop there was before, knows every instruction and every case, and executes what `hot_run` hands back. `interpret`
starts an activation in the first and goes on in the second. The second executes the handed-back instruction
without first retrying it in the fast loop.

## Where the instructions went

`dispatch_mode` spent 88 to 153 machine instructions per bytecode, depending on the kernel, not counting its helpers.
From its machine code, for a MOV of 59:

- 43 before any arm began. Three operands were decoded whether the instruction had them or not, narrow and wide form in
  one path; a range test sent the binary operators and JFCMP one way and a jump table the rest another.
- Every register operand loaded the length and the pointer of `rt.stack` again, and compared. A store also looked whether
  the vector is borrowed (`cap == 0`).
- A binary operator chose twice: the arm, then `match k`. GET read four fields of its Site through four checks.
- pc, frame, operands and `base` lived in the machine's stack: one function of 39 KB had more live values than registers.

## What `hot_run` does about it

- The registers of the frame are one slice of 256 values, `regs`, checked when a frame begins or comes back. An operand of
  one byte is inside it by construction, so the compiler drops the check. A bad index elsewhere is a trap as before.
  A register next to an operand isn't: the receiver of a call can be 256. Mask only what came out of the instruction.
- The first byte with the wide bit selects the arm, 256 ways and one jump. An arm decodes the operands it has.
- It holds little else. The other vectors are read from `rt` where they are used: as local slices they were loop
  variables, stored and loaded on every turn. Fuel and `top` stay in `rt` too.
- An arm changes nothing before it knows that it can finish. Otherwise it returns the pc, and `interpret_all` starts the
  instruction from its operands.
- A call that `interpret_all` makes without a native frame is made without one here, or left to it. A page has 640 native
  frames and 16,000 of scripts: `f.call()` went through `native_window` once, which takes two, and a recursion over a
  list of 1,000 links ended in a RangeError. `depth_tests.blood` has the depth that each way of calling has to reach.
- Whatever needs the whole runtime is out of line: `hot_call` (tail calls and short answers), `hot_native`,
  `hot_property`, `hot_make` (cells, and the instructions that are only a call of `slow_op`, including `super` property
  operations), `hot_plus`, `hot_index`.
- The usual call is written out in its arm. As a function it was never inlined, and handing it the eleven values cost half
  of the call.
- Most callbacks end in `hot_run` and never enter `interpret_all`.
- With the numeric worker, a positive retry countdown only needs a decrement. Its body and back edge still run.
  A due or invalid slot goes to `interpret_all` for the worker and ownership checks.
- With the tier on, calls, returns and back edges ask `tier_event` as in `interpret_all`. A positive answer
  saves the PC and yields to `dispatch` for `tier_check`. A negative one leaves the register slice alone.
  Both loops can run `slow_op` directly: see Stack. An indexed miss in the tier's hot loop goes there
  without trying the same probes again; a binary operation without a fast arm uses `binary` via `hot_make`.

## Named properties

A short GET or PUT on an object that doesn't hit a data slot goes to `hot_property`, not back to instruction dispatch.
Wide GET and PUT go there with all their operands, including register and site numbers above 255. The helper
saves the continuation before calling out. A real miss uses the same lookup and cache fill as `interpret_all`.
An accessor hit re-reads the pair: the site's four secondary entries remember displaced accessor locations as well as
data. Own offsets follow the receiver's current storage; a change to the watched chain invalidates prototype addresses.

A native accessor still uses `call_accessor`'s rooted window or its existing short answer. An ordinary compiled getter
or setter of this realm can instead enter a script frame like a method. GET receives the result in its destination;
PUT lends its source as the argument and discards the return in the first register of the frame just popped.
The loop reloads the top frame and register slice in either case: the stack may have grown, and execution may now
be in the accessor. A lookup through `super` keeps the base distinct from the receiver and uses the general lookup.

Once in `interpret_all`, a frame larger than the register window doesn't try `hot_run` before each instruction.
One out-of-window operand after another would otherwise cost two dispatches apiece. A smaller callee can still
enter the fast loop, which may return to that caller.

## Things the compiler does

- **A change to one arm moves all others by 1 to 10%.** The arms share one allocation of registers. Refreshing `regs` in
  twenty more arms made every opcode 10% dearer. Inlining the double arithmetic cost 0.5% of the app, moving it all out of
  line 1.5%, folding four checks of the callee into one word 0.4%. Measure the whole table after each change.
- `@inline(always)` holds for one-liners. Larger functions, and those in another shard of the browser build, stay calls.
- A tag test against a constant becomes two 64-bit immediates. The tags pass through `black_box` once per entry, which
  leaves a shift and a compare.
- jsbench and the browser compile the same source to different code. Trust the browser.

## Measuring

Wall time can't resolve this; user instructions repeat to 0.1%. Report cycles beside them, pinned and interleaved: the
loop runs at more instructions per cycle than the rest of the engine, so it saves fewer cycles than instructions.

    perf stat -e instructions:u -- blood-browser eval URL --wait-until load --script 'EXPRESSION' --json

Load a page that prepares the work and one that also runs it N times; the difference divided by N is the cost of one.

## Stack

The driver yields to `dispatch` before entering the interpreter, so the two never stack their machine frames for the same activation.
A native that calls back into a script holds the frames of `interpret_all` (3.3 kB) and `hot_run` (0.6 kB) if an
instruction of that activation was handed back before. `tests/smoke/smoke.mjs --js` recurses through every kind of native
with three quarters of the usual stack.

`delete` is in shape.blood: the second object that loses the same property of the same shape shares a shape with the
ones after it (`shape_without`). Each had a shape and table of its own, and those are never freed.

With the baseline compiler enabled, calls, returns and back edges ask
`heat_event` and `tier_check` whether to return to the driver. When disabled
these checks are constant false. See [the tier contract](JS-TIERS.md).

## Making things

`closure`, `push_new` and `plain_array` remember what came out last time: for a function the shape and name of its
closures and the prototype and shape of its objects (`births`), for a realm the shape of an array. Shapes are never freed
and keep their prototype alive. Releasing an evaluated unit clears both birth words before the number is reused. `push_new` is the whole of
`new f(...)` for ordinary functions and classes without fields: it runs no script, collects nothing, and has changed
nothing when it returns false. `push_frame` tries it before the general constructor path.
