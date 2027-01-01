// Ask Windows to discover a missing system root under its automatic root update policy.
// Peer certificates only enter an in-memory collection of untrusted candidates. Disable
// AIA so a peer cannot direct CryptoAPI to an arbitrary address outside browser policy.
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <wincrypt.h>
#include <string.h>

int blood_windows_chain(const unsigned char *data, size_t size) {
    if (!size || size > 16384) return 0;
    HCERTSTORE extra = CertOpenStore(CERT_STORE_PROV_MEMORY, 0, 0, 0, NULL);
    if (!extra) return 0;
    PCCERT_CONTEXT leaf = NULL;
    PCCERT_CHAIN_CONTEXT chain = NULL;
    CERT_CHAIN_PARA opts = {0};
    int ok = 0;
    // A leaf followed by its issuers, each with a big-endian length prefix.
    for (unsigned count = 0; size; ++count) {
        if (size < 4 || count >= 9) goto done;
        DWORD len = ((DWORD)data[0] << 24) | ((DWORD)data[1] << 16) | ((DWORD)data[2] << 8) | data[3];
        data += 4;
        size -= 4;
        if (!len || len > size) goto done;
        if (!leaf) {
            leaf = CertCreateCertificateContext(X509_ASN_ENCODING, data, len);
            if (!leaf) goto done;
        } else if (!CertAddEncodedCertificateToStore(extra, X509_ASN_ENCODING, data, len, CERT_STORE_ADD_ALWAYS, NULL)) {
            goto done;
        }
        data += len;
        size -= len;
    }
    opts.cbSize = sizeof(opts);
    LPSTR usage = szOID_PKIX_KP_SERVER_AUTH;
    opts.RequestedUsage.dwType = USAGE_MATCH_TYPE_AND;
    opts.RequestedUsage.Usage.cUsageIdentifier = 1;
    opts.RequestedUsage.Usage.rgpszUsageIdentifier = &usage;
    if (CertGetCertificateChain(NULL, leaf, NULL, extra, &opts, CERT_CHAIN_DISABLE_AIA, NULL, &chain)) {
        ok = chain->TrustStatus.dwErrorStatus == CERT_TRUST_NO_ERROR;
        CertFreeCertificateChain(chain);
    }
done:
    if (leaf) CertFreeCertificateContext(leaf);
    CertCloseStore(extra, 0);
    return ok;
}

static HANDLE blood_job = NULL;

int blood_windows_job_init(void) {
    if (blood_job) return 1;
    HANDLE j = CreateJobObjectW(NULL, NULL);
    if (!j) return 0;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = {0};
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(j, JobObjectExtendedLimitInformation, &info, sizeof(info))) {
        CloseHandle(j);
        return 0;
    }
    blood_job = j;
    return 1;
}

int blood_windows_job_add(unsigned int pid) {
    if (!blood_job || !pid) return 0;
    HANDLE h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
    if (!h) return 0;
    BOOL ok = AssignProcessToJobObject(blood_job, h);
    CloseHandle(h);
    return ok ? 1 : 0;
}

// One MCP stdio front per process. Only the front starts/stops the writer.
// The consumer retains its region until WriteFile completes. Never hold the
// lock across I/O and never let a pointer into Blood memory escape a call.
#define OUTPUT_CAPACITY (1024u * 1024u)
static struct {
    SRWLOCK lock;
    CONDITION_VARIABLE ready;
    HANDLE thread, pipe;
    size_t head, used;
    BOOL closing, aborting, failed;
    unsigned char data[OUTPUT_CAPACITY];
} output; // zero initialization is SRWLOCK_INIT / CONDITION_VARIABLE_INIT

