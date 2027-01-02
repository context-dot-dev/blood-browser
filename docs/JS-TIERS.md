# A baseline for register bytecode

Linux x86-64 experiment, **opt-in**. Run the browser with
`BLOOD_JS_JIT=baseline` (0 for interpreter). This replaces the numeric packet worker, which
remains automatic when the variable is unset. With the default setting
the new compiler does not publish code or map its arena. Use Blood.getJitStats: baselineAttempts, baselineCalls and
baselineCompileNs are cumulative; enabled refers to the old worker.
An explicit `baseline` or `profile` request requires a supported build and
permission to execute generated code. If unavailable, the browser prints
`blood-browser: baseline execution unavailable` to stderr and exits 4
for a script-enabled page job or a server forwarding the request to its
pages (HTTP, CDP and WebDriver). A job with `--no-js` still needs the tier
if it explicitly evaluates a script or waits on a JavaScript expression.
Help, version, reference, doctor, static jobs and commands whose pages
force interpreter mode (MCP, run, agent) remain available. Check the
message: 4 also covers page failures, including HTTP errors under `--fail`.
Individual functions may still be interpreted with the compiler available.

Do not enable on untrusted pages without independent validation of the
emitter, guards and lifetime protocol.

    blood build jsbench.main -o /tmp/jsbench
    /tmp/jsbench guards
    env -u BLOOD_JS_JIT /tmp/jsbench reuse
    BLOOD_JS_JIT=0 /tmp/jsbench reuse
    BLOOD_JS_JIT=baseline /tmp/jsbench reuse
    BLOOD_JS_JIT=baseline BLOOD_JS_TIER=exit=0 /tmp/jsbench reuse
    BLOOD_JS_JIT=baseline BLOOD_JS_TIER=poison=1 /tmp/jsbench reuse
    taskset -c 4-11 /tmp/jsbench baseline file.js 20
    node bench/js/baseline-test.mjs /tmp/jsbench
    (cd bench/js && python3 -c 'import run; run.fetch(True)')
    taskset -c 4-11 python3 bench/js/all.py /tmp/jsbench 1 gc
    taskset -c 4-11 python3 bench/js/all.py /tmp/jsbench 16
    /tmp/jsbench codegen file.js setup.js sizes   # code size by opcode, compile time, hash of all code
    python3 bench/js/encodings.py
    python3 bench/js/instructions.py off=BIN on=BIN:baseline keep=BIN:baseline:exit=0
    python3 bench/js/abi/templates.py

The file evaluates to a repeatable zero-argument function. Setup, three
plain warmups and three generated-mode warmups precede paired calls.
The expected result stays rooted across the generated call. SameValue
distinguishes signed zero and accepts NaN. Whole factories are unchanged;
all.py adds both Node modes. GC mode forces full collection at the first
200 exits and every 512th after them, callbacks included, never
inside a no-GC boundary. Output after the checksum: interpreter and tier
ns/call; total compile ns (emission/fixups only), static instructions and
code bytes; attempts; exits for RET, unsupported/call, numeric/control,
memory and fuel; reserved cold field (zero, no per-fetch charge); native pushes including tail
reuse; native pops. Counts cover timed calls, compilation includes warmup.
Shared stubs and mapping costs are not in per-function code metrics.

## Execution

RunGenerated is in the jsjit namespace on the engine side of the package
boundary because its signatures need js.Value and js.Frame. The browser, jsprobe and jsbench
privileged roots declare the typed, generation-checked bb_code_run entry and provide Generated.
The page root checks platform and mapping policy. Off never publishes or
executes. Natives run through an operation of the same service and keep the
permission, so a script they call back may enter compiled code at any depth:
it shares the cache, with a new return floor. The arena, the generation number and
the tuning are state of the process (pkg/jsjit/process.c), reached through
PageProcess; see generated-code-permission.md. Leaf, scalar, array and other existing
helpers that bypass dispatch are not generated dispatches.

