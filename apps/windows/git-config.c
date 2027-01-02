// Blood 0.0.21 sets GIT_CONFIG_GLOBAL=NUL in isolated Git children.
// Git for Windows understands /dev/null but rejects NUL as a configuration
// file. Preserve the isolation, arguments, handles and exit code.
#include <windows.h>
#include <wchar.h>

int wmain(void) {
    wchar_t git[32768], config[8];
    DWORD n = GetEnvironmentVariableW(L"DESKTOP_BUILD_GIT", git, ARRAYSIZE(git));
    if (!n || n >= ARRAYSIZE(git)) return 127;
    if (GetEnvironmentVariableW(L"GIT_CONFIG_GLOBAL", config, ARRAYSIZE(config)) == 3 &&
        !_wcsicmp(config, L"NUL"))
        SetEnvironmentVariableW(L"GIT_CONFIG_GLOBAL", L"/dev/null");
    STARTUPINFOW si = {0};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi;
    wchar_t *args = _wcsdup(GetCommandLineW());
    if (!CreateProcessW(git, args, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi)) return 127;
    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD code;
    GetExitCodeProcess(pi.hProcess, &code);
    return (int)code;
}
