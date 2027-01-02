#pragma once
#include <windows.h>
#include <algorithm>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace desktop {
using std::wstring;
using std::string;

inline string utf8(const wstring& s) {
    string result(WideCharToMultiByte(CP_UTF8, 0, s.data(), int(s.size()), nullptr, 0, nullptr, nullptr), '\0');
    WideCharToMultiByte(CP_UTF8, 0, s.data(), int(s.size()), result.data(), int(result.size()), nullptr, nullptr);
    return result;
}
inline wstring wide(const string& s) {
    wstring result(MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), nullptr, 0), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), result.data(), int(result.size()));
    return result;
}

constexpr UINT ReplyReady = WM_APP + 1;
enum Op : uint32_t { Tick, Go, Click, Hover, Wheel, Key, Back, Forward, Reload, Paste };
struct Request {
    Op op;
    uint32_t width, height, dpi;
    int32_t x, y, delta;
    uint32_t bytes;
};
struct Reply { uint32_t width, height, flags, urlBytes, titleBytes, errorBytes; };
static_assert(sizeof(Request) == 32 && sizeof(Reply) == 24);

struct Frame {
    Reply header{};
    wstring url, title, error;
    std::vector<uint32_t> pixels;
};

struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    ~Handle() { close(); }
    void close() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); h = nullptr; }
};

// One outstanding request per tab. The UI owns the input queue and never
// blocks on a network request, a JS handler, or a pipe full of pixels.
class Renderer {
    Handle child, input, output;
    std::thread thread;
    std::mutex lock;
    std::condition_variable signal;
    bool ready = false, stopping = false;
    Request request{};
    string body;
    std::unique_ptr<Frame> answer;

    bool read(void* dest, DWORD bytes) {
        auto at = static_cast<char*>(dest);
        while (bytes) {
            DWORD got;
            if (!ReadFile(output.h, at, bytes, &got, nullptr) || !got) return false;
            at += got;
            bytes -= got;
        }
        return true;
    }
    bool send(const void* data, DWORD count) {
        DWORD written;
        return !count || (WriteFile(input.h, data, count, &written, nullptr) && count == written);
    }
    bool readText(wstring& text, uint32_t length) {
        if (length > 4 * 1024 * 1024) return false;
        string bytes(length, '\0');
        if (!read(bytes.data(), length)) return false;
        text = wide(bytes);
        return true;
    }
    bool exchange(Frame& f) {
        auto& r = f.header;
        if (!send(&request, sizeof request) || !send(body.data(), request.bytes)
            || !read(&r, sizeof r) || r.width > 8193 || r.height > 8193
            || !readText(f.url, r.urlBytes) || !readText(f.title, r.titleBytes)
            || !readText(f.error, r.errorBytes)) return false;
        f.pixels.resize(r.width * r.height);
        if (!read(f.pixels.data(), DWORD(f.pixels.size() * 4))) return false;
        // Top-down GDI DIBs store BGRA.
        for (auto& c : f.pixels)
            c = (c & 0xff00ff00) | ((c & 0xff) << 16) | ((c >> 16) & 0xff);
        return true;
    }
    void loop(HWND hwnd, UINT_PTR id) {
        for (;;) {
            std::unique_lock guard(lock);
            signal.wait(guard, [&] { return stopping || ready; });
            if (stopping) return;
            ready = false;
            guard.unlock();
            auto frame = std::make_unique<Frame>();
            bool ok = exchange(*frame);
            guard.lock();
            if (stopping) return;
            if (ok) answer = std::move(frame);
            PostMessageW(hwnd, ReplyReady, id, ok);
            if (!ok) return;
        }
    }

public:
    bool start(HWND hwnd, UINT_PTR id) {
        wchar_t path[32768];
        DWORD length = GetModuleFileNameW(nullptr, path, ARRAYSIZE(path));
        if (!length || length == ARRAYSIZE(path)) return false;
        wstring args = L"\"" + wstring(path) + L"\" __desktop_tab";
        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        Handle inRead, outWrite, err;
        if (!CreatePipe(&inRead.h, &input.h, &sa, 0) ||
            !CreatePipe(&output.h, &outWrite.h, &sa, 0) ||
            !SetHandleInformation(input.h, HANDLE_FLAG_INHERIT, 0) ||
            !SetHandleInformation(output.h, HANDLE_FLAG_INHERIT, 0)) return false;
        err.h = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_WRITE | FILE_SHARE_READ, &sa,
                            OPEN_EXISTING, 0, nullptr);
        if (err.h == INVALID_HANDLE_VALUE) return false;
        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = inRead.h;
        si.StartupInfo.hStdOutput = outWrite.h;
        si.StartupInfo.hStdError = err.h;
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
        std::vector<unsigned char> storage(size);
        si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
        if (!InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &size)) return false;
        HANDLE handles[] = {inRead.h, outWrite.h, err.h};
        PROCESS_INFORMATION pi{};
        bool ok = UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                      handles, sizeof handles, nullptr, nullptr)
            && CreateProcessW(path, args.data(), nullptr, nullptr, TRUE,
                      EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, nullptr, nullptr, &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(si.lpAttributeList);
        if (!ok) return false;
        child.h = pi.hProcess;
        CloseHandle(pi.hThread);
        thread = std::thread(&Renderer::loop, this, hwnd, id);
        return true;
    }
    void submit(Request r, string text) {
        std::lock_guard guard(lock);
        request = r;
        body = std::move(text);
        ready = true;
        signal.notify_one();
    }
    std::unique_ptr<Frame> take() {
        std::lock_guard guard(lock);
        return std::move(answer);
    }
    ~Renderer() {
        {
            std::lock_guard guard(lock);
            stopping = true;
            signal.notify_one();
        }
        if (child.h) TerminateProcess(child.h, 0);
        if (thread.joinable()) thread.join();
    }
};

struct Command {
    Op op = Tick;
    wstring text{};
    int x = 0, y = 0, delta = 0;
};
struct Tab {
    UINT_PTR id = 0;
    std::unique_ptr<Renderer> renderer;
    std::unique_ptr<Frame> frame;
    std::deque<Command> queue;
    wstring title = L"New tab", url, error, draft;
    bool home = true, busy = false, loading = false;
    uint32_t history = 0;
    ULONGLONG nextTick = 0, began = 0;
    Op sent = Tick;
    int zoom = 100;
};
} // namespace desktop
