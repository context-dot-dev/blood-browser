#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include <stddef.h>
#include <stdint.h>

// Mirror the two repr(C) types in generated.blood on every target.
struct entry { uint64_t generation, offset, address; };
struct result { uint64_t value, ok; };
// jsjit.Tuning, in the order of its fields.
struct tuning { uint64_t heat, exit_cost, saves, window, trials; _Bool poison; uint64_t cooldown; };

#if defined(__linux__) && defined(__x86_64__) && !defined(__ILP32__) && !defined(BB_NO_JIT)
#include <pthread.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

// A reentrant native can be waiting below both the interpreter and the
// compiler driver. Their frame sizes depend on inlining and on the exit.
// Keep room for the error path and the deepest non-JS work at the bottom
// (parsing, layout and serialization use up to 1.2 MiB in the depth test).
// Cache bounds, not a pointer into a caller's frame. Linux x86-64 grows
// downwards; pthread_getattr_np also accounts for the main thread's rlimit.
enum { STACK_RESERVE = 2 * 1024 * 1024 };
static _Thread_local uintptr_t stack_floor, stack_top;

static int stack_bounds(void) {
    pthread_attr_t attr;
    void *base;
    size_t size;
    if (pthread_getattr_np(pthread_self(), &attr)) return 0;
    int error = pthread_attr_getstack(&attr, &base, &size);
    pthread_attr_destroy(&attr);
    if (error || size <= STACK_RESERVE || (uintptr_t)base > UINTPTR_MAX - size) return 0;
    stack_floor = (uintptr_t)base + STACK_RESERVE;
    stack_top = (uintptr_t)base + size;
    return 1;
}

int32_t bb_process_stack_room(void) {
    if (!stack_top && !stack_bounds()) return 0;
    uintptr_t here = (uintptr_t)&here;
    return here >= stack_floor && here < stack_top;
}

// The root claims one OS thread once, before starting any workers. Never
// transfer ownership (not even on thread exit or a reused thread ID).
extern int32_t bb_kernel_permitted(void);
enum { WORDS = 35 }; /* generation, used, count, 32 chunk bases */
static uint64_t arena[WORDS] = {1};
static atomic_flag claimed = ATOMIC_FLAG_INIT;
static _Thread_local enum { NEW, OFF, READY, EDITING } state;

// Other threads always see live == 0. Only the owner touches the arena
// and depth. The depth counts calls in progress, not successful entries.
static _Thread_local uint64_t live;
static uint64_t depth;

// A linked body with a private page cannot share its start page
// with another such start. Keep one receipt per possible start page,
// not per function. Only written for chunks that get large bodies.
enum { CHUNK_SIZE = 1 << 20, PAGE_SIZE_ = 4096 };
static uint32_t interiors[32][CHUNK_SIZE / PAGE_SIZE_];

// A quarantined or exhausted arena can still be taken for a cleanup retry,
// but it has no live entries.
static void ready(void) {
    state = READY;
    live = arena[1] == UINT64_MAX ? 0 : arena[0];
}

void bb_generated_allow(int32_t on) {
    if (state == NEW) {
        if (atomic_flag_test_and_set_explicit(&claimed, memory_order_relaxed)) return;
    }
    if (state == EDITING || depth) return;
    live = 0;
    state = OFF;
    if (on && bb_kernel_permitted()) ready();
}

int32_t bb_generated_allowed(void) { return live != 0; }

int32_t bb_process_take(uint64_t *out, size_t n) {
    if (state != READY || depth || n != WORDS) return 0;
    live = 0;
    state = EDITING;
    memcpy(out, arena, sizeof arena);
    return 1;
}

void bb_process_put(const uint64_t *in, size_t n) {
    if (state != EDITING || n != WORDS) return;
    if (in[0] != arena[0])
        memset(interiors, 0, arena[2] * sizeof interiors[0]);
    memcpy(arena, in, sizeof arena);
    ready();
}

// Read-only after startup. Only the owner can initialize the compiler.
enum { SETTINGS = 9 };
static uint64_t settings[SETTINGS];
void bb_process_begin(const uint64_t *words, size_t n) {
    if (live && !depth && !settings[0] && n == SETTINGS)
        memcpy(settings, words, sizeof settings);
}
uint64_t bb_process_generation(void) { return live; }
uint64_t bb_process_setting(uint32_t i) { return i < SETTINGS ? settings[i] : 0; }
struct tuning bb_process_tuning(void) {
    return (struct tuning){settings[2], settings[3], settings[4], settings[5], settings[6], settings[7] != 0, settings[8]};
}

// Only jsjit.publish constructs an entry, after sealing its pages. A reset
// changes the live generation before any other entry can run, even if a
// base is reused.
static inline int enter(const struct entry *code) {
    if (__builtin_expect(!live || live != code->generation, 0)) return 0;
    ++depth;
    return 1;
}

// PageProcess.enter and the compiler's typed entry share the same gate.
struct result bb_code_invoke(const struct entry *code) {
    if (!enter(code)) return (struct result){0};
    uint64_t value = ((uint64_t (*)(void))(uintptr_t)code->address)();
    --depth;
    return (struct result){value, 1};
}

// Each heap compiles the same launcher for the process's fixed settings.
// Only a sealed entry is installed. A caller supplies the generation, not
// a native address. The target within that generation is in control.
static struct entry launcher;
int32_t bb_code_install(const struct entry *code) {
    if (!live || depth || live != code->generation) return 0;
    launcher = *code;
    return 1;
}

