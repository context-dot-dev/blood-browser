# The permission to run generated code

Every function in Blood Browser that can reach JavaScript carries the row
`needs { jsjit.RunGenerated }`. It is the permission to run machine code this process generated. The
browser does not yet publish or enter code through this permission. Only package tests exercise
the [assembler's code memory](JS-JIT.md#code-memory-for-the-assembler); the existing arithmetic
worker is separate.

## What you have to do

**A new function that can reach `js.dispatch` needs the row.** Calling, getting or setting a property,
converting a value to a string or number, throwing an engine error, dispatching an event: all of them
can run a script. The row goes after the result and before `fails`:

```blood
priv fn first_child_name(mut rt: js.Runtime, v: js.Value) -> str needs { jsjit.RunGenerated } fails { js.Throw } {
```

**A new test, or a new `main` or `bench_` function, provides the interpreter-only layer** around its body:

```blood
test "a name is read once" {
    provide { jsjit.RunGenerated.Off } {
    let rt = js.Runtime.new()?
    // ...
    }
}
```

**Or let the tool do it.** From the repository root:

    python3 tools/thread-generated.py

It adds the rows, the providers and the package dependencies the tree lacks, runs `blood check`, repeats
until that passes, and refreshes `tools/idl/effects.txt`. It prints what it added. What it cannot fix it
names, with the reason, and exits 1. On a tree that is right it changes nothing. `--check` lists what
is missing and changes nothing; it runs `blood check` too, because only the compiler can tell which calls of a
function with a `provide` block of its own are outside that block. `tools/thread_generated_test.py` tests the tool.

### What a missing row looks like

    [check] rejected service_wiring: this call needs `jsjit.RunGenerated`, which the enclosing definition
    does not hold — write `needs { jsjit.RunGenerated }` on it, or provide it at the root (js.resident) at
    pkg/engine/js/call.blood:271:16 (expr 2)

Blood names the first level only. Adding the row by hand moves the error to the callers, until every
path is covered; the tool takes them all at once.

A row on a function that is stored as a plain `fn` value is refused differently:

    [check] rejected second_class_closure: cannot pass named `fn` `sync_network` directly as a closure
    argument because `sync_network` declares `needs { ... }`

### A new native module

Natives are not stored as functions, because a stored `fn` cannot carry a row. Register a tag and add an
arm for it in `pkg/engine/js/native_modules.blood`:

```blood
let m = rt.add_mod(NativeMod.Weak)                         // where the module is installed
.Weak => weak_dispatch(mut rt, id, base, argc)             // in invoke_native
```

Writing `NativeMod { f: weak_dispatch }` out of habit is fine if the arm exists: the tool converts it.
`NativeMod.Custom(f)` keeps a plain function for tests and probes whose callback runs no script. Modules
generated from IDL need nothing: `tools/idl/gen.py` writes their match (`web.invoke_binding`).

### A hook the host stores

A hook the application gives the engine as a plain `fn` cannot carry the row either. If a script can run
inside it, make it an operation of the service, as `RunGenerated.sync_network` is, and keep only a flag in
the page (`page.sync_hook`). Do not provide `jsjit.RunGenerated.Off` inside the hook: everything it calls
would stay in the interpreter for good. No code of the application provides `Off`; keep it so.

### Do not call `std.perf.rss_bytes` in the engine

Use `jsjit.RunGenerated.resident_bytes()`. The reason is below.

## Bringing an open branch over the change

The rows are one commit made by the tool, the last of the three that introduced the permission. Taking it as
a merge conflicts wherever a branch changed a signature or a test's first line; making it again does not:

    git merge ROWS~1                      # everything up to the tool: only real conflicts
    python3 tools/thread-generated.py     # the rows, for your functions as well
    git commit -am "Add the permission's rows"
    git merge -s ours ROWS                # the same rows, so nothing of it is needed
    git merge origin/main

`ROWS` is the commit "Give every function that can reach JavaScript its permission row". `-s ours` is right for
that commit alone, because it holds nothing the tool did not write.

## Why every function needs the row

Generated code is entered by an address, and Blood lets only a root (`main`, a test) wire a service that can do
that. There is no way round it for a package other than `std`. Each of these was tried with Blood 0.0.21:

| Form | Answer |
|---|---|
| `jsjit` provides its own extern service inside a plain function, as `std.perf.rss_bytes` does | `service_wiring`: this call needs `jit.ABI`, which the enclosing definition does not hold |
| The same in an `@export` function | `service_wiring`: an `@export` function is a native library root: calling it from Blood would reach capabilities only a root may hold |
| The root stores a closure around the service in the runtime | `service_wiring`: `jit.ABI` cannot be used inside a `fn` callback because `fn` values capture no environment or ambient services |
| The root stores a named function that has the row | `second_class_closure`: cannot pass named `fn` `go` directly as a closure argument because `go` declares `needs { ... }` |

If Blood let a package with `ffi` do what `std` does, the engine could keep `caps: []` and the tests would need no
provider: the collector reaches `std.perf.rss_bytes` that way today. Only a layer provided inside the engine whose
operations reach the interpreter would be refused (`cannot provide ...: package does not declare capabilities
.Ffi, .Unsafe`), and main has none.

## How it works

| Where | What |
|---|---|
| `pkg/engine/js/generated.blood` | the service `jsjit.RunGenerated` and its layer `Off` |
| `pkg/app/generated.blood` | `Generated`, the layer of a page; it has no state, which would travel as a hidden argument through every call |
| `pkg/jsjit/generated.blood` | `PageProcess`, what a page's layer may ask of its process, over the raw ABI |
| `pkg/app/main.blood` | the browser root that provides them; it calls `GeneratedABI.allow` once, and `BLOOD_JS_JIT=0` makes that a no |
| `pkg/engine/js/native_modules.blood` | the match from module to dispatcher |

The service is declared in the engine, though its name is in `jsjit`, because its operations name
`js.Runtime`. The engine keeps `caps: []`: it cannot name the raw ABI or make an executable mapping.

**Natives run through an operation, `RunGenerated.native`.** The layer provides itself again around the
native, so a listener called by `dispatchEvent`, a `forEach` callback, a custom element reaction or a
tree-walker filter has the permission of the script that caused it, at every depth. Two simpler forms do not work in
Blood 0.0.21:

- *A stored function pointer* loses the permission: `fn` types have no `needs`, so each native would have
  to provide `Off`, and everything it calls back would be cut off.
- *A direct match in the interpreter* does not compile. One arm is enough to close a recursive group
  over the whole engine, and ownership-signature inference does not finish on it: it was stopped after
  2 hours 13 minutes, holding 32 GB. An operation is checked against its declared signature, which ends the group.

**Resident memory is an operation** for a related reason. `std.perf.rss_bytes` wires a private extern
service, and Blood charges `.Ffi` and `.Unsafe` to every layer whose operations can reach that call. The
collector makes it, so the engine could not provide `Off` around a native. Under `Off` the reading is a
fixed small number: the heap limit applies in tests, the resident limit does not.

What would remove these detours is a stored function type that carries effects, such as
`fn(mut Runtime, u32, u32, u32) -> bool needs { RunGenerated }`, checked where it is called.
