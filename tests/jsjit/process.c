#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
// Exercise the ownership rule at the OS thread boundary. Use a C leaf as
// the entry so that the test also works on hosts that forbid executable maps.
#include <assert.h>
#include <stdio.h>
#include "../../pkg/jsjit/process.c"

#if defined(__linux__) && defined(__x86_64__) && !defined(__ILP32__) && !defined(BB_NO_JIT)
#include <pthread.h>

int32_t bb_kernel_permitted(void) { return 1; }

static void *small_stack(void *unused) {
    assert(!bb_process_stack_room());
    return NULL;
}

static uint64_t leaf(void) {
    uint64_t w[WORDS];
    // Even the owner may not publish, reset or change policy under a call.
    assert(!bb_process_take(w, WORDS));
    bb_generated_allow(0);
    assert(bb_generated_allowed());
    return 42;
}

static const struct entry code = {1, 0, (uintptr_t)leaf};

// The compiler ABI takes its target from a trusted launcher, not the
// caller. Exercise both register and stack arguments of the forwarding ABI.
static uint64_t stub(uint64_t *regs, size_t nr, uint64_t *heap, size_t nh,
                     uint64_t fuel, uint64_t *control, size_t nc, void *frames,
                     size_t nf, const uint8_t *latin, size_t nl, const uint16_t *wide, size_t nw) {
    assert(nr == 1 && nh == 2 && nc == 3 && nf == 4 && nl == 5 && nw == 6);
    assert(!bb_code_install(&code));
    return leaf() + fuel;
}
static const struct entry start = {1, 0, (uintptr_t)stub};
static uint64_t run(uint64_t generation) {
    return bb_code_run(generation, NULL, 1, NULL, 2, 9, NULL, 3, NULL, 4, NULL, 5, NULL, 6);
}

static void *other(void *unused) {
    uint64_t w[WORDS] = {0};
    bb_generated_allow(1);
    assert(!bb_generated_allowed());
    assert(!bb_code_install(&start) && run(1) == UINT64_MAX);
    for (int i = 0; i < 10000; ++i) {
        assert(!bb_process_take(w, WORDS));
        assert(!bb_code_invoke(&code).ok);
    }
    bb_process_put(w, WORDS);
    bb_generated_allow(0);
    return NULL;
}

// A retired body may share both its first and its last page.
// Verify refusal at the entry gate, at a different address, and
// after a generation change, without ever making this data executable.
static void retirement(void) {
    uint64_t w[WORDS];
    uint8_t *base = mmap(NULL, CHUNK_SIZE, PROT_READ|PROT_WRITE,
                         MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
    assert(base != MAP_FAILED);
    memset(base, 42, 3 * PAGE_SIZE_);
    assert(bb_process_take(w, WORDS));
    w[1] = 2 * PAGE_SIZE_ + 16;
    w[2] = 1;
    w[3] = (uintptr_t)base;
    bb_process_put(w, WORDS);
    struct entry e = {w[0], 16, (uintptr_t)base + 16};
    bb_body_record(&e, 2 * PAGE_SIZE_);
    assert(!bb_body_discard(e.generation + 1, e.address));
    assert(!bb_body_discard(e.generation, e.address + 16));
    assert(bb_process_take(w, WORDS));
    assert(!bb_body_discard(e.generation, e.address));
    bb_process_put(w, WORDS);
    assert(bb_body_discard(e.generation, e.address));
    assert(!bb_body_discard(e.generation, e.address));
    assert(base[PAGE_SIZE_-1] == 42 && base[PAGE_SIZE_] == 0 &&
           base[2*PAGE_SIZE_-1] == 0 && base[2*PAGE_SIZE_] == 42);
    assert(bb_process_take(w, WORDS));
    w[1] = w[2] = w[3] = 0;
    bb_process_put(w, WORDS);
    munmap(base, CHUNK_SIZE);
}

int main(void) {
    pthread_t workers[7];
    uint64_t w[WORDS];
    assert(!bb_code_invoke(&code).ok);
    assert(bb_process_stack_room());
    pthread_attr_t small;
    pthread_t thread;
    assert(!pthread_attr_init(&small));
    assert(!pthread_attr_setstacksize(&small, STACK_RESERVE / 2));
    assert(!pthread_create(&thread, &small, small_stack, NULL));
    assert(!pthread_attr_destroy(&small));
    assert(!pthread_join(thread, NULL));
    assert(!bb_code_install(&start) && run(1) == UINT64_MAX);
    bb_generated_allow(1);
    assert(run(1) == UINT64_MAX);
    assert(bb_code_install(&start));
    assert(run(1) == 51 && run(2) == UINT64_MAX);
    for (int i = 0; i < 7; ++i) assert(!pthread_create(&workers[i], NULL, other, NULL));
    for (int i = 0; i < 10000; ++i) {
        struct result r = bb_code_invoke(&code);
        assert(r.ok && r.value == 42);
        assert(bb_process_take(w, WORDS));
        assert(!bb_code_invoke(&code).ok);
        bb_process_put(w, WORDS);
    }
    for (int i = 0; i < 7; ++i) assert(!pthread_join(workers[i], NULL));
    assert(bb_process_take(w, WORDS));
    ++w[0];
    bb_process_put(w, WORDS);
    assert(!bb_code_invoke(&code).ok);
    assert(!bb_code_install(&start));
    assert(run(1) == UINT64_MAX && run(2) == UINT64_MAX);
    retirement();
    puts("code arena: one owner, seven threads refused");
}
#else
// No owner or pthreads on the stub path, even if the root requests JIT.
int main(void) {
    uint64_t w[35] = {1};
    const struct entry code = {1, 0, 0};
    uint8_t src = 1, dst = 0;
    bb_generated_allow(1);
    bb_process_put(w, 35);
    assert(!bb_generated_allowed() && !bb_process_take(w, 35));
    assert(!bb_code_invoke(&code).ok);
    assert(!bb_process_generation() && !bb_code_install(&code));
    assert(!bb_process_stack_room());
    assert(bb_code_run(1, NULL, 0, NULL, 0, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0) == UINT64_MAX);
    assert(bb_code_map(4096) == UINT64_MAX);
    assert(!bb_code_writable(0, 4096) && !bb_code_executable(0, 4096));
    bb_code_copy((uintptr_t)&dst, &src, 1);
    assert(!dst && !bb_code_release(0, 4096));
    puts("code arena: unsupported host refuses all operations");
}
#endif
