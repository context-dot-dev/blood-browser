# Calling generated JavaScript on Linux x86-64

This is the contract for the templates, not a browser switch. Only
`tests/jsjit/process.c` exercises the typed entry at this stage. The
compiler will declare `bb_code_run` in the program roots, not in the
assembler package: the signature includes JavaScript values and frames.

The first argument of `bb_code_run` is a generation. It is checked before
calling the installed launcher and is **not** passed on to it. Refusal
returns all ones (`UINT64_MAX`); reason 255 is reserved so that this is
never an ordinary exit.

The call stub receives the callee in RAX, receiver in RSI and resume PC
in R11D. R10D holds four bytes, high to low: parameter, argument count,
destination and window. The return stub receives the result in RSI.
The register and slice convention below describes the launcher and
the code it enters, not the C wrapper.

## SysV contract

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

The planned Runtime.tier is packed to fit the Blood access-analysis budget. Rows: the
control row; decoded instructions (three words each: word and a, b and
c, opcode and next PC); compile time of the running trial, when profiling.
The control row has the control words, then from word 44 four counters per
function (native bytecodes and side exits of this window, native calls in,
trials), then eight descriptor words per function (start/regs,
first_site/prefix, realm/mode, constructor shape, spill offset, prototype, new
object header, flags: 1 for having called a script function through the
driver, 2 for a constructor that is not derived), then a native address per bytecode position.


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

The templates require a 56-byte repr(C) frame. Offsets 0..36 by four: window, args, handler,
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
