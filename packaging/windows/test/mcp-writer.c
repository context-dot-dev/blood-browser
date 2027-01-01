// Link with pkg/app/win_roots.c and crypt32. Run once per mode:
// mcp-writer.exe drain | broken | cancel
#include <windows.h>
#include <stdio.h>
#include <string.h>

long long blood_windows_fd_write(int, const unsigned char *, size_t);
int blood_windows_output_stop(void);

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "failed line %d: %s\n", __LINE__, #x); ExitProcess(1); } } while (0)
#define CAP (1024u * 1024u)
static unsigned char payload[CAP + 1];

static DWORD WINAPI watchdog(void *arg) {
    (void)arg;
    Sleep(10000);
    fprintf(stderr, "writer blocked the caller\n");
    ExitProcess(2);
}

int main(int argc, char **argv) {
    CHECK(argc == 2);
    HANDLE reader, writer;
    CHECK(CreatePipe(&reader, &writer, NULL, 4096));
    CHECK(SetStdHandle(STD_OUTPUT_HANDLE, writer));
    HANDLE timer = CreateThread(NULL, 0, watchdog, NULL, 0, NULL);
    CHECK(timer);
    CloseHandle(timer);

    // Fill the kernel pipe first. There is no reader until the entire
    // producer-side capacity has been accepted and backpressure observed.
    DWORD n;
    CHECK(WriteFile(writer, payload, 4096, &n, NULL) && n == 4096);
    for (unsigned i = 0; i < CAP; ++i) payload[i] = (unsigned char)(i % 251);
    CHECK(blood_windows_fd_write(1, payload, sizeof(payload)) == CAP);
    CHECK(blood_windows_fd_write(1, NULL, 0) == CAP);
    memset(payload, 255, sizeof(payload)); // the producer can reclaim its buffer
    CHECK(blood_windows_fd_write(1, payload, 1) == -1);
    CloseHandle(writer); // only the writer's duplicate remains

    if (!strcmp(argv[1], "drain")) {
        unsigned char buf[4096];
        unsigned count = 0;
        while (count < CAP + 4096) {
            CHECK(ReadFile(reader, buf, sizeof(buf), &n, NULL) && n);
            for (DWORD i = 0; i < n; ++i, ++count)
                CHECK(buf[i] == (count < 4096 ? 0 : (count - 4096) % 251));
        }
        long long accepted;
        do {
            accepted = blood_windows_fd_write(1, payload, 1);
            if (accepted == -1) Sleep(1);
        } while (accepted == -1);
        CHECK(accepted == 1);
        blood_windows_output_stop();
        CHECK(ReadFile(reader, buf, 1, &n, NULL) && n == 1 && buf[0] == 255);
        CloseHandle(reader);
    } else if (!strcmp(argv[1], "broken")) {
        CloseHandle(reader);
        while (blood_windows_fd_write(1, NULL, 0) >= 0) Sleep(1);
        CHECK(blood_windows_fd_write(1, payload, 1) == -2);
        blood_windows_output_stop();
    } else {
        CHECK(!strcmp(argv[1], "cancel"));
        ULONGLONG start = GetTickCount64();
        blood_windows_output_stop();
        CHECK(GetTickCount64() - start < 2000);
        CloseHandle(reader);
    }
    CHECK(blood_windows_fd_write(1, payload, 1) == -2);
    blood_windows_output_stop();
    return 0;
}