Ordinary script calls use the VM stack. Native-to-script reentry also
leaves machine frames behind, sometimes both the driver and the full
interpreter. The configured call-depth limit alone cannot bound this:
inlining and the type of side exit affect the size of those frames.
On the baseline path, each caller of run_frames (execute, the direct
native-to-script entry and a generator resume) checks the current
thread's stack position against its pthread bounds before dispatch. It
raises a RangeError if the bounds are unknown or less than 2 MiB remains
for unwinding, handlers and nested parser or layout work. A resume asks
before it marks the generator running, so a refused generator is still
suspended and continues when it is asked again with more room. A
continuation after `await` cannot be asked again, because the awaited
value has been delivered: a refused one ends the async function or
generator and rejects its promise or the request that was running, as
an exception from the body would. Only the bounds are cached, not a
stack pointer. This is separate from arena ownership.

## Lifetime

Compiled code belongs to the process, not to a heap. It is packed
into an arena of 1 MiB chunks, 32 at most, and counts generations.
The owner installs only a published launcher for the current generation.
The driver links each function against a reservation and publishes it
with the same reservation; a failed check returns to the interpreter. Publishing
makes the shared page writable, copies and makes the range executable again;
no page is ever both. JavaScript runs on one thread per process and generated
code never calls out, so nothing executes in the arena meanwhile. Before compiling a function, the driver must publish the launcher,
stubs and shared routines. An unrepresentable routine plan is a refusal,
not a reason to clear the arena. Capacity or publication failure permits
one reset and retry per request. A failed page protection change may have
already reset the arena; compare generations first. A failed reset stops
the heap's attempts. A relative branch out of range retries with nearby
routines, without a reset. Three successive publication failures stop
compilation in that heap until a new generation.

The driver compares generations before entry and forgets targets, descriptors,
stubs, decoded words and trials on a change. Formerly published functions
are one event from reheating. A refused function stops requesting compilation:
only a published function gets HEAT_DONE. A thread without the owner's
nonzero generation cannot publish or enter.

A process that begins another page or job (`cdp_page`, `worker_main`) resets the
arena too, so that no code of another browser context stays mapped. Navigation
doesn't: other runtimes of the page may have code there. There is nothing to release when a heap dies, is traded, restored
or parked, and `rt.tier = []` is always safe.

What compiled code embeds, and why it stays true across collections:

| Constant | Kept valid by |
|---|---|
| shape numbers, slot offsets | shapes are only appended, never renumbered; the fields used never change for a shape that is not a dictionary |
| holder and watched slot addresses of a site | the epoch in control word 14, which any change to a watched object raises; the receiver's shape keeps the prototype chain marked |
| a built-in that a call site compares its callee with | a tier row of them is a root until the code is forgotten |
| numbers of cells in displacements | cells do not move, and RDX is the heap's address of this entry; a function that would name a cell from 2 GB on is not compiled (`Lower.word_at`) |
| constants, unit names | rooted while the unit lives; the tier is invalidated before a released range can be reused |
| intrinsics, lexical scope of a realm | roots, set once when the realm is made |
| prototype and header of a constructor's instance | its root shape is never renewed and marks the prototype; the stub compares shape and prototype again |
| function numbers, bytecode positions, site ranges | stable for the lifetime of the unit; see Reusing evaluated bytecode below |
| counter offsets | counters stay in front of the regions that move |

Realms share the cache. A function is compiled while its own realm is current
and runs natively only then; the call stub compares the callee's realm with
control word 15, and the return stub the caller's.

Dispatch selects the ordinary loop or the one that also checks for
publication at entry, calls, returns and back edges. An interpreter
handoff to the driver leaves a live frame and returns EMPTY. This
internal sentinel cannot be a JavaScript value, not even undefined:
hot and full returns, promise suspension and yield reject it as an
activation result when the tier is enabled. A side exit uses the
predecoded operands or gives the PC back to the interpreter. Actual
throws pass through the original unwind_frames handler search. Coverage
recording uses ordinary dispatch. Interpreter-only and cold cases include
resumable functions, cross-realm activations and switch tables. Merely
having other realms or a CDP session is not a veto.

