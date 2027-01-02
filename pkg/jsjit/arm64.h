// Included by kernel.c for little-endian AArch64. Keep the existing 4 KiB
// code budget independent of the system's mapping granularity.
#ifdef __APPLE__
#include <pthread.h>
#include <libkern/OSCacheControl.h>

// Hardened macOS permits just one MAP_JIT region. Allocate it lazily,
// serialize slot ownership, and drop it when the last ticket is released.
// Only the publishing thread switches to writable (non-executable) mode.
enum { CAPACITY = 64 };
static pthread_mutex_t jit_lock = PTHREAD_MUTEX_INITIALIZER;
static unsigned char *arena;
static uint64_t occupied;

int32_t bb_kernel_supported(void) {
    return sysconf(_SC_PAGESIZE) == 16384 && pthread_jit_write_protect_supported_np();
}

static void *publish(const void *code, size_t size) {
    pthread_mutex_lock(&jit_lock);
    if (!arena) {
        void *p = mmap(NULL, PAGE * CAPACITY, PROT_READ | PROT_WRITE | PROT_EXEC,
                       MAP_PRIVATE | MAP_ANON | MAP_JIT, -1, 0);
        if (p != MAP_FAILED) arena = p;
    }
    unsigned char *slot = NULL;
    if (arena && occupied != UINT64_MAX) {
        unsigned i = __builtin_ctzll(~occupied);
        occupied |= UINT64_C(1) << i;
        slot = arena + i * PAGE;
        if (size) {
            pthread_jit_write_protect_np(0);
            memcpy(slot, code, size);
            pthread_jit_write_protect_np(1);
            sys_icache_invalidate(slot, size);
        }
    }
    pthread_mutex_unlock(&jit_lock);
    return slot;
}

void bb_kernel_free(void *p) {
    if (!p) return;
    pthread_mutex_lock(&jit_lock);
    size_t i = ((unsigned char *)p - arena) / PAGE;
    occupied &= ~(UINT64_C(1) << i);
    if (!occupied) {
        munmap(arena, PAGE * CAPACITY);
        arena = NULL;
    } else {
        pthread_jit_write_protect_np(0);
        memset(p, 0, PAGE);
        pthread_jit_write_protect_np(1);
        sys_icache_invalidate(p, PAGE);
    }
    pthread_mutex_unlock(&jit_lock);
}
#else
int32_t bb_kernel_supported(void) {
    long page = sysconf(_SC_PAGESIZE);
    return page == 4096 || page == 16384;
}

