# A second tier for JavaScript

## Status

Stage 1 is an **unwired front end and reference evaluator**. Only tests
build graphs. No executable page, compiler switch, change to the interpreter,
or persistent optimizer state in Runtime, Host, Page or checkpoints. On
5427afd4 use `BLOOD_JS_JIT=baseline` to measure the baseline and `0` for
interpretation (unset still permits the numeric worker). Once integrated,
promotion will be automatic under the baseline's permission. There will be
no separate opt-in mode; `0` must disable both tiers.

The original prototype (c96707dd) established the SSA and exit model.
The later local continuation through 39584241 includes fixes for constants
across calls, pinned loop-entry states, liveness through finally, signed
remainder and closure identity. This port uses that evolution of the front
end rather than reintroducing the earlier failure modes. Keep the existing
baseline as the authority for bytecode and the semantics of slow steps.
The only visibility change is to let the builder ask Lower.instruction
whether a single operation has a baseline sequence. This writes scratch
bytes and labels, never links or publishes them.

The old back end is **not** ready to install: preserve the ideas behind
linear scan, GP/XMM homes, parallel edge moves and out-of-line exit stubs,
but revalidate them against [today's ABI](JS-TIERS.md). Do not port the old
root flag, forced addresses, control offsets or private dispatcher.
Control word 35 is the target origin, not an optimizer flag. Old scratch
words would overwrite policy, handlers and counters. LOAD and JFCMP
exchanged opcode numbers since the original version. Always use symbolic
opcodes and decode_base.

## What provides feedback

Build synchronously against a quiescent runtime. Inputs are a compiled
Func, its unit, bytecode, constants, an absolute entry PC, an OptAsk
(caller's live register base, callee and build budget), and explicit
per-PC feedback. The graph is valid **only for this heap and this
incarnation of the program**. It is not a cache across scripts.

* bytecode.blood fills Site records on named accesses. Index with
  first_site + operand c. There are four shape/slot pairs plus watched,
  accessor and read-only flags, a possible inherited holder and epoch,
  and INVOKE scratch and argument positions. For a displaced watched
  entry check **accessors** too: an accessor pair or relative offset is
  not a data address. Top-level loads consult the unit's NameIC bindings.
  lookup.blood can learn additional facts on baseline misses, but a
  lookup-table hit is not a permanent offset proof.
* opt_peek follows values still held by the VM, such as a script
  closure's actual environment, a property in a known layout or an
  incoming register. They are hints. opt_targets also considers
  closures made within the graph. Use the actual environment after
  checking the function; a Func number alone does not identify a closure.
* opt_failed updates the diagnostic OptFeedback vector at the original
  instruction PC, not the relocated bailout PC. Low three bits are a
  retry mode. Start with I32; a numeric miss can retry F64; incompatible
  types can skip directly to ordinary lowering. Mode 2 prefers a baseline
  sequence, 3 VM semantics. Other guards accumulate a count above bit 7
  and back off at 1, 8 and 24. A moved guard first sets OPT_STAY so
  speculation on a path never taken doesn't prematurely generalize it.
* Baseline Lower.count and loop turns charge estimated block work to
  TF_ATTEMPTS; the driver also records calls, misses and trials. Profile
  counts individual instructions instead. These counts are **not** a
  per-PC type or callee log. On this base no production code records
  OptFeedback. In stage 2 sample at existing entry and poll handoffs,
  and collect useful operands at already-taken call and numeric exits
  before the step consumes them. Reuse direct-call site observations
  when that layer lands. Do not instrument every interpreted bytecode.

## Graph and passes

OptGraph owns indexed vectors of blocks, definitions, states and site
alternatives. A value ID is stable across scheduling. NIL means absent,
not undefined. Block zero imports the actual window; normal entry is
after the copied leading arguments. OSR requires a decoded instruction
boundary, not a wide operand or SWITCH data. The builder follows reachable
successors in reverse postorder. Exceptional or non-local control not
modeled in the graph goes to the VM. opt_live computes register liveness
backwards including call windows, catch inputs and all five completion
registers of RESUME. An unknown read keeps everything. Only live names
need merging. Phi(r) at b reads predecessor.out[r]; parallel copies read
all sources first. MOV just renames.

Tagged means VM Value, I32 signed, F64 unboxed, Bool already boxed, Ref
a checked reference and Effect no data result. The evaluator stores even
unboxed values in Value containers; opt_home rematerializes constants and
boxes F64 (including NaN and signed zero) for snapshots. A bare machine
heap index is never itself a traced JS value.

Default budget 700 reachable instruction visits including expansion;
refuse roots over 200 registers or 8,192 words. Small same-realm callees
can add subgraphs, not a recursive compiler invocation at run time.
Reject recursive expansion, resumable calls, incompatible receivers,
excessive depth (three), more than 64 registers or over 160 decoded
instructions at the first level, 80 below. A failed expansion rolls
back graph additions. The builder can express more operations than the
initial machine tier will admit. Unsupported code must remain baseline.

1. Simplify forwarding phis and constants, straighten constant branches,
   recompute dominance and split natural loop entries. Pin entry states
   until all speculation has finished moving.
2. Seed loop-carried number checks, propagate representations and walk
   dominators for redundant checks/loads. Join summaries include stores
   on alternate paths and latches. Distinguish scope, slot and element
   stores; potentially aliasing writes kill loads. Generic/Call publish
   and reload, Step may mutate the heap, and a baseline Op is not
   necessarily pure. Do not hoist through an invalidating effect.
3. Drop dead work, prove modulo uses and signed intervals, refine true
   and false comparison edges and remove proven checks. A zero divisor
   or negative-zero remainder cannot be speculated past its guard.
   Hoist only to a valid preheader, preserving the original feedback PC
   and replacing the exit state with that of loop entry.
4. Fuse compatible checks, narrow representations and snapshot uses,
   remove unobserved allocations and their stores, and defer an eligible
   handler only when it can be exposed solely by reconstruction.
   opt_verify/opt_fault check the schedule, dominance, representation
   contracts, phi sources and exit uses before and after the passes.
   This checks internal consistency, not heap validity or proof soundness.

## Guard obligations

|IR check|What makes it fail|
|---|---|
|Int, Number, Trunc|Tag not signed int32 or numeric respectively; a truncation outside the supported signed conversion range, NaN or infinity. No implicit JS coercion.|
|Checked, CheckedPair|Tag mismatch, signed overflow, negative-zero product or remainder, zero divisor, or unsigned shift not representable as signed. Retry before the operation. F64 division uses JS number semantics.|
|Object, Text, Plain|Wrong tag or required iterator state/next method. Plain rejects doubles, BigInts and non-atom strings when a simple comparison is insufficient.|
|AtomEqual, Same|Distinct strings not proven distinct by interning, BigInts needing value comparison, or a loose comparison needing conversion. Nullish tests distinguish strict null, loose null and document.all.|
|Exact, Callee|Wrong expected value or actual script class/function. Native targets need the correct realm and declared form. Never dereference a past observation as a root.|
|Shape, Fixed, Poly|Changed layout or no eligible alternative. Reload current contents; never compile an accessor as data. Fixed prototype checks may also require no indexed storage. Own writes require a writable data slot.|
|Epoch|Prototype change or invalidated watched holder. Both the receiver shape and current epoch must justify the load. A guard cannot legitimize an address from a previous heap.|
|Dense, Bounds, Present|Not an ordinary array, length not a nonnegative signed value covered by storage, forbidden write, negative or past-end index, hole or uninitialized binding. Check before overwriting too. Append needs separate growth and prototype proofs.|
|Never|An untrained operation must transfer to the lower tier, not invent a value.|

The native selector will additionally have to prove actual address bounds,
frame/stack capacity, fuel, realm, depth, native stack room and absence
of coverage or invalidated code. The evaluator is not such a proof.

## Exactly one continuation

The reference runner is a diagnostic on trusted compiler output with
RunGenerated.Off. It takes a fresh zero-argument root or borrows an
already active frame at the graph's entry. It can stop before a slow
operation and return the restored frame to its owner. For a root, a
generic operation materializes state and uses the existing tier_step
contract; the test provides an empty control header for note_calls, not
machine addresses or a copy of the decoded PC table. Read operands
from the live code, signaled wide forms and RARE opcodes included.
STEP_OTHER means **nothing committed**, so the VM executes that PC.
STEP_FRAME means the new frame or tail replacement is already committed.
Run the callee or hand the whole chain to the VM; never call it again.
After a local step reload according to the graph. A throw uses the
active handler stack, never a speculative normal successor. A result
which hands back to the VM is a correct answer but not evidence of
native coverage.

Stage 2 must reuse the generation-checked launcher and packet:
absolute resume PC in bits 32–63, reason in 24–31, remaining fuel in
0–23. Preserve all-ones refusal and reasons 0–4. A distinct optimized
handoff must be consumed **before** indexing baseline reason counters
or calling tier_step. A miss may be in an inlined callee for which no
baseline descriptor exists. Use a compact side record for optimization
identity, original guard PC, kind, operand classes and the state ID;
consume it after releasing the synchronous machine borrow and before
any callback, poll or GC. No return to an arena address across that
boundary. Re-enter only through the normal live lookup and gate.

* A snapshot names the Func, bytecode PC, parent state, frame offset,
  live register definitions, argument base/count, result destination,
  old tail window and held values, constructor status and any deferred
  handler. The existing root frame supplies its realm, caller realm,
  original arguments, handler floor, flags, first site and new.target.
  Preserve that frame. Materialize live VM values, including environment,
  receiver, callee and new.target, at base-relative offsets. NIL means
  proven dead, **not** JS undefined. Dead slots must still be safe to
  scan. Convert raw references back to tags, box doubles and preserve
  signed zero. Read all parallel sources before overwriting homes.
* Materialize missing children outside-in. The parent is suspended at
  the instruction **after** the accepted call, with its prepared
  window. A child resumes **before** its failing operation, with its
  own base, PC, environment, destination, arity, arguments, window,
  handler depth, site base, realm, flags and new.target. Don't replay
  stores, constructors or call ticks. An uncommitted call instead
  resumes at the call instruction. A moved guard uses the preheader
  map, not a future PC. Preserve the completion values of finally.
* Publish actual live frame depth, top, bump pointer/debt and fuel.
  Preserve the driver's deferred handlers in outer-to-inner order,
  including pending pops. Commit each optimized handler once with its
  owning frame, PC, environment, destination and cleanup bit. A poll
  must identify which edge is already charged. Start native coverage
  with **pre-operation** poll exits, so the lower tier owns that tick;
  never charge a committed operation again. Restore RSP and saved
  registers on every exit. The reference evaluator's Poll instead
  materializes and asks the runtime to service the tick.

## Ownership and retirement plan

The local evaluator's temporary Value vectors are not GC roots. Use it
only as a test driver, with the source function and expected result
rooted; it is **not** a production safepoint protocol. In production
there must be no safepoint while an unboxed pointer or an unrooted
temporary is live. Make arguments, virtual objects and all required
state visible to the normal stack/frame scan first. Embed only stable
identifiers and immediates; any actual heap identity needed later must
be traced with the owning code (as ROW_BUILT is) or recovered from live
roots and guarded. Never keep a heap, Latin-1 or wide base across a poll
or return tick. A full collection can replace any of those stores even
when no allocation was attempted. Dynamic stack slices also move.

Use an overlay on the owning runtime's tier storage, with no new
collection types in page state. Keep the original baseline mapping
authoritative. Promotion, lookup and retirement run only on the idle
arena owner. Reserve, link and publish via PageProcess; no writable
executable alias. Generation reset invalidates executable addresses in
every heap. **Generation alone is insufficient:** before evaluated-code
release reuses a Func, PC or site, forget_tier must also invalidate
optimized entries, embedded assumptions and feedback that name them.
Apply this to active callers, not just the released unit. Checkpoints
start cold. A re-entrant continuation rechecks generation, heap-local
validity, realm, coverage, PC and retirement after a call or collection.

On this base the baseline starts at heat 64 and compares estimated work
and linked calls saved against side-exit cost (defaults: 280, triple
for interpreter continuation, window 256, four trials, cooldown 65536;
exit=0 disables retirement). Do not bill an optimizer guard to an
unrelated baseline trial. On speculative failure unlink the failing
promotion, update its site's feedback and allow bounded retries after
more observed work. Track build, exit and reconstruction costs against
work saved relative to **baseline**, cool down unprofitable regions and
leave the baseline usable. A baseline retirement, replacement or reset
must invalidate dependent links. Do not retain native addresses in
unwind records or restore a saved pointer from a retired generation.

## Coverage order and correctness gates

1. This change: verify graphs and reference execution. No page entry.
2. Hot number loops (int32 to double, overflow and signed zero), single
   layout writable own data slots, bounded existing dense elements,
   guarded small direct calls and captured variables. Refuse non-local
   control, unsatisfied proofs or unsupported forms rather than emitting
   a route slower than baseline. Mid-loop guard failures, randomized
   forced exits, poisoned stacks, forced collection and differential
   testing are prerequisites for promotion.
3. Add polymorphic reads and methods, then virtual objects with complete
   reconstruction. Extend to the protected self-hosted texts and strings
   only with their native fallback and callback behavior intact. Text
   functions have first_site NIL; don't index ordinary property sites or
   expose an internal frame. A native may become a script closure in the
   same cell: identity alone isn't a class or calling-convention guard.

## Reproducing the reference checks

Run one command at a time with the repository toolchain:

    blood test pkg/engine/js -k SSA
    blood build optprobe.main -o /tmp/optprobe
    python3 tests/opt/run.py /tmp/optprobe

The probe uses the pinned tier-gap fixtures (see bench/js/tiergap/README.md).
It compares SameValue after two warm-ups and three rounds of construction,
verification, optimization, verification and execution with feedback. It
runs each non-browser factory and each standalone regression in a new
process. Output per round is checks / generic steps / inline entries /
explicit resume PC (4294967295 means none). These counts are **not**
retired instructions. A wrapper can do almost all work in the VM.


## Stage 2 targets on the combined stack

Release evaluator measurements supplied by the coordinator. All columns
are **time inside the page / Chrome 151 with all tiers** (1.00). Main
is unset, not the interpreter-only mode. Built-ins is 5427afd4 with
baseline enabled; Stack includes the remaining compiler layers. The
last two timing columns are Chrome with Sparkplug but no Maglev or
TurboFan, and Chrome without JIT. These numbers come from a different
machine than the local instruction table below. They are the planning
reference. Do not combine their absolute times with local ones.

The goal is Stack ≤1 on each kernel, without regressing any already
faster case. Expectations are hypotheses about **general capabilities**,
not acceptance results or kernel-specific selection rules. “Hold” means
budget no improvement over Stack and require fallback without slowdown.
Partial coverage does not justify promotion unless the entire region pays.

|Kernel|Main|Built-ins|Stack|Sparkplug|Jitless|Stage 2 expectation|
|---|---:|---:|---:|---:|---:|---|
|alloc|70.99|22.42|20.12|121.19|217.09|Hold. The IR can remove unobserved values, but native scalar replacement with precise materialization is later. Slot optimization alone cannot remove all three allocations.|
|deltablue|37.52|17.37|16.72|25.79|59.82|Partial at best. Inline leaf helpers; most gains need multiple method targets and allocation/graph handling.|
|richards|26.22|11.61|10.80|32.72|42.87|Partial. Seek monomorphic scheduler/packet fields and short calls. Polymorphic task dispatch remains.|
|call_fn|26.38|9.01|8.42|18.87|40.25|Direct target. Aim for 1–2× with both nested callees and branches inlined; 80,000 inline entries per reference run.|
|spread|10.01|7.89|7.10|7.42|11.22|Hold. Destructuring, property copying, key enumeration and rest arrays require the later allocation/call work.|
|num_loop|25.59|5.55|4.53|32.86|55.35|Direct target. Aim for 1–2× after the accumulator widens; keep the loop counter and XOR integer.|
|call_method|13.55|5.84|4.18|14.23|24.54|Hold. The hot receiver alternates classes and overrides; a one-target guard alone would repeatedly fail.|
|prop_mono|18.21|3.93|3.83|17.33|32.80|Direct target. Aim for 1–2×; hoist the array checks, prove index range, guard each row layout, forward the z store.|
|react_update|11.49|4.74|3.73|7.94|12.06|Partial at most. Optimize leaf calculations; framework dispatch and DOM calls still cross the boundary.|
|array_iter|9.81|3.18|3.43|20.42|35.91|Partial. Aim below 3× only if guarded array iteration and tag equality also stay in the loop. A dense indexed read alone does not implement for-of.|
|search_loop|4.08|3.18|2.65|4.52|3.35|Hold. Dense rows help only around the dominant string calls.|
|search_includes|4.48|3.32|2.64|2.50|4.84|Hold. Callback inlining is insufficient without text and built-in coverage.|
|vdom|5.90|2.66|2.62|5.43|8.19|Partial at most. Cheap leaf reads, but tree allocation and variable arity remain.|
|map_set|5.75|2.70|2.43|5.93|5.10|Hold. Needs collection and method support.|
|closure|6.43|2.55|2.35|5.46|5.81|Partial. Captured-slot loads and stores are in scope. Aim below 2× if short leaf calls link. Do not rely on eliminating closure allocations yet.|
|prop_poly|14.21|1.82|1.88|8.52|20.50|Hold. Four layouts at one site; defer multi-way dispatch.|
|json|1.63|1.52|1.76|3.07|2.25|Hold. Parser and serializer work is outside this tier.|
|react_mount|2.87|1.61|1.32|1.85|3.45|Hold. Allocation and DOM work dominate.|
|array_hof|2.97|1.22|1.02|2.98|2.86|Hold. Callback loops need protected built-in texts; little headroom.|
|strings|0.98|0.97|0.86|1.02|2.17|Preserve lead. Keep native string operations.|
|num_dense|1.92|0.88|0.85|2.03|2.21|Preserve lead. No general fusion of the higher-order pipeline yet.|
|search_regex|1.81|0.76|0.79|1.55|2.36|Preserve lead. Regex and string natives remain below the optimizer.|
|try_catch|0.60|0.39|0.37|1.28|1.45|Preserve lead. Leave exception-heavy paths in the VM.|
|Geomean|6.92|3.07|2.80|6.94|10.16|Evaluator summary, not a forecast.|

For scale, replacing all ten Stack ratios above 3 by 1.00 and leaving
the other thirteen alone gives **1.22×** using the displayed ratios
(product to the power 1/23). Reaching **1.60×** on those ten instead
would give about **1.50×** overall. Neither is a stage 2 promise. Only
three of those ten are direct first-wave targets; the others show why
allocation and more general calls matter. In particular, alloc is
121× on Sparkplug but 1× on full Chrome; optimizing property reads
without keeping short-lived objects out of memory leaves most of that
gap. The private suite is not an input to this design.

## Local measurements before machine promotion

This is a baseline, **not an SSA speed claim**. Linux x86-64, Blood
0.0.21, clang/LLD 18, cold ThinLTO install from this front-end tree on
5427afd4. Same executable, interpreter = `BLOOD_JS_JIT=0`, baseline =
`BLOOD_JS_JIT=baseline`. Both columns are millions of user instructions
per kernel call from instructions.mjs (20 additional calls, two repeats,
one job). The last columns use in-page steady-state times from a separate
tiergap.mjs run (40 warm-up calls, seven timed batches, median of three
rotated repeats; CPUs 4–11). Chrome 151.0.7922.108, normal optimizing
tiers. Ratios divide Blood time by Chrome time; lower is better. One
machine, noisy timings, no load or compilation time guarantee. Absolute
instruction counts and time ratios are not interchangeable.

|Kernel|Interp M|Baseline M|Chrome ms|Interp / Chrome|Baseline / Chrome|
|---|---:|---:|---:|---:|---:|
|prop_mono|33.373|5.777|0.0740|24.87×|6.23×|
|prop_poly|22.963|3.887|0.0591|18.63×|3.37×|
|call_fn|59.226|17.284|0.0530|44.37×|14.95×|
|call_method|36.393|12.832|0.0789|29.59×|10.22×|
|closure|19.288|5.418|0.0847|11.00×|5.06×|
|alloc|31.108|5.638|0.0139|122.14×|34.18×|
|array_iter|11.873|3.131|0.0303|17.29×|6.23×|
|array_hof|18.607|6.554|0.2143|5.13×|1.52×|
|spread|66.382|52.157|0.3680|10.05×|10.76×|
|try_catch|21.780|11.398|1.0963|1.41×|0.93×|
|vdom|33.174|12.213|0.1803|8.52×|4.31×|
|richards|40.557|12.143|0.0712|35.13×|15.38×|
|deltablue|70.469|28.717|0.0776|42.32×|31.73×|
|search_regex|159.956|53.617|2.9450|2.66×|1.87×|
|search_includes|296.705|181.804|2.5355|5.77×|6.15×|
|search_loop|183.622|119.529|2.8296|3.56×|3.63×|
|strings|40.464|33.368|1.1686|2.31×|2.27×|
|map_set|15.231|5.900|0.1069|8.82×|3.79×|
|json|12.688|12.688|0.4846|1.84×|1.57×|
|react_update|286.626|80.930|1.2318|17.29×|8.31×|
|react_mount|129.817|48.231|1.9031|4.61×|3.07×|
|num_loop|29.644|9.456|0.1050|12.29×|6.73×|
|num_dense|31.445|14.737|0.2955|4.24×|2.67×|

Group geomeans, steady-state time / normal Chrome, including the
diagnostic Chrome ladder (see bench/js/tiergap/engines.example.json):

|Group|Interp|Baseline|Chrome jitless|Sparkplug ceiling|Maglev ceiling|
|---|---:|---:|---:|---:|---:|
|page|13.06×|6.19×|12.76×|8.97×|1.66×|
|builtin|3.34×|2.38×|2.01×|1.81×|1.04×|
|react|8.93×|5.05×|7.46×|3.84×|1.38×|
|numeric|7.22×|4.24×|7.46×|7.51×|1.73×|

To reproduce, use the engines.example.json ladder, replacing the Blood
entry with two entries named interp and baseline pointing at the same
release executable with the environments above. Keep the four Chrome
entries; instructions.mjs skips Chrome executables.

    BLOOD_QUERY_V2_COLD=1 BLOOD_LTO=thin ./install.sh build --prefix DIR
    taskset -c 4-11 node bench/js/tiergap/instructions.mjs --engines engines.json --calls 20 --repeats 2 --jobs 1
    taskset -c 4-11 node bench/js/tiergap/tiergap.mjs --engines engines.json --ref chrome --rounds 40 --repeats 3

All 23 checksums matched across the ladder. For the stage 2 comparisons
use the **same revision's** baseline, not this historical table: the
underlying compiler, built-ins and call paths are still changing.
