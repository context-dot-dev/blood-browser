# A baseline for register bytecode

Linux x86-64 experiment, **opt-in**. Run the browser with
`BLOOD_JS_JIT=baseline` (0 for interpreter). Normally this replaces the numeric packet worker, which
remains automatic when the variable is unset. Long initial warm-ups can
use the worker until the compiler is ready (see below). With the default setting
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
    node tests/jsjit/boundary.mjs BIN --require-native
    node tests/jsjit/transitions.mjs BIN --require-native
    node bench/js/tiergap/instructions.mjs --engines engines.json --kernels bench/js/boundary-kernels.js --jobs 1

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
stubs, blind-call bits and trials on a change. Formerly published functions
are one event from reheating. A refused function stops requesting compilation:
only a published function gets HEAT_DONE. A thread without the owner's
nonzero generation cannot publish or enter.

On Linux, after unlinking a function, the driver can return its private
whole pages with MADV_DONTNEED. The owner records the exact entry offset
and whole-page count only after sealing a linked body. Two such bodies
cannot start on the same page. Discard requires the same idle owner,
live generation and exact recorded entry. It does not change permissions,
rewind the allocator or reuse a virtual address. Shared edges, stubs and
realm routines stay until reset. Generated calls reload the live target;
no return into the discarded body is pending at this boundary.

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
operands at that PC or gives the PC back to the interpreter. Actual
throws pass through the original unwind_frames handler search. Coverage
recording uses ordinary dispatch. Interpreter-only and cold cases include
resumable functions, cross-realm activations and switch tables. Merely
having other realms or a CDP session is not a veto.

For a requested warm-up longer than an entire VM fuel quantum, the
browser also offers the numeric worker under the same platform, worker
capacity and process permission checks as usual. This is a choice at job
creation; the port is not disconnected under live bytecode. The static
ObserveHeat layer controls only observation, not the permission to
execute code. Neither off mode has a dynamic meter or an enabled check.

Policy is in jsjit.Tuning, which BLOOD_JS_TIER overrides for experiments
("heat=64 exit=448 saves=48 window=1024 trials=2 cooldown=65536").
Heat below 8 is an explicit short trial: skip sampling and the work
budget. Immediate mode (heat=1) is unchanged.

At ordinary heat the interpreter starts without observing each entry,
backedge or call site. A low-fuel poll samples the script activation,
excluding generators and async functions. The window is at least half
the requested heat in samples, capped at 128 + heat/32. Start detailed
observation on a concentrated burst: one function has a quarter of
those samples and more than one per 64 words of its body and per
16 KiB of potential metadata. A burst in a small leaf does not imply
its whole chain will pay. Compare the body (capped at 128 words)
against eight words of setup per active frame, discounted while the
potential PC and function tables together take less than a quarter
of a chunk. Independently of concentration, 16 windows of samples
on a function suffice, scaled up by the undiscounted setup/body ratio
if greater than one. This can delay a deep hot path but never bans it.
Hand off at a fast-loop instruction boundary, never mid-operation.
An already filled site won't necessarily miss again: prepare lookup
storage and top-level keys at publication, not just on a cold miss.

Calls and loop turns now count separately until compilation. Their sum
must first reach heat. Where all possible counters and descriptors
would take over half a code chunk use its square (capped at 2³¹−1).
Estimate one more interval of work: per entry up to 256 words of the
body, per turn up to half the body or 64 words. Compare to the price
in words (body plus eight for setup). Require 32 units of work per
word, rising to 128 once a chunk of code has been published: measured
cycle payback is longer than instruction payback. These are estimates,
not a promise to recover an investment in any given call.

Growth is also limited across functions, including direct refreshes.
Each low-fuel sample with a script frame earns 32 words, banked up
to 4,096. Charge the price before a compile attempt. Leave existing
code in place for an unaffordable refresh. Deferring initial admission
rechecks after 64 more events; statistics reads don't replenish credit.
After a chunk, direct-arm refreshes also need evidence from the running
code since the previous refresh, at least 32 units per priced word. The
request stays pending and the old target remains valid until then.
Like heat, the two saturating counts and sample count live on Func,
not in a second table of identities. Credit and warmup stay with the
heap, not the current realm.