Policy is in jsjit.Tuning, which BLOOD_JS_TIER overrides for experiments
("heat=64 exit=280 saves=48 window=256 trials=4 cooldown=65536"). A function compiles
after `heat` calls and backedges in the interpreter, including OSR at a loop
latch, when its inline caches are warm. Every side exit is charged to it in
machine instructions: `exit` when the driver runs the operation and goes back
in, three times that when the interpreter goes on from there. When `window`
exits' worth have come together it is judged, and given up if they cost more
than its native bytecodes since the last judgement saved, at `saves` each, and
the calls it took natively, at 700 each. It
then compiles again at once, with the sites as the interpreter has filled them, `trials` times in
all, before a cooldown. One thing else compiles a function again, out of the same trials: a call of which
nothing was known when it was compiled (`Baseline.blind`) leaves for a built-in that has a form in place
(`now_known`). Heat (`Func.heat`) and the control words live in the Runtime, not
in JS objects. Runtime.trade swaps them with their owner; checkpoints start
empty. Publication is private RW then RX, never RWX. The compiler accepts
VM-produced code, not arbitrary supplied bytecode. Register slots are
verified against the function window. The index of every object, string or
scope taken from a register is checked against the heap's length before it
is used. Words at a fixed offset inside a cell whose shape or class was
just compared need no check of their own, nor does a cell's own list.
Bump allocation checks
the whole reservation before writing and updates handed at exit. Guards
for lazy closures, scope slots, array holes and frozen stores, shape,
prototype epoch and constructor prototype data slots precede commit.

### Reusing evaluated bytecode

A process generation does not change when a heap recycles an eval unit.
Before returning any of its numbers, the first release of a full sweep
calls `forget_tier` for this heap. Even retained callers must warm up again.
This discards the PC targets, call descriptors, trials, shared routines
and built-in identities, without resetting another heap's arena. Clear the
lookup table too: top-level names use unit numbers, not a shape epoch.
Clear decoded instructions with the target table, and reset the
function heat and both birth words even for a closure never compiled.

No collector can run in the launcher. On leaving it, the driver restores
the live length of the frame vector and the stack top before any collection.
A suspended caller keeps a frame and a bytecode PC, never a native return
address. The next entry reads its target again. The reuse check heats a
kept method caller, drops its evaluated callee, collects and installs a
different function at the same function number, PC and first site.

The same reuse check requests a full collection under simulated page
pressure at a hot loop back edge. It requires the capacities of all three
stores to fall and checks subsequent object and string operations, including
an advance of the generated work counter in baseline mode. No heap or text
base survives the launcher call, even if a poll collects without allocating.

## SysV contract

The first argument of `bb_code_run` is a generation. It is checked before
calling the installed launcher and is **not** passed on to it. Refusal
returns all ones (`UINT64_MAX`); reason 255 is reserved so that this is
never an ordinary exit.

The call stub receives the callee in RAX, receiver in RSI and resume PC
in R11D. R10D holds four bytes, high to low: parameter, argument count,
destination and window. The return stub receives the result in RSI.
The register and slice convention below describes the launcher and
the code it enters, not the C wrapper.

Entry receives full stack (RDI, RSI), heap (RDX, RCX), fuel R8, mutable
control R9 (length at rsp+8) and the frame suffix above the return floor
(rsp+16/+24), then the text of strings: `rt.latin` (rsp+32/+40) and
`rt.wide` (rsp+48/+56). All lengths are elements. Text cannot move while
compiled code runs: it makes ropes, which are cells, and never text. What
a built-in or the collector does happens in the driver, and the way back is
another entry, which takes the addresses anew, in a nested `tier_dispatch`
too. The launcher rebases RDI using
control[11] and jumps to control[12]. The no-argument PageProcess.enter
probe and this typed entry use the same owner/generation gate in process.c.
The typed entry takes a generation, not a caller-selected address. Result RAX: absolute PC in high 32, reason in bits 24..31,
remaining fuel below. Debt goes in as zero and is preserved on exit.
No slice borrow survives a poll, callback, exception or collection.

Runtime.tier is packed to fit the Blood access-analysis budget. Rows: the
control row; decoded instructions (three words each: word and a, b and
c, opcode and next PC); compile time of the running trial, when profiling.
The control row has the control words, then from word 44 four counters per
function (native bytecodes and side exits of this window, native calls in,
trials), then eight descriptor words per function (start/regs,
first_site/prefix, realm/mode, constructor shape, spill offset, prototype, new
object header, flags: 1 for having called a script function through the
driver, 2 for a constructor that is not derived), then a native address per bytecode position.
The constants TW_*, TF_* and TD_* in tier_driver.blood name them.