// Mirror the slice ABI of Enter.run. The generated launcher has no first
// (generation) parameter. All ones cannot be an exit: reason 255 is reserved.
typedef uint64_t (*launch_fn)(uint64_t *, size_t, uint64_t *, size_t, uint64_t,
                              uint64_t *, size_t, void *, size_t, const uint8_t *, size_t,
                              const uint16_t *, size_t);
uint64_t bb_code_run(uint64_t generation, uint64_t *regs, size_t nr,
                     uint64_t *heap, size_t nh, uint64_t fuel, uint64_t *control, size_t nc,
                     void *frames, size_t nf, const uint8_t *latin, size_t nl,
                     const uint16_t *wide, size_t nw) {
    if (generation != live || !enter(&launcher)) return UINT64_MAX;
    uint64_t value = ((launch_fn)(uintptr_t)launcher.address)(
        regs, nr, heap, nh, fuel, control, nc, frames, nf, latin, nl, wide, nw);
    --depth;
    return value;
}

// Only PageProcess.link registers a just-sealed function. Never
// register the launcher, shared routines or a stand-alone entry.
void bb_body_record(const struct entry *e, uint64_t size) {
    if (!live || depth || e->generation != live || !arena[2]) return;
    uint64_t i = e->offset / CHUNK_SIZE, off = e->offset % CHUNK_SIZE;
    if (i != arena[2] - 1 || e->address != arena[3+i] + off ||
        size > CHUNK_SIZE-off || ((off+size+15)&~UINT64_C(15)) != arena[1]) return;
    uint64_t first = (off + PAGE_SIZE_-1) / PAGE_SIZE_;
    uint64_t end = (off + size) / PAGE_SIZE_;
    if (first < end)
        interiors[i][off / PAGE_SIZE_] = (uint32_t)((end-first) << 12) | (off % PAGE_SIZE_);
}

// No raw size from the engine. Only the exact entry in this live
// generation, on its idle owner, can surrender its private pages.
// Keep the address space reserved and W^X unchanged. Mixed pages
// remain live until reset. Failure only delays reclamation.
int32_t bb_body_discard(uint64_t generation, uint64_t entry) {
    if (!live || depth || live != generation) return 0;
    for (size_t i = 0; i < arena[2]; ++i) {
        uint64_t off = entry - arena[3+i];
        if (off >= CHUNK_SIZE) continue;
        uint32_t *receipt = &interiors[i][off / PAGE_SIZE_];
        if (!*receipt || (*receipt & 4095) != off % PAGE_SIZE_) return 0;
        uint64_t page = (entry + PAGE_SIZE_-1) & ~UINT64_C(4095);
        size_t bytes = *receipt & ~4095U;
        *receipt = 0;
        return madvise((void *)(uintptr_t)page, bytes, MADV_DONTNEED) == 0;
    }
    return 0;
}

uint64_t bb_code_map(uint64_t size) {
    if (state != EDITING || sysconf(_SC_PAGESIZE) != 4096) return UINT64_MAX;
    return (uintptr_t)mmap(NULL, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
}

int32_t bb_code_writable(uint64_t at, uint64_t size) {
    // Don't request READ here: READ_IMPLIES_EXEC can add execute permission.
    return state == EDITING && mprotect((void *)(uintptr_t)at, size, PROT_WRITE) == 0;
}

void bb_code_copy(uint64_t at, const uint8_t *bytes, size_t size) {
    if (state == EDITING) memcpy((void *)(uintptr_t)at, bytes, size);
}

int32_t bb_code_executable(uint64_t at, uint64_t size) {
    return state == EDITING && mprotect((void *)(uintptr_t)at, size, PROT_READ | PROT_EXEC) == 0;
}

int32_t bb_code_release(uint64_t at, uint64_t size) {
    if (state != EDITING) return 0;
    void *p = (void *)(uintptr_t)at;
    if (munmap(p, size) == 0) return 1;
    // The generation is dead. Revoke access if possible; in either case
    // retain the mapping for retry and prohibit entry and publication.
    (void)mprotect(p, size, PROT_NONE);
    return 0;
}
#else
void bb_process_begin(const uint64_t *words, size_t n) {}
uint64_t bb_process_generation(void) { return 0; }
int32_t bb_process_stack_room(void) { return 0; }
uint64_t bb_process_setting(uint32_t i) { return 0; }
struct tuning bb_process_tuning(void) { return (struct tuning){0}; }
int32_t bb_code_install(const struct entry *code) { return 0; }
uint64_t bb_code_run(uint64_t generation, uint64_t *regs, size_t nr,
                     uint64_t *heap, size_t nh, uint64_t fuel, uint64_t *control, size_t nc,
                     void *frames, size_t nf, const uint8_t *latin, size_t nl,
                     const uint16_t *wide, size_t nw) {
    return UINT64_MAX;
}
void bb_generated_allow(int32_t on) {}
int32_t bb_generated_allowed(void) { return 0; }
int32_t bb_process_take(uint64_t *out, size_t n) { return 0; }
void bb_process_put(const uint64_t *in, size_t n) {}
struct result bb_code_invoke(const struct entry *code) { return (struct result){0}; }
void bb_body_record(const struct entry *e, uint64_t size) {}
int32_t bb_body_discard(uint64_t generation, uint64_t entry) { return 0; }
uint64_t bb_code_map(uint64_t size) { return UINT64_MAX; }
int32_t bb_code_writable(uint64_t at, uint64_t size) { return 0; }
void bb_code_copy(uint64_t at, const uint8_t *bytes, size_t size) {}
int32_t bb_code_executable(uint64_t at, uint64_t size) { return 0; }
int32_t bb_code_release(uint64_t at, uint64_t size) { return 0; }
#endif