Sealed code counts towards the process RSS limit, not JS allocation
debt: a sweep cannot free it. Request an RSS check at the next poll
after the first publication and each chunk boundary of published code.
Separately, once per chunk of publication traffic (body, temporary
assembler storage and control row growth), after dropping the plan,
ask the allocator to
return unused pages. This does not reset or unmap generated code.

Every side exit is charged to it in
machine instructions: `exit` when the driver runs the operation and goes back
in, three times that when the interpreter goes on from there. When `window`
exits' worth have come together it is judged, and given up if they cost more
than its native bytecodes since the last judgement saved, at `saves` each, and
the driver boundaries it avoided, at 700 each. Credit an inline built-in
once. A script call linked directly to its callee avoids the trip into
the interpreter and the trip back; credit the callee twice. Public call
counts still count transfers, not credits. These are estimates, not clocks.
With exit=0, never judge or retire on cost. Still count completed and
handed-off exits in the existing misses word (one or three units) for
lookup training. Use the usual short learning sample and refresh it
periodically. Otherwise a free exit would stay in training forever.
At the quarter-window mark, if exits already cost over four times what
the function saved, skip the immediate retries and cool down. Otherwise
keep the evidence and judge normally. After the first profitable
window, judge over eight times as many exits: a burst of misses may be
only one phase of a function. After retirement, try again with the sites
as the interpreter has filled them, `trials` times in all, before a
cooldown. A function refused without publishing a target stops counting
altogether, as do generators and async functions. A previously unknown call can also request a refresh
when the runtime observes a quick target (see below). No address is patched
into running code. Only if the target cannot be recorded in a slot does
`now_known` fall back to the old, trial-limited retry.
Heat (`Func.heat`) and the control words live in the Runtime, not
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
Clear blind-call bits with the target table, and reset the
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
control row, the call-slot index, trial times (profiling only), common routines
and built-ins, then the publication traffic count for this generation.
That last row also has a bitmap through the last call compiled blind.
There are no per-function operand rows. A step copies its narrow or wide
instruction from live bytecode before permitting any callbacks. A RET
returns RSI in place of the consumed entry target; the corresponding
register in the stack is still live.

Starting at word 46, each lowered function gets a stable slot: four
counters (work, avoided boundaries, exit cost, trials with flags) followed
by eight descriptor words (start/regs, first_site/prefix, realm/mode,
constructor shape, spill offset, prototype, new object header, flags).
Retirement clears the descriptor but preserves the slot for reheating:
another compiled function may still refer to the counters by index.
A link compiled before the callee had a slot looks it up only after
checking the live PC target. An address reset recycles the whole pool.