| Word | Meaning |
|---|---|
| 0, 35 | number of native addresses, and the word they begin at |
| 34, 33 | number of functions, and the word their descriptors begin at |
| 1, 2 and 42, 43 | inner and outer deferred handler: owner depth and PC+1, saved environment. The outer pair is used only while the inner one is |
| 3 to 7 | relative frame depth, stack top, stack limit, handler depth, global |
| 8, 9, 10 | call mode, native calls, native returns |
| 11, 12, 13 | entry base, entry target, exit PC |
| 14, 15 | epoch, realm |
| 16, 17, 32 | call stub, return stub, launcher generation |
| 18, 19 | bump and its end |
| 20 to 24 | exits by reason |
| 25, 27 | generation of every address here; refused publications in a row |
| 26 | not 0 to collect while running, for tests; counts the exits |
| 28 | native bytecodes already reported |
| 29, 30, 31, 38, 40 | bytes, nanoseconds, bytecodes, functions compiled, functions given up |
| 36, 37 | time stamps, when profiling |
| 39 | the policy that every entry reads: cost of an exit, window, profiling |
| 41 | native bytecodes of closed windows |

The driver writes what an entry needs in one go and enters again after a side
exit without validating again while the activation stays the same: a new
generation, a function given up or coverage recording show as a missing
target. The frequent exits are run by tier_step from the decoded operands, by
the functions the interpreter's arms use; the rest run one instruction of the
dispatch loop. Counters are moved to the page's statistics when
Blood.getJitStats or CLI timings ask, and before a heap is parked or discarded.

The attempts word is written **per block entered, not per bytecode**: when a call
enters the function (at the bytecode after the copied arguments, which every
call passes) and at each loop back-edge. Each adds about the number of
bytecodes of its block, at the cost of adding one (`BLOCK_LENGTHS` in
baseline.blood), because judge_trial compares what bytecodes save with what
exits cost.
With `BLOOD_JS_JIT=profile` the word counts every bytecode as it used to,
since the profile divides by it and subtracts exits from it.

Words 1/2 and 42/43, the waiting handlers: the low half of the first word
is the TRY's position plus one (21 bits), then how many handlers of
`rt.handlers` to drop before this one is pushed (10 bits), then whether it
is a FINALLY. The upper half is the owner's depth; with depth zero the word
is only a number of handlers to drop, for an END_TRY whose TRY the
interpreter ran. Only baseline_publish_handler reads the format; the driver
still passes any nonzero word to it, 42 first.

Frame is repr(C), 56 bytes. Offsets 0..36 by four: window, args, handler,
pc, base, func, dst, argc, flags, realm. Boxed new_target at 40,
caller_realm at 48 and first_site at 52. During a synchronous borrow up
to four spare vector slots are exposed. Depth is explicit in control;
on exit truncate to live depth before anything can observe roots. GC
continues to scan frame.new_target directly, without a second root list.
A full suffix exits rather than growing under a live pointer.

CALL, BARE_CALL and INVOKE validate kind, realm, fuel, capacity and
published metadata. Copy the available argument prefix and initialize
the fixed registers. Method hits reload the function; a miss runs the
ordinary arm. Sloppy nullish substitution uses the realm global; boxing
exits. Modes in a descriptor: 1 strict, 2 sloppy, 3 arrow (global), 4 arrow
of a module (undefined), 5 class (NEW only); 0 can't be called from compiled
code. What the stub knows goes into the next frame and above the top at
once, before the last guard: nothing reads either until the depth moves.
Eligible strict tail calls take the caller's frame and its registers from
the first it ever owned, so a chain of them does too. NEW handles warmed
ordinary constructors with an own data prototype, and classes with a
written constructor and no fields; the header in the descriptor says how
many words the instance has. Derived classes exit. RET checks flags and handler depth, substitutes
the receiver for a primitive ordinary constructor result, and resolves
the caller PC through the trusted table. No native return address lives
in the JS stack or frame. See bench/js/abi for annotated reference
assembly; templates.py checks the fixed bytes against clang/objdump.
The runtime emits and publishes code in Blood without an external tool.

Named accessors leave for `step_property`. The shape and epoch guard the
location of a pair, not a data word or a particular function. This applies
to the secondary slots as well. The step uses the interpreter's guarded
accessor entry and pays the return tick through `FRAME_ACCESSOR`, not a
plain call stub. Internal built-in text needs a real call window even as
an accessor: its fallback may restore two words before the arguments.
`jsbench guards` exercises the entry and return limits on compiled sites.

## What an instruction compiles to

