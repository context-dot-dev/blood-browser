#include <stddef.h>
#include <stdint.h>

// Mirror the two repr(C) types in generated.blood on every target.
struct entry { uint64_t generation, offset, address; };
struct result { uint64_t value, ok; };

#if defined(__linux__) && defined(__x86_64__) && !defined(__ILP32__) && !defined(BB_NO_JIT)
#include <stdatomic.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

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
    memcpy(arena, in, sizeof arena);
    ready();
}

// Only jsjit.publish constructs an entry, after sealing its pages. A reset
// changes the live generation before any other entry can run, even if a
// base is reused.
struct result bb_code_invoke(const struct entry *code) {
    if (__builtin_expect(!live || live != code->generation, 0)) return (struct result){0};
    ++depth;
    uint64_t value = ((uint64_t (*)(void))(uintptr_t)code->address)();
    --depth;
    return (struct result){value, 1};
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
void bb_generated_allow(int32_t on) {}
int32_t bb_generated_allowed(void) { return 0; }
int32_t bb_process_take(uint64_t *out, size_t n) { return 0; }
void bb_process_put(const uint64_t *in, size_t n) {}
struct result bb_code_invoke(const struct entry *code) { return (struct result){0}; }
uint64_t bb_code_map(uint64_t size) { return UINT64_MAX; }
int32_t bb_code_writable(uint64_t at, uint64_t size) { return 0; }
void bb_code_copy(uint64_t at, const uint8_t *bytes, size_t size) {}
int32_t bb_code_executable(uint64_t at, uint64_t size) { return 0; }
int32_t bb_code_release(uint64_t at, uint64_t size) { return 0; }
#endif