After the slots: a count of slots used, a PC directory, then one word
per function number up to the directory capacity (zero for absent, else
the descriptor's index). Call feedback grows backwards from the direct
transfer count immediately before the target table. The regions grow
independently. No address into the control row survives an entry.

Adding an absolute PC to directory entry PC >> 6 (modulo 2⁶⁴) gives the
target's word index. Absent pages share 64 zeros at the data origin.
Up to half a chunk of addresses, maintain a contiguous prefix following
those zeros; beyond that allocate pages only for published ranges. The
early stubs check prefix bounds and can continue into the sparse part;
stubs first published on large programs need only the directory path.
Storage changes do not force earlier publication or refresh. A resize
rebases the directory; allocated pages retain their index relative to
the data origin. Direct arms can use that index but must always load
the live target. Change the templates in bench/js/abi and regenerate
frames.blood if changing the directory layout.
The constants TW_*, TF_* and TD_* in tier_driver.blood name them.

| Word | Meaning |
|---|---|
| 0, 35 | exclusive PC limit, and PC directory origin |
| 34, 33 | function directory capacity and origin |
| 44, 45 | target data origin, exclusive flat-prefix PC limit |
| 1, 2 and 42, 43 | inner and outer deferred handler: owner depth and PC+1, saved environment. The outer pair is used only while the inner one is |
| 3 to 7 | relative frame depth, stack top, stack limit, handler depth, global |
| 8, 9, 10 | call mode, native calls, native returns |
| 11, 12, 13 | entry base, entry target (return value on RET, native window on 0x81), exit PC |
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

### Crossing the driver boundary

A fresh ordinary activation at the return floor can run directly from
`dispatch`. Publication supplies the target table, generation, realm,
and a heat state of DONE. When a step has had to call script, the state
becomes SPARES; use the full driver from then on. Both states reset with
the generation. No entry address lives in a frame or survives a callback.

The direct path exposes exactly one frame with depth one. The call stub
therefore fails its capacity check and the return stub takes the floor
exit. Neither can use the native call limit, realm or global. The launcher
still gets the current frame base, top, epoch, handlers, fuel, allocation
range, all slices and a freshly looked-up PC target. The C permission
and generation gate and poisoned launcher are the same as for the driver.
Profiling, exit stress, coverage and unusual frame states take the ordinary path.

On RET the stub puts RSI in the already consumed target slot. For a plain
floor return with unchanged bump and no deferred handler, count the return,
restore fuel, pop the frame and take that value. There is no trial miss,
no return into another activation, no code address to resolve and no GC
between the return and the read. All other successful entries hand the actual
packet to `tier_dispatch` **without replay**. It first publishes generated
state and recovers pending handlers, as for any other exit. A new generation,
a function given up or coverage recording still prevents re-entry. Apart
from the native pad below, frequent exits are run by tier_step from the
bytecode itself, by the functions the interpreter's arms use; the rest return to the
interpreter at the exit PC. Counters are moved to the page's statistics when
Blood.getJitStats or CLI timings ask, and before a heap is parked or discarded.

The attempts word is written **per block entered, not per bytecode**: when a call
enters the function (at the bytecode after the copied arguments, or
by the caller on its behalf if the direct entry copies past that point) and at each loop back-edge. Each adds about the number of
bytecodes of its block, at the cost of adding one (`BLOCK_LENGTHS` in
baseline.blood), because judge_trial compares what bytecodes save with what
exits cost. A backedge adds the length of the loop, up to 100 operations,
including forward branches not taken but excluding operand words and
switch tables. Entry uses the larger of half the function's remaining
words and its initial straight-line bytecode count, capped at 60.
With `BLOOD_JS_JIT=profile` the word counts every bytecode as it used to,
since the profile divides by it and subtracts exits from it.

In profile mode, differences of Blood.getJitStats across a step partition
`baselineEntries` (successful launcher trips) into:

- `baselineFromHost`: a fresh root from the runtime, including native
  callbacks and top-level script entry;
- `baselineFromInterpreter`: handoffs from the interpreter, including OSR,
  interpreter returns and handler restarts;
- `baselineFromStep`: a callee entered by a stepped instruction;
- `baselineResumes`: other re-entries in the driver after a side exit.

Direct script transfers and returns within generated code do not launch:
`baselineCalls` and `baselineDirectReturns` count them separately. A trip,
a new function activation and a continuation are not interchangeable.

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

### Call selection

Keep the existing inline and forwarding forms first. For an ordinary
non-tail script call prefer a valid positive feedback chain to a guess:
the interpreter has observed those script targets. The first can be a
warm-up candidate; every arm requires a published target at the instant
of transfer. If no chain is emitted, try the native pad with actual
receiver/slot or register evidence, not a method name alone. Otherwise
use the generic transfer, which can seed an empty script site. A veto
disables script specialization, not native handling. Both kinds of
specialization fall back to the generic transfer on a guard miss; do
not cascade speculative checks or replay a committed operation.
The return stub and feedback word layout are unchanged.

### Ordinary native calls

After the inline forms, a known same-realm native can use a separate
continuation. No NEW, forwarding (call/apply), self-hosted promotion,
projected getter or unrepresentable window. CALL and BARE_CALL
have a byte-sized argument count; INVOKE uses its normal scratch window
and zero or one argument. At execution the lookup must succeed and the
object tag, heap range, native class and full descriptor must match.
A miss still has the original operands. With fuel <= 1, poll as usual.
Otherwise commit the receiver and arguments, charge one tick, and RET
through the launcher with reason 0x81 (charged as exit 1), the call PC
and remaining fuel. Word 12 now contains four bytes (relative window,
relative destination, argument count, quick number) and the next PC in
its high half. It never contains a callable pointer for the pad.

A method projection uses quick byte 255: read the actual method's
projection from the checked callee, try node_call with its normal
resource and realm guards, and use native_window on refusal. Intrinsic
predicates are marked at binding installation, not at a use of the name.
Conversions that might call user code go through WebIDL. An observed
or custom-element attribute mutation also stays on the ordinary path.

For primitive Number and String identities and Number of one through
nine flat Latin decimal digits the checked window can finish directly.
Bounds cover the whole byte span. Other inputs (including minus signs,
non-ASCII, whitespace and coercions) retain the original pad. A success
charges the inline tick and credit and jumps past the packet; failure
takes only the packet tick. Likewise a fused inline boolean charges on
its taken edge, never at the pad. Neither path decrements twice.

After the same descriptor guard, a module can project the result in
the caller instead of landing. Object conversion of an existing object
is identity. A string concatenation can fold primitive strings with the
generated addition routine; on failure the private rope bump is undone
before any conversions or callbacks. For an own-key vector, a miss
takes the typed landing (quick byte 254). On an ordinary non-lazy
argument with an immutable shape and no elements the native result
depends only on shape and operation. Copy its contents into a weak,
private list; a hit still allocates a fresh array and fresh elements.
Never loan the caller the original array or that private list.

The normal `call` forwarding path can predict a target captured outside
the initial activation scope; all target guards still apply. An `apply`
of a genuine empty array can use the existing target/receiver registers
as a zero-argument call window. Nonempty lists and length or index
hooks stay on the general path.

RET is the transfer to permanent code. Only after the poison frame, if
present, and owner gate have unwound and the slice borrow has ended can
the native run. The landing in tier_pad.blood skips call decoding and
tier_step. All packets share the mandatory receipt. Both paths
publish live depth, top, bump, handlers, fuel and the return PC before
any safepoint. The rooted window supplies the callee to quick_call or
native_window, as in step_call. A throw unwinds from this committed call;
success writes the result at the stack offset, even if a callback has
moved the stack. Do not retry the call. A collection, generation change,
coverage, retired function, wrong realm or invalid PC prevents direct
resumption. Otherwise read the current target and slices again and use
the same gated launch. No machine address crosses the native call.

In profile mode, baselineCallExits counts all exits at CALL, BARE_CALL,
INVOKE or NEW. baselineNativePads counts transfers, **not** successes.
baselineCallKinds partitions these exits in order: pad, poll, NEW,
script, other/unresolved (includes wrappers), foreign native, forwarding,
self-hosted, projected, remaining native. Unpadded method classification
is best effort: inspect data properties without calling getters or traps.
Use `node tests/jsjit/native-pad.mjs BIN --require-native --stress`
to include arena rollover inside a callback.

### Script transfers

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

### Direct script transfers

The interpreter samples script callees during warmup, by bytecode PC.
Feedback is a hint, not a proof or a complete census. One word at
`control[control[44] - 2 - slot]` holds three 19-bit Func numbers plus one
(zero means absent), in observation order. The sign bit is a sticky
veto; the other high bits can distinguish native, bound, foreign and
construct observations. The counter at `control[44] - 1` counts all
successful direct transfers, not individual arms. An observed call or a call in a function being
compiled gets a stable slot. The PC index can rehash without changing
the displacement embedded in any caller. Both tables grow geometrically
between entries. Only forget_tier releases slots for reuse. Arity and construction are fixed by the instruction/site. No
heap object is retained.

The first script can seed the site during interpreter warmup, before
the callee has machine code. A blind site learns at its first native
exit, and a generic call compiled before any observations can seed its
slot for later compilation. The extra slots are for published links:
a cold script that cannot answer in generated code takes the ordinary
path without using up an additional arm. The fourth distinct eligible
target permanently vetoes all three. No target is evicted or reordered.

A vetoed **native** slot with bit 57 set is a quick hint, never a
script identity. Bits 0–47 contain the complete native descriptor
(including the realm; decline descriptors that do not fit), bits 48–55
the quick number. An ordinary committed call in the step learns it
only once, when blind, for a same-realm non-projecting descriptor
with a register form at this arity and receiver. That includes
loads through mutable storage and calls compiled with an unrelated
temporary still in the callee register. Use the same deferred refresh
as a script link. Retain neither the closure nor a heap index.

On recompilation the existing inline and forwarding paths come first.
A quick hint and script chain are mutually exclusive. Guard the actual
callee tag, heap range, native class and full descriptor before using the
same lowering as for a known quick target. A target miss goes to the
ordinary call template. An operand miss takes the original call PC,
not a partially charged call. Integer code units use ToUint16 and only
the preallocated Latin-1 range; square roots use numeric operands and
the usual boxed result. No native activation or packet on success.
Number/String conversions retain the checked window and its committed
fallback. No arbitrary native body can run under the machine borrow.
Exercise with `node tests/jsjit/quick-window.mjs BIN --require-native`.

The emitted code compares the site word to zero once. If positive, it
checks the actual closure and tries the Func numbers in order. A match
takes one independent sequence of guards and frame stores. Lack of
target, fuel or room takes the ordinary template with the original
callee and receiver, not the next arm. A non-script or a sloppy receiver
requiring boxing vetoes the site. On a new script identity the shared
EXTEND_SITE routine records a linkable target and sets carry clear only
for a new admission. It restores the stack before the actual call.

On admission, including the first script observed in a blind generic
template, the caller sets bit 33 of its trials word. Continue with
the generic template, without forcing a side exit. At its next eligible
heat check the caller can be republished for all its new targets at
once. A further refresh in that cost window waits for at least the caller's
length in additional work credits. Bits 34–63 remember the last refresh's
work count (saturated, with zero reserved for no refresh).
This does not reset its cost window or erase a retirement. The
request is not a target or return address. The original code remains
immutable and every continuation still resolves its PC in the current
table. In particular, a caller can be live below a recursive invocation
which recompiles it.

The direct arm compares the live class
and Func number, not closure identity. Realm and bytecode layout belong
to that Func. It reads the actual environment, never a captured constant.
It checks the entire callee range and spare frame, then installs the same
two PCs, window, arguments, slots, handler depth and counters as an
ordinary transfer. The generation gate is unchanged; the destination
is read from the live target table, not a patched function address.

For simple parameters, a disjoint initial undefined CLEAR and canonical
ARGs for supplied actuals can be replayed in order at entry. Neither
throws nor calls or polls. No original label is removed. Missing ARGs,
defaults, TDZ initialization and parameter environments still run in the
body. Profiling keeps its per-instruction entries. Tail calls and NEW
remain generic. RET cannot establish how the frame was entered or that
the caller is still published: use the same return template even after a
direct call. There is no second frame ABI or stack of return addresses.

Changing only the machine-code generation invalidates addresses but
preserves the meaning of bytecode and Func indices. **Before reusing
any unit, Func, site or bytecode indices, call `forget_tier` on that
runtime**, not the internal address-only reset. This clears both the
observations and the compiled callers that relied on them. A recycled
number on its own is not an identity guard.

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
own and inherited presence, and private for-in key snapshots. Every property
instruction falls back to it, so a site that was empty when its function was
compiled, or has more shapes than an inline cache holds, no longer leaves
each time: the first exit adds the entry (`learn`, called by the single-step
dispatch) and all sites use it from then on.

The fourth word of each lookup entry independently caches a shape/key
pair and one own-presence bit. A key probe and the corresponding data
read can no longer evict each other. Immutable key vectors can seed
positive tests. Shape changes and dictionary renewals obey the ordinary
lookup rules. Weak vector and enumeration entries are cleared before sweep.

A compiled for-in loop learns the normal ordered key array for an ordinary
receiver and ordinary prototype chain. The shape and dense list identify
the own keys; prototype objects, dictionary receivers and receivers with
dense elements are watched for changes. The first cursor is a weak template
in the lookup table, discarded before sweep. Every walk gets its own position
and receiver. Generated advances check shape, dense list and epoch, not the
lookup table. On a change, the interpreter can consume the same general
enumerator at its current position; it never restarts the walk. Proxies and
exotic objects still use the ordinary enumeration logic. When the first
advance is adjacent to setup apart from the completion-register load,
an empty or singleton hit can consume it immediately, leaving the
exhausted shape-zero cursor. Other entries still run the original code.

Run `node tests/jsjit/enumeration.mjs BIN --require-native` for differential,
seeded mutation and warm-exit checks.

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

The regions of the control row can be shorter than the full program. A function number or bytecode position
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