static DWORD WINAPI drain_output(void *unused) {
    (void)unused;
    AcquireSRWLockExclusive(&output.lock);
    for (;;) {
        while (!output.used && !output.closing) {
            if (!SleepConditionVariableSRW(&output.ready, &output.lock, INFINITE, 0)) {
                output.failed = TRUE;
                break;
            }
        }
        if (!output.used || output.aborting || output.failed) break;
        size_t at = output.head;
        size_t count = OUTPUT_CAPACITY - at;
        if (count > output.used) count = output.used;
        if (count > 65536) count = 65536;
        ReleaseSRWLockExclusive(&output.lock);

        DWORD written = 0;
        BOOL ok = WriteFile(output.pipe, output.data + at, (DWORD)count, &written, NULL);
        AcquireSRWLockExclusive(&output.lock);
        if (!ok || !written) {
            output.failed = TRUE;
            break;
        }
        output.head = (at + written) % OUTPUT_CAPACITY;
        output.used -= written;
    }
    ReleaseSRWLockExclusive(&output.lock);
    CloseHandle(output.pipe);
    return 0;
}

// Returns the accepted prefix, -1 for backpressure, -2 for terminal failure.
// A zero-length poll reports outstanding bytes (including in-flight I/O) or failure.
long long blood_windows_fd_write(int fd, const unsigned char *data, size_t len) {
    if (fd != 1) return -2;
    AcquireSRWLockExclusive(&output.lock);
    long long result = -2;
    if (output.failed || output.closing) goto done;
    if (!len) { result = (long long)output.used; goto done; }
    if (!output.thread) {
        HANDLE self = GetCurrentProcess();
        if (!DuplicateHandle(self, GetStdHandle(STD_OUTPUT_HANDLE), self,
                             &output.pipe, 0, FALSE, DUPLICATE_SAME_ACCESS)) goto done;
        output.thread = CreateThread(NULL, 0, drain_output, NULL, 0, NULL);
        if (!output.thread) { CloseHandle(output.pipe); goto done; }
    }
    size_t free_bytes = OUTPUT_CAPACITY - output.used;
    if (!free_bytes) { result = -1; goto done; }
    size_t tail = (output.head + output.used) % OUTPUT_CAPACITY;
    if (len > free_bytes) len = free_bytes;
    if (len > OUTPUT_CAPACITY - tail) len = OUTPUT_CAPACITY - tail;
    memcpy(output.data + tail, data, len);
    output.used += len;
    WakeConditionVariable(&output.ready);
    result = (long long)len;
done:
    ReleaseSRWLockExclusive(&output.lock);
    return result;
}

int blood_windows_output_stop(void) {
    if (!output.thread) return 0;
    AcquireSRWLockExclusive(&output.lock);
    output.closing = TRUE;
    WakeConditionVariable(&output.ready);
    ReleaseSRWLockExclusive(&output.lock);
    // Allow normal replies to drain, then cancel even if the reader never
    // resumes. Retry across the race between unlocking and entering WriteFile.
    if (WaitForSingleObject(output.thread, 250) == WAIT_TIMEOUT) {
        AcquireSRWLockExclusive(&output.lock);
        output.aborting = TRUE;
        ReleaseSRWLockExclusive(&output.lock);
        for (int i = 0; i < 25; ++i) {
            CancelSynchronousIo(output.thread);
            if (WaitForSingleObject(output.thread, 10) != WAIT_TIMEOUT) break;
        }
    }
    // Even if cancellation is unavailable, the worker owns its duplicate
    // and only touches process-lifetime storage. Never reuse this stream.
    CloseHandle(output.thread);
    output.thread = NULL;
    return 0;
}

long long blood_windows_stdin_read(unsigned char *buf, size_t len) {
    HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
    DWORD avail = 0;
    if (!PeekNamedPipe(h, NULL, 0, NULL, &avail, NULL)) return -1LL;
    if (avail == 0) return 0;
    if (avail > (DWORD)len) avail = (DWORD)len;
    DWORD got = 0;
    if (!ReadFile(h, buf, avail, &got, NULL)) return -1LL;
    return (long long)got;
}