pkg/jsjit/x64.blood is the only place that knows encodings; the compiler
uses its named operations. bench/js/encodings.py assembles every form with
clang and generates x64.tsv and x64_forms_tests.blood from it.

* The usual case is inline. Tags are compared in memory (`cmp dword
  [rdi+slot*8+4],tag`), which takes no register and no shift.
* Slow paths follow the function and jump back in. Longer ones are
  routines that a realm's functions share (ROW_COMMON), published once after
  the stubs and found by the realm, its global object and the lookup table.
  What changes while they live can't be in them: EXTEND compares with the
  shapes of two prototypes, so it and WRITE_KEYED stay behind each function
  that uses them. Functions reach routines and stubs by direct jumps, for
  which `place` says where a function will be before it is published. Routines are called with values in RAX and RSI: ToBoolean,
  equality, conversion to double and int32, boxing, addition with ropes,
  typeof, property lookup, extending an array, Map and Set probes. A set
  carry flag means no and nothing changed; the instruction then leaves.
  Constants (EMPTY, UNDEFINED, the int tag ...) sit behind the routines.
* Each bytecode stands alone. Any of them can be entered after an exit, so
  nothing learned about a register survives to the next one.
* A site compiles to the shapes it has seen. The values in the activation
  that made the function hot, followed through MOV, GET, SCOPED and TOP,
  give guesses for sites that have seen none and for callees that are
  built-ins; the code compares before relying on one.

Short ropes from generated addition can retain all intermediate strings.
During ordinary fast tracing a live Latin-1 rope of at most 16 units
(one cell of bytes) can instead use spare character-buffer capacity.
No character buffer grows during marking. Wide or longer ropes, a full
buffer and the slow trace path retain the ordinary tracing rules.

### Lookup table

lookup.blood keeps facts about pairs of shape and key in a cell of raw words
in the heap: offsets, addresses on prototypes with their epoch, transitions,
own and inherited presence, and the steps of a for-in walk. Every property
instruction falls back to it, so a site that was empty when its function was
compiled, or has more shapes than an inline cache holds, no longer leaves
each time: the first exit adds the entry (`learn`, called by the single-step
dispatch) and all sites use it from then on.

### What still leaves

Native functions without an inline form (all of the DOM, string methods:
their text is outside the heap), DOM getters and setters, `delete` of a
property that exists, typed array elements (their bytes are outside the
heap), text that has to be compared or converted, growth of a list, class
construction, generators and async functions.

A callee whose first_site is -1 is a built-in with internal text (JS-SELFHOST.md): a tail site pushes a frame for
it, so error stacks keep the caller. Instructions from 144 on are its own and are lowered in selfhost.blood.

## Checks against a changed entry

Compiled code may read the native stack up to the length of wide text at rsp+56 (one word further inside a routine) and
nothing above. `poison=1` in BLOOD_JS_TIER makes the launcher copy the arguments below eight words that are no
addresses, so code that still expects an argument there faults. Both differential harnesses set it, and fail if no
compiled code ran.

The regions of the control row end where the last compiled function needed them. A function number or bytecode position
that does not come from code that just ran is compared with TW_FUNCS or TW_TARGETS before it is an index: `descriptor`
and `target_word` in the driver, both stubs, and `selfhost_published`.

## Still needed

More polymorphic sites, callbacks from pkg/engine/web natives, and native
code for resumed activations. Before optimizing, measure dispatch
bypasses separately and add deoptimization maps and explicit safepoints
against this same frame/stack representation.

### Driver regression checks

The Linux x64 PR integration job runs the browser-only late-name, CLI timing
and navigation checks. Run the following separately on a Linux x64 development
or evaluation host with executable mappings enabled, permission to trace child
processes with strace (including fault injection), setarch linux32 support and user instruction
counters available to perf. The browser-only job does not build the two extra
entry points or require tracing or performance counters. Missing prerequisites
are errors, not passes.

    blood build jsbench.main -o /tmp/jsbench
    blood build jsprobe.main -o /tmp/jsprobe
    node tests/jsjit/realm.mjs /tmp/jsbench
    python3 tests/jsjit/refused.py /tmp/jsbench /tmp/jsprobe /path/to/blood-browser
    python3 tests/jsjit/dispatch.py /path/to/blood-browser
    python3 tests/jsjit/tuning.py /path/to/blood-browser
    python3 bench/js/instructions_test.py