static void *publish(const void *code, size_t size) {
    size_t page = sysconf(_SC_PAGESIZE);
    void *p = mmap(NULL, page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return NULL;
    if (p && size) {
        memcpy(p, code, size);
        __builtin___clear_cache((char *)p, (char *)p + size);
    }
    if (p && !mprotect(p, page, PROT_READ | PROT_EXEC)) return p;
    munmap(p, page);
    return NULL;
}

void bb_kernel_free(void *p) {
    if (p) munmap(p, sysconf(_SC_PAGESIZE));
}
#endif

int32_t bb_kernel_permitted(void) {
    if (!bb_kernel_supported()) return 0;
    void *p = publish(NULL, 0);
    if (!p) return 0;
    bb_kernel_free(p);
    return 1;
}

// AAPCS64 leaf. x0 packet, x1 lane, w2 countdown, w3 accumulator,
// w4 index, w5 element, w6/w7 inputs, w8 result, w9 scratch.
// Nested loops retain outer state in w10/w11, w12 counts inner lanes.
// w14..w17 are short-lived SSA values. No stack, x18 or saved registers.
typedef struct {
    uint32_t code[PAGE / 4];
    unsigned len, exits[EXITS_CAP], n_exits;
    int failed;
} Arm;

static void emit(Arm *a, uint32_t word) {
    if (a->len >= PAGE / 4) a->failed = 1;
    else a->code[a->len++] = word;
}

// b.cond and cbz have signed 19-bit word offsets. Both endpoints are
// in the same 1024-word buffer, including after a failed emission.
static void target(Arm *a, unsigned at, unsigned to) {
    if (!a->failed) a->code[at] |= ((to - at) & 0x7ffffu) << 5;
}

static void guard(Arm *a, unsigned cond) {
    if (a->n_exits == EXITS_CAP) { a->failed = 1; return; }
    a->exits[a->n_exits++] = a->len;
    emit(a, 0x54000000 | cond);
}

static void mov(Arm *a, unsigned dst, unsigned src) {
    emit(a, 0x2a0003e0 | (src << 16) | dst);
}

static void imm(Arm *a, unsigned dst, uint32_t value) {
    emit(a, 0x52800000 | ((value & 65535) << 5) | dst); // movz
    if (value >> 16) emit(a, 0x72a00000 | ((value >> 16) << 5) | dst); // movk
}

static void read_slot(Arm *a, unsigned dst, unsigned slot) {
    emit(a, 0xb9400000 | (slot << 11) | dst); // ldr wD, [x0, #slot*8]
}

static void write_slot(Arm *a, unsigned slot, unsigned src) {
    emit(a, 0xb9000000 | (slot << 11) | src);
}

// Checked JS arithmetic. The narrow path requires an explicit ToInt32
// consumer and an exactly representable intermediate (see kernel.c).
static int binary(Arm *a, unsigned op, uint8_t x, uint8_t y, int narrow) {
    switch (op) {
    case 0: case 1:
        emit(a, op ? 0x6b0700c8 : 0x2b0700c8); // subs/adds w8,w6,w7
        if (!narrow) guard(a, 6); // vs
        break;
    case 2: case 3:
        emit(a, 0x9b277cc8); // smull x8,w6,w7
        if (!narrow) {
            emit(a, 0xeb28c11f); // cmp x8,w8,sxtw
            guard(a, 1); // ne
            if (op == 2 && x <= 128 && y <= 128) {
                emit(a, 0x7100011f); // cmp w8,#0 (possible -0)
                guard(a, 0);
            }
        }
        break;
    case 4: case 5:
        emit(a, 0x710000df); // cmp w6,#0
        guard(a, 4); // mi
        emit(a, 0x1ac708c8); // udiv w8,w6,w7
        if (op == 4) emit(a, 0x1b079908); // msub w8,w8,w7,w6
        break;
    case 6: case 7:
        if (y < 128) return 0;
        emit(a, op == 6 ? 0x1ac720c8 : 0x1ac728c8); // lsl/asr w8,w6,w7
        break;
    case 9:  emit(a, 0x0a0700c8); break; // and
    case 10: emit(a, 0x2a0700c8); break; // orr
    case 11: emit(a, 0x4a0700c8); break; // eor
    default: {
        if (op < 12 || op > 19) return 0;
        static const unsigned cond[] = {0,1,0,1,11,13,12,10};
        emit(a, 0x6b0700df); // cmp w6,w7
        emit(a, 0x1a9f07e8 | ((cond[op-12] ^ 1) << 12)); // cset w8,cond
    }
    }
    return 1;
}


// SSA inputs have already passed loop_inputs, flow_inputs or nested_inputs.
// Outer captures and temporaries occupy words 21..30 across the inner loop.
typedef struct {
    uint8_t uses[SLOTS], last[SLOTS], slot[SLOTS], until[HEADER + 4];
    int outer;
} Values;

static void input(Arm *a, const Values *v, unsigned dst, uint8_t src) {
    if (src >= 128) imm(a, dst, src - 128);
    else if (src < 3) mov(a, dst, v->outer && src < 2 ? 10 + src : 3 + src);
    else if (v->outer) read_slot(a, dst, src + (src < FIRST ? 18 : 13));
    else if (src < FIRST) read_slot(a, dst, src);
    else if (v->slot[src] < FIRST + 4) mov(a, dst, 14 + v->slot[src] - FIRST);
    else read_slot(a, dst, v->slot[src] - 4);
}

static void element(Arm *a) {
    emit(a, 0xb9400426); // ldr w6,[x1,#4]
    emit(a, 0x52bfff29); // mov w9,#0xfff90000
    emit(a, 0x6b0900df); // cmp w6,w9
    guard(a, 1);
    emit(a, 0xb9400025); // ldr w5,[x1]
}

static int body(Arm *a, const uint32_t *ops, size_t count, unsigned mode) {
    Values v = {0};
    int flow = mode >= FOLD, lane = flow;
    unsigned used = 0, skip = 0;
    if (flow) {
        if (!flow_inputs(ops, count, v.uses, v.last)) return 0;
    } else {
        if (!loop_inputs(ops, count, mode, &lane, &used)) return 0;
        for (size_t i = 0; i < count; ++i) {
            v.uses[FIRST+i] = (used >> (FIRST+i)) & 1;
            v.last[FIRST+i] = count;
        }
    }
    if (mode == NESTED) emit(a, 0xb9400025); // ldr w5,[x1] (tags prechecked)
    else if (lane) element(a);
    for (size_t i = 0; i < count; ++i) {
        uint32_t w = ops[i];
        unsigned op = w & 255, id = FIRST + i;
        uint8_t x = w >> 8, y = w >> 16;
        if (op == LITERAL) {
            imm(a, 8, w >> 8);
        } else {
            input(a, &v, 6, x);
            if (op == KEEP) {
                skip = a->len;
                emit(a, 0x34000006); // cbz w6,rejected
                continue;
            }
            input(a, &v, 7, y);
            if (op == SELECT) {
                input(a, &v, 9, w >> 24);
                emit(a, 0x7100013f); // cmp w9,#0
                emit(a, 0x1a8710c8); // csel w8,w6,w7,ne
            } else {
                if (op == 5 && (v.uses[id] != 1 ||
                    ops[v.last[id]] != (10u | (id << 8) | (128u << 16)))) return 0;
                int narrow = op <= 2 && (flow ? flow_truncates(v.uses, v.last, ops, i)
                                              : truncates(ops, count, i));
                if (!binary(a, op, x, y, narrow)) return 0;
            }
        }
        if (v.uses[id]) {
            // Four registers, then packet words 11..30 (11..20 nested).
            // All inputs have been read before recycling a dying slot.
            unsigned limit = (mode == NESTED ? 21 : HEADER - 1) + 4;
            unsigned r = FIRST;
            while (r < limit && v.until[r] > i) ++r;
            if (r == limit) return 0;
            v.slot[id] = r;
            v.until[r] = v.last[id];
            if (r < FIRST + 4) mov(a, 14 + r - FIRST, 8);
            else write_slot(a, r - 4, 8);
        }
    }
    if (mode == TRANSFORM) {
        emit(a, 0xb9000028); // str w8,[x1]
        emit(a, 0x11000463); // add w3,w3,#1
        if (skip) {
            emit(a, 0x14000002); // b latch
            target(a, skip, a->len);
            emit(a, 0xb900043f); // str wzr,[x1,#4] (clear rejected tag)
        }
    } else {
        mov(a, 3, 8);
        if (mode == 2) emit(a, 0xb9000028);
        if (skip) {
            read_slot(a, 9, 31);
            emit(a, 0x11000529); // add w9,w9,#1
            write_slot(a, 31, 9);
            target(a, skip, a->len);
        }
    }
    return !a->failed;
}

static void latch(Arm *a, unsigned start, unsigned counter) {
    emit(a, 0x71000400 | (counter << 5) | counter); // subs wN,wN,#1
    emit(a, 0x54000001); // b.ne start
    target(a, a->len - 1, start);
}

// Checked acc += element ^ argument. A four-wide unsigned widening sum
// fits in int32 only if the initial accumulator and every term are
// nonnegative and every prefix fits. Otherwise resume the scalar loop at
// the same lane, preserving both the order and the first overflow exit.
static unsigned xor_prefix(Arm *a, const Nested *n) {
    if (n->inner_n != 2 || !n->arg_lane ||
        n->inner_ops[0] != (11u | (2u << 8) | ((uint32_t)n->arg_lane << 16)) ||
        n->inner_ops[1] != (0u | (11u << 16))) return 0;
    emit(a, 0x4e040cc2); // dup v2.4s,w6 (outer argument)
    unsigned vector = a->len;
    emit(a, 0x7100119f); // cmp w12,#4
    unsigned tail = a->len;
    emit(a, 0x54000003); // b.lo tail
    emit(a, 0x4c408820); // ld2 {v0.4s,v1.4s},[x1] (values,tags)
    emit(a, 0x6e221c00); // eor v0.16b,v0.16b,v2.16b
    emit(a, 0x6eb03800); // uaddlv d0,v0.4s
    emit(a, 0x9e660009); // fmov x9,d0
    emit(a, 0x8b234129); // add x9,x9,w3,uxtw
    emit(a, 0xd35ffd26); // lsr x6,x9,#31
    unsigned scalar = a->len;
    emit(a, 0xb5000006); // cbnz x6,scalar
    mov(a, 3, 9);
    emit(a, 0x91008021); // add x1,x1,#32
    emit(a, 0x5100118c); // sub w12,w12,#4
    emit(a, 0x3500000c); // cbnz w12,vector
    target(a, a->len - 1, vector);
    target(a, tail, a->len);
    unsigned done = a->len;
    emit(a, 0x3400000c); // cbz w12,done
    target(a, scalar, a->len);
    return done;
}

static int nested(Arm *a, const uint32_t *ops, size_t count) {
    Nested n;
    if (!nested_inputs(ops, count, &n) || n.call_at == n.outer_n) return 0;
    Values outer = {.outer = 1};
    read_slot(a, 10, 0);
    read_slot(a, 11, 1);
    // Mode 6 always consumes the whole input from lane zero. Check both
    // the base and the inner length independently of the outer trip count.
    emit(a, 0x9104000d); // add x13,x0,#256
    emit(a, 0xeb0d003f); // cmp x1,x13
    guard(a, 1);
    read_slot(a, 12, 2);
    emit(a, 0x7100019f); // cmp w12,#0
    guard(a, 0);
    emit(a, 0x7140059f); // cmp w12,#4096
    guard(a, 8); // hi
    // The inner fold never mutates lane data. Check tags once per tile.
    unsigned check = a->len;
    element(a);
    emit(a, 0x91002021); // add x1,x1,#8
    latch(a, check, 12);
    unsigned start = a->len;
    for (size_t i = 0; i < n.outer_n; ++i) {
        if (i == n.call_at) {
            input(a, &outer, 6, n.arg_src);
            if (n.arg_lane) write_slot(a, n.arg_lane, 6);
            if (n.init_src == 0) imm(a, 3, 0);
            else if (n.init_src == 1) mov(a, 3, 6);
            else if (n.init_src >= 128) imm(a, 3, n.init_src - 128);
            else read_slot(a, 3, n.init_src);
            emit(a, 0xaa0d03e1); // mov x1,x13
            read_slot(a, 12, 2);
            imm(a, 4, 0);
            unsigned done = xor_prefix(a, &n);
            unsigned inner = a->len;
            if (!body(a, n.inner_ops, n.inner_n, NESTED)) return 0;
            emit(a, 0x91002021); // add x1,x1,#8
            emit(a, 0x11000484); // add w4,w4,#1
            latch(a, inner, 12);
            if (done) target(a, done, a->len);
            mov(a, 5, 3);
        }
        uint32_t w = n.outer_ops[i];
        unsigned op = w & 255;
        uint8_t x = w >> 8, y = w >> 16;
        input(a, &outer, 6, x);
        input(a, &outer, 7, y);
        // The call argument is an extra observer outside the outer SSA list.
        int narrow = i >= n.call_at && op <= 2 && truncates(n.outer_ops, n.outer_n, i);
        if (!binary(a, op, x, y, narrow)) return 0;
        if (n.outer_used & (1u << (FIRST+i))) write_slot(a, 24+i, 8);
    }
    mov(a, 10, 8);
    emit(a, 0x1100056b); // add w11,w11,#1
    latch(a, start, 2);
    write_slot(a, 0, 10);
    write_slot(a, 1, 11);
    return !a->failed;
}

void *bb_kernel_build(const uint32_t *ops, size_t count, uint32_t mode) {
    if (!ops || !count || !bb_kernel_supported()) return NULL;
    Arm a = {0};
    emit(&a, 0xd503245f); // bti c
    if (mode == NESTED) {
        if (!nested(&a, ops, count)) return NULL;
    } else {
        if (mode == 3 || mode > TRANSFORM || count > (mode >= FOLD ? MAX_FLOW : MAX_OPS)) return NULL;
        read_slot(&a, 3, 0);
        read_slot(&a, 4, 1);
        unsigned start = a.len;
        if (!body(&a, ops, count, mode)) return NULL;
        emit(&a, 0x91002021); // add x1,x1,#8
        emit(&a, mode == 1 ? 0x51000484 : 0x11000484); // sub/add w4,w4,#1
        latch(&a, start, 2);
        write_slot(&a, 0, 3);
    }
    imm(&a, 0, 1);
    emit(&a, 0xd65f03c0); // ret
    for (unsigned i = 0; i < a.n_exits; ++i) target(&a, a.exits[i], a.len);
    imm(&a, 0, 0);
    emit(&a, 0xd65f03c0);
    return a.failed ? NULL : publish(a.code, a.len * sizeof(uint32_t));
}
