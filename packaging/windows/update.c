// Start at most one short-lived check per day. PowerShell owns the exclusive
// claim and rechecks the time. No inherited pipes, PATH lookup or script file.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static wchar_t command[] = L"powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand "
#include "update.inc"
;
_Static_assert(sizeof(command) / sizeof(*command) <= 32767, "PowerShell command too long");

int blood_windows_update(void) {
    wchar_t dir[32768], shell[MAX_PATH];
    DWORD len = GetModuleFileNameW(NULL, dir, ARRAYSIZE(dir));
    if (!len || len >= ARRAYSIZE(dir) - 32) return 0;
    wchar_t *leaf = wcsrchr(dir, L'\\');
    if (!leaf || _wcsicmp(leaf + 1, L"blood-browser.exe") != 0) return 0;
    wcscpy(leaf + 1, L".blood-browser-auto");
    WIN32_FILE_ATTRIBUTE_DATA attrs;
    if (!GetFileAttributesExW(dir, GetFileExInfoStandard, &attrs) ||
        (attrs.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
        attrs.nFileSizeHigh || attrs.nFileSizeLow != 129) return 0;
    *leaf = 0;
    FILETIME now;
    GetSystemTimeAsFileTime(&now);
    ULONGLONG age = (((ULONGLONG)now.dwHighDateTime << 32) | now.dwLowDateTime) -
        (((ULONGLONG)attrs.ftLastWriteTime.dwHighDateTime << 32) | attrs.ftLastWriteTime.dwLowDateTime);
    if (age < 864000000000ULL) return 0;

    HANDLE token;
    TOKEN_ELEVATION elevation;
    DWORD size;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
    BOOL ok = GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &size);
    CloseHandle(token);
    if (!ok || elevation.TokenIsElevated) return 0;
    len = GetSystemDirectoryW(shell, ARRAYSIZE(shell));
    if (!len || len >= ARRAYSIZE(shell) - 48) return 0;
    wcscat(shell, L"\\WindowsPowerShell\\v1.0\\powershell.exe");
    STARTUPINFOW startup = {0};
    PROCESS_INFORMATION process;
    startup.cb = sizeof(startup);
    if (!CreateProcessW(shell, command, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                        NULL, dir, &startup, &process)) return 0;
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return 1;
}
