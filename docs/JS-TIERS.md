# A baseline for register bytecode

The compiler produces an assembler plan from a bytecode function and its
inline caches. No browser path publishes or enters it. The tests inspect
the plan, its instruction boundaries and its heap references without
enabling execution. The contract below describes the target of the plan.

    blood test pkg/engine/js
    python3 bench/js/encodings.py
    python3 bench/js/abi/templates.py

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
Blood.getJitStats asks, for every document's heap.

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

### Lookup table

lookup.blood keeps facts about pairs of shape and key in a cell of raw words
in the heap: offsets, addresses on prototypes with their epoch, transitions,
own and inherited presence, and the steps of a for-in walk. Every property
instruction falls back to it, so a site that was empty when its function was
compiled, or has more shapes than an inline cache holds, no longer leaves
each time: the first exit adds the entry (`learn`, called by the single-step
dispatch) and all sites use it from then on.
