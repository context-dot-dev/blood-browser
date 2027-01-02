#define UNICODE
#define _UNICODE
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#define WINVER 0x0A00
#include "tab.h"
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <shellapi.h>
#include <cwctype>
#include <utility>

namespace desktop {
using namespace Gdiplus;
using std::max;
using std::min;

constexpr DWORD ink = 0x202027, muted = 0x62646e, accent = 0xd80f35, strip = 0xedeef2,
                paper = 0xffffff, field = 0xf3f4f6, faint = 0xe3e4e8;
constexpr int bar = 92;
enum Button { None, Prev, Next, Refresh, Home, Address, Enter, Menu, New, Minimize, Maximize,
              Close, Search, SearchGo, Retry, Site = 50, TabBody = 1000, TabClose = 2000 };
struct Shortcut { const wchar_t *name, *url, *label, *font; DWORD bg, fg; };
constexpr Shortcut sites[] = {
    {L"Wikipedia", L"https://en.wikipedia.org/", L"W", L"Georgia", 0xf0f1f4, ink},
    {L"GitHub", L"https://github.com/", L"\ue943", L"Segoe MDL2 Assets", 0x24252d, paper},
    {L"Hacker News", L"https://news.ycombinator.com/", L"Y", L"Segoe UI", 0xff6600, paper},
    {L"MDN", L"https://developer.mozilla.org/", L"M", L"Consolas", 0xe7f2ff, 0x1163c6}
};

static HWND window, address, search;
static HFONT addressFont, searchFont;
static HBRUSH grey = CreateSolidBrush(RGB(243,244,246)), white = CreateSolidBrush(RGB(255,255,255));
static HICON icon, largeIcon;
static UINT dpi = 96;
static int width, height, hot, active, first, slots, tabWidth, centerY, searchWidth;
static UINT_PTR nextId;
static std::vector<std::unique_ptr<Tab>> tabs;
static std::vector<std::pair<RECT, int>> buttons;
static wstring lastClosed;
static wchar_t highSurrogate;

static Tab& current() { return *tabs.at(active); }
static int px(int n) { return MulDiv(n, dpi, 96); }
static int dip(int n) { return MulDiv(n, 96, dpi); }
static Color color(DWORD rgb) { return Color(0xff000000 | rgb); }
static void repaint() { InvalidateRect(window, nullptr, FALSE); }
static void repaintBar() {
    RECT r{0,0,width,px(bar)};
    InvalidateRect(window, &r, FALSE);
}
static void box(Graphics& g, int x, int y, int w, int h, int radius, DWORD bg, DWORD border = 0) {
    SolidBrush brush(color(bg));
    if (radius <= 0) { g.FillRectangle(&brush, x,y,w,h); return; }
    GraphicsPath path;
    int d = min(radius * 2, min(w,h));
    path.AddArc(x,y,d,d,180,90);
    path.AddArc(x+w-d,y,d,d,270,90);
    path.AddArc(x+w-d,y+h-d,d,d,0,90);
    path.AddArc(x,y+h-d,d,d,90,90);
    path.CloseFigure();
    g.FillPath(&brush, &path);
    if (border) { Pen pen(color(border),1.4f); g.DrawPath(&pen,&path); }
}
static void label(Graphics& g, const wstring& caption, int x, int y, int w, int h, int size,
                  DWORD rgb, const wchar_t* face = L"Segoe UI", bool center = true) {
    if (w <= 0) return;
    Font font(face, REAL(size), FontStyleRegular, UnitPixel);
    SolidBrush brush(color(rgb));
    StringFormat format;
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetAlignment(center ? StringAlignmentCenter : StringAlignmentNear);
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    format.SetTrimming(StringTrimmingEllipsisCharacter);
    g.DrawString(caption.c_str(), -1, &font, RectF(REAL(x), REAL(y), REAL(w), REAL(h)), &format, &brush);
}
static void glyph(Graphics& g, const wchar_t* mark, int x, int y, int w, int h,
                  int size = 15, DWORD rgb = ink) {
    label(g, mark, x,y,w,h,size,rgb,L"Segoe MDL2 Assets");
}
static void logo(Graphics& g, int x, int y, int size) {
    HDC dc = g.GetHDC();
    DrawIconEx(dc,px(x),px(y),size > 24 ? largeIcon : icon,px(size),px(size),0,nullptr,DI_NORMAL);
    g.ReleaseHDC(dc);
}
static wstring value(HWND edit) {
    wstring s(GetWindowTextLengthW(edit) + 1, L'\0');
    s.resize(GetWindowTextW(edit, s.data(), int(s.size())));
    return s;
}
static void focus(HWND edit) {
    SetFocus(edit);
    SendMessageW(edit, EM_SETSEL, 0, -1);
}
static void setTitle() {
    auto& t = current();
    SetWindowTextW(window, ((t.home ? L"New tab" : t.title) + wstring(L" — Blood Browser")).c_str());
}
static void position(HWND edit, int x, int y, int w, int h) {
    MoveWindow(edit,px(x),px(y),px(w),px(h),TRUE);
}
static void layout() {
    const int w = dip(width), h = dip(height);
    slots = min(int(tabs.size()), max(1, (w - 228) / 105));
    tabWidth = min(232, max(92, (w - 228) / slots));
    first = std::clamp(first, max(0, active - slots + 1), min(active, int(tabs.size()) - slots));
    centerY = max(bar + 22, bar + (h - bar) * 39 / 100 - 103);
    searchWidth = min(590, w - 80);
    position(address, 188, 55, w - 286, 24);
    position(search, (w - searchWidth) / 2 + 49, centerY + 101, searchWidth - 108, 26);
    ShowWindow(search, current().home ? SW_SHOWNOACTIVATE : SW_HIDE);
    repaint();
}
static void fonts() {
    auto set = [](HWND edit, HFONT& font, int size) {
        HFONT old = font;
        font = CreateFontW(-px(size),0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,
                          OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,DEFAULT_PITCH,L"Segoe UI");
        SendMessageW(edit,WM_SETFONT,reinterpret_cast<WPARAM>(font),TRUE);
        SendMessageW(edit,EM_SETMARGINS,EC_LEFTMARGIN|EC_RIGHTMARGIN,0);
        if (old) DeleteObject(old);
    };
    set(address,addressFont,15);
    set(search,searchFont,17);
}

static void addHit(int id, int x, int y, int w, int h) {
    buttons.push_back({RECT{px(x),px(y),px(x+w),px(y+h)},id});
}
static int hit(int x,int y) {
    for (auto i = buttons.rbegin(); i != buttons.rend(); ++i)
        if (PtInRect(&i->first, POINT{x,y})) return i->second;
    return None;
}
static void tool(Graphics& g, int id, const wchar_t* mark, int x, int y, bool enabled = true) {
    if (enabled) {
        addHit(id,x,y,32,32);
        if (hot == id) box(g,x,y,32,32,16,id == Enter ? 0xe6e7eb : strip);
    }
    glyph(g,mark,x,y,32,32,16,enabled ? ink : 0xb5b6be);
}
static void chrome(Graphics& g) {
    const int w = dip(width);
    auto& t = current();
    buttons.clear();
    box(g,0,0,w+1,42,0,strip);
    box(g,0,42,w+1,50,0,paper);
    logo(g,11,11,21);
    for (int i=first; i<first+slots; ++i) {
        int x = 42 + (i-first)*tabWidth;
        auto& a = *tabs[i];
        addHit(TabBody+i,x,6,tabWidth-2,36);
        if (active==i) {
            box(g,x,6,tabWidth-2,46,10,paper);
        } else if (hot==TabBody+i || hot==TabClose+i) {
            box(g,x,6,tabWidth-2,33,9,0xe1e2e8);
        } else if (i+1!=active) box(g,x+tabWidth-2,13,1,19,0,0xd6d7dd);
        if (a.home) logo(g,x+13,15,16);
        else if (a.loading) {
            Pen pen(color(accent),2.0f);
            g.DrawArc(&pen,x+14,16,13,13,int(GetTickCount64()/4%360),245);
        } else glyph(g,L"\ue774",x+10,11,22,23,14,muted);
        label(g,a.home ? L"New tab" : a.title,x+34,6,tabWidth-72,33,13,ink,L"Segoe UI",false);
        addHit(TabClose+i,x+tabWidth-33,11,24,24);
        if (hot==TabClose+i) box(g,x+tabWidth-32,12,22,22,11,0xdddfe5);
        glyph(g,L"\ue711",x+tabWidth-33,11,24,24,10);
    }
    tool(g,New,L"\ue710",48+slots*tabWidth,7);
    for (int i=0;i<3;++i) {
        int x=w-138+i*46, id=Minimize+i;
        addHit(id,x,0,46,41);
        if (hot==id) box(g,x,0,46,41,0,id==Close ? 0xc42b1c : 0xdddfe5);
        glyph(g,i==0 ? L"\ue921" : i==2 ? L"\ue8bb" : IsZoomed(window) ? L"\ue923" : L"\ue922",
              x,0,46,41,10,hot==Close && id==Close ? paper : ink);
    }
    tool(g,Prev,L"\ue72b",7,50,!t.home);
    tool(g,Next,L"\ue72a",41,50,t.home ? !t.url.empty() : (t.history & 2));
    tool(g,Refresh,t.loading ? L"\ue711" : L"\ue72c",75,50,!t.home);
    tool(g,Home,L"\ue80f",109,50);
    bool editing = GetFocus()==address;
    box(g,148,48,w-199,36,18,editing ? paper : field,editing ? accent : 0);
    addHit(Address,148,48,w-199,36);
    glyph(g,t.home || editing ? L"\ue721" : L"\ue774",154,48,32,36,15,muted);
    tool(g,Enter,L"\ue72a",w-86,50);
    tool(g,Menu,L"\ue712",w-41,50);
    box(g,0,91,w+1,1,0,faint);
    if (t.loading && !t.home) {
        int span = w/4;
        box(g,int(GetTickCount64()/2%(w+span))-span,90,span,2,0,accent);
    }
}
static void startPage(Graphics& g) {
    int mid = dip(width)/2, y = centerY, x = mid - searchWidth/2;
    logo(g,mid-172,y+1,57);
    label(g,L"Blood Browser",mid-107,y-5,340,67,39,ink,L"Segoe UI Semibold",false);
    bool focused = GetFocus()==search;
    box(g,x-2,y+89,searchWidth+4,57,28,0xf7f7f9);
    box(g,x,y+86,searchWidth,54,27,paper,focused ? 0xe0445a : 0xd7d8df);
    addHit(Search,x,y+86,searchWidth,54);
    glyph(g,L"\ue721",x+8,y+86,38,54,18,muted);
    int right = x+searchWidth-45;
    box(g,right,y+93,40,40,20,hot==SearchGo ? 0xac0e2c : accent);
    addHit(SearchGo,right,y+93,40,40);
    glyph(g,L"\ue72a",right,y+93,40,40,17,paper);
    for (int i=0; i<4; ++i) {
        int left = mid + (i-2)*106, top = y+170;
        addHit(Site+i,left,top,106,94);
        if (hot==Site+i) box(g,left+3,top,100,94,13,field);
        auto& s=sites[i];
        box(g,left+30,top+10,46,46,16,s.bg);
        label(g,s.label,left+30,top+9,46,46,i==1?20:24,s.fg,s.font);
        label(g,s.name,left,top+57,106,28,13,ink);
    }
    int h=dip(height);
    if (h>y+320)
        label(g,L"Pre-alpha   ·   Use trusted pages only",0,h-51,dip(width),34,12,muted);
}
static void content(HDC dc) {
    auto& t=current();
    auto& f=*t.frame;
    BITMAPINFO info{};
    auto& bi=info.bmiHeader;
    bi.biSize=sizeof(bi);
    bi.biWidth=LONG(f.header.width);
    bi.biHeight=-LONG(f.header.height);
    bi.biPlanes=1;
    bi.biBitCount=32;
    StretchDIBits(dc,0,px(bar),width,height-px(bar),0,0,bi.biWidth,-bi.biHeight,
                  f.pixels.data(),&info,DIB_RGB_COLORS,SRCCOPY);
}
static void draw(HDC dc, bool drawPage) {
    auto& t=current();
    {
        Graphics g(dc);
        g.SetSmoothingMode(SmoothingModeAntiAlias);
        g.SetTextRenderingHint(TextRenderingHintClearTypeGridFit);
        g.ScaleTransform(dpi/96.0f,dpi/96.0f);
        g.Clear(color(paper));
        chrome(g);
        if (t.home) startPage(g);
        else if (!t.error.empty()) {
            int mid = dip(width)/2, y=max(135,dip(height)/2-52);
            label(g,L"Couldn’t load this page",0,y,dip(width),41,27,ink,L"Segoe UI Semibold");
            label(g,t.error,30,y+47,dip(width)-60,34,15,muted);
            box(g,mid-55,y+99,110,38,19,hot==Retry ? 0xb00c2d : accent);
            label(g,L"Try again",mid-55,y+99,110,38,14,paper);
            addHit(Retry,mid-55,y+99,110,38);
        }
    }
    if (drawPage && !t.home && t.error.empty() && t.frame) content(dc);
}
static void paint() {
    PAINTSTRUCT ps;
    HDC target=BeginPaint(window,&ps);
    bool drawPage = ps.rcPaint.bottom>px(bar);
    int h=drawPage ? height : px(bar);
    HDC dc=CreateCompatibleDC(target);
    HBITMAP bm=CreateCompatibleBitmap(target,width,h);
    auto old=SelectObject(dc,bm);
    draw(dc,drawPage);
    BitBlt(target,0,0,width,h,dc,0,0,SRCCOPY);
    SelectObject(dc,old);
    DeleteObject(bm);
    DeleteDC(dc);
    EndPaint(window,&ps);
}

static void disconnected(Tab& t, const wstring& why) {
    t.renderer.reset();
    t.queue.clear();
    t.id=0;
    t.busy=t.loading=false;
    t.error=why;
    t.title=L"Page unavailable";
    t.frame.reset();
    t.history=0;
    if (&current()==&t) { setTitle(); repaint(); }
}
static void submit(Tab& t) {
    if (!t.renderer || t.busy || t.queue.empty() || height<=px(bar) || width<=0) return;
    auto cmd=std::move(t.queue.front());
    t.queue.pop_front();
    string text=utf8(cmd.text);
    t.busy=true;
    t.began=GetTickCount64();
    t.sent=cmd.op;
    uint32_t length=uint32_t(text.size());
    t.renderer->submit({cmd.op, uint32_t(min(width,8192)), uint32_t(min(height-px(bar),8192)),
                        uint32_t(std::clamp(MulDiv(dpi,t.zoom,100),48,768)),cmd.x,cmd.y,cmd.delta,
                        length},std::move(text));
}
static void push(Tab& t, Command cmd) {
    if (!t.renderer) return;
    auto& q=t.queue;
    if (cmd.op==Go) q.clear();
    if (!q.empty() && q.back().op==cmd.op && (cmd.op==Hover || cmd.op==Wheel)) {
        if (cmd.op==Wheel) cmd.delta = std::clamp(cmd.delta+q.back().delta,-6000,6000);
        q.pop_back();
    }
    if (q.size()<256) q.push_back(std::move(cmd));
    submit(t);
}
static void enqueue(Command cmd) {
    if (!current().home) push(current(),std::move(cmd));
}
static void received(Tab& t, bool ok) {
    auto f=t.renderer->take();
    if (!ok || !f) { disconnected(t,L"The tab process stopped. Reload to reopen it."); return; }
    t.busy=false;
    bool pending=!t.queue.empty() && t.queue.front().op==Go;
    bool changed=false;
    if (!pending) {
        bool wasLoading=t.loading;
        t.history=f->header.flags & 3;
        t.loading=(f->header.flags & 4)!=0;
        if (wasLoading!=t.loading) repaintBar();
        if (t.sent==Go || t.sent==Reload || !f->error.empty() || !f->pixels.empty()) {
            changed = t.error!=f->error;
            t.error=f->error;
        }
        bool isNew=!f->url.empty() && t.url!=f->url;
        if (isNew) {
            t.url=f->url;
            if (&t==&current() && !t.home && GetFocus()!=address) SetWindowTextW(address,t.url.c_str());
        }
        wstring title=f->title.empty() ? t.url : f->title;
        if (title!=t.title) {
            t.title=title;
            if (&t==&current()) setTitle();
            repaintBar();
        }
        if (isNew && f->pixels.empty()) { t.frame.reset(); changed=true; }
        if (!f->pixels.empty()) { t.frame=std::move(f); changed=true; }
        if (&t==&current() && !t.home && changed) repaint();
    }
    t.nextTick=GetTickCount64()+((&t==&current() && !t.home) ? (changed || t.loading ? 23 : 80) : 600);
    submit(t);
}
static void tick() {
    ULONGLONG now=GetTickCount64();
    for (auto& p:tabs) {
        auto& t=*p;
        if (t.busy && now-t.began>45000) {
            disconnected(t,L"This page stopped responding.");
        } else if (t.renderer && !t.busy && now>=t.nextTick) {
            if (t.queue.empty()) push(t,{Tick});
            else submit(t);
        }
    }
    if (std::any_of(tabs.begin(),tabs.end(),[](auto& t){return t->loading;})) repaintBar();
}
static void showTab(int index, bool select=false) {
    active=index;
    auto& t=current();
    SetWindowTextW(address,t.home ? L"" : t.url.c_str());
    SetWindowTextW(search,t.home ? t.draft.c_str() : L"");
    setTitle();
    layout();
    if (select) focus(address);
    else SetFocus(t.home ? search : window);
    t.nextTick=0;
    hot=None;
    repaint();
}
static void remember() {
    if (!tabs.empty() && current().home) current().draft=value(search);
}
static void newTab() {
    remember();
    if (tabs.size()>=999) return;
    tabs.push_back(std::make_unique<Tab>());
    showTab(int(tabs.size())-1,true);
}
static void closeTab(int index) {
    if (index<0 || index>=int(tabs.size())) return;
    if (tabs.size()==1) { DestroyWindow(window); return; }
    if (!tabs[index]->url.empty()) lastClosed=tabs[index]->url;
    remember();
    tabs.erase(tabs.begin()+index);
    showTab(min(active-(index<active),int(tabs.size())-1));
}
static wstring destination(wstring s) {
    auto firstChar=s.find_first_not_of(L" \r\n\t");
    if (firstChar==wstring::npos) return {};
    s=s.substr(firstChar,s.find_last_not_of(L" \r\n\t")-firstChar+1);
    if (!_wcsnicmp(s.c_str(),L"https://",8) || !_wcsnicmp(s.c_str(),L"http://",7)) return s;
    if (s.find(L"://")!=wstring::npos || s.starts_with(L"\\\\") ||
        (s.size()>2 && s[1]==L':' && (s[2]==L'\\' || s[2]==L'/')) ||
        !_wcsnicmp(s.c_str(),L"file:",5) || !_wcsnicmp(s.c_str(),L"data:",5) ||
        !_wcsnicmp(s.c_str(),L"javascript:",11)) {
        MessageBoxW(window,L"Enter an HTTP or HTTPS address.",L"Unsupported address",MB_OK|MB_ICONINFORMATION);
        return {};
    }
    if (s.find_first_of(L" \r\n\t")==wstring::npos && s.find(L"://")==wstring::npos) {
        if (s.starts_with(L"localhost") || s.starts_with(L"127.") || s.starts_with(L"[::1]"))
            return L"http://"+s;
        if (s.find(L'.')!=wstring::npos) return L"https://"+s;
    }
    wstring result=L"https://html.duckduckgo.com/html/?q=";
    const wchar_t hex[]=L"0123456789ABCDEF";
    for (unsigned char c : utf8(s)) {
        if (isalnum(c) || c=='-' || c=='.' || c=='_' || c=='~') result+=wchar_t(c);
        else { result+=L'%'; result+=hex[c>>4]; result+=hex[c&15]; }
    }
    return result;
}
static void navigate(wstring url) {
    if (url.empty()) { focus(address); return; }
    auto& t=current();
    if (t.loading && t.busy) disconnected(t,L"");
    t.home=false;
    t.history=0;
    t.error.clear();
    t.draft.clear();
    t.frame.reset();
    t.url=t.title=url;
    t.loading=true;
    showTab(active);
    if (!t.renderer) {
        t.renderer=std::make_unique<Renderer>();
        t.id=++nextId;
        if (!t.renderer->start(window,t.id)) {
            disconnected(t,L"Windows could not start the renderer.");
            return;
        }
    }
    push(t,{Go,url});
}
static void reload() {
    auto& t=current();
    if (t.home) return;
    if (!t.renderer || !t.error.empty()) { navigate(t.url); return; }
    t.loading=true;
    enqueue({Reload});
}
static void zoom(int step) {
    auto& t=current();
    t.zoom=step ? std::clamp(t.zoom+step,50,250) : 100;
    enqueue({Tick});
}
static void selectTab(int to) {
    remember();
    showTab((to+int(tabs.size()))%int(tabs.size()));
}
static void menu() {
    auto& t=current();
    HMENU m=CreatePopupMenu();
    AppendMenuW(m,MF_STRING,New,L"New tab\tCtrl+T");
    AppendMenuW(m,MF_STRING,TabClose+active,L"Close tab\tCtrl+W");
    AppendMenuW(m,MF_SEPARATOR,0,nullptr);
    AppendMenuW(m,MF_STRING,20,L"Zoom in\tCtrl++");
    AppendMenuW(m,MF_STRING,21,L"Zoom out\tCtrl+−");
    AppendMenuW(m,MF_STRING,22,(L"Reset zoom ("+std::to_wstring(t.zoom)+L"%)\tCtrl+0").c_str());
    AppendMenuW(m,MF_SEPARATOR,0,nullptr);
    for (size_t i=0;i<tabs.size();++i) {
        wstring title=tabs[i]->home ? L"New tab" : tabs[i]->title.substr(0,56);
        std::replace(title.begin(),title.end(),L'&',L' ');
        AppendMenuW(m,MF_STRING | (int(i)==active ? MF_CHECKED : 0),TabBody+i,title.c_str());
    }
    AppendMenuW(m,MF_SEPARATOR,0,nullptr);
    AppendMenuW(m,MF_STRING,23,L"About Blood Browser");
    POINT pt{width-px(10),px(bar-4)};
    ClientToScreen(window,&pt);
    TrackPopupMenu(m,TPM_RIGHTALIGN | TPM_TOPALIGN,pt.x,pt.y,0,window,nullptr);
    DestroyMenu(m);
}
static void perform(int id) {
    auto& t=current();
    switch(id) {
    case Prev:
        if (t.home) return;
        if (t.history & 1) { SetFocus(window); enqueue({Back}); }
        else { t.home=true; showTab(active); }
        break;
    case Next:
        if (t.home && !t.url.empty()) { t.home=false; showTab(active); }
        else if (t.history & 2) { SetFocus(window); enqueue({Forward}); }
        break;
    case Refresh:
        if (t.loading) disconnected(t,L"Loading stopped.");
        else reload();
        break;
    case Retry: reload(); break;
    case Home: t.home=true; showTab(active); break;
    case New: newTab(); break;
    case Enter: navigate(destination(value(address))); break;
    case SearchGo: navigate(destination(value(search))); break;
    case Address: focus(address); break;
    case Search: focus(search); break;
    case Minimize: ShowWindow(window,SW_MINIMIZE); break;
    case Maximize: ShowWindow(window,IsZoomed(window) ? SW_RESTORE : SW_MAXIMIZE); break;
    case Close: DestroyWindow(window); break;
    case Menu: menu(); break;
    case 20: zoom(10); break;
    case 21: zoom(-10); break;
    case 22: zoom(0); break;
    case 23:
        MessageBoxW(window,L"Blood Browser for Windows\n\nThis pre-alpha build uses the Blood engine. "
            L"Use trusted sites only. Tabs are separate processes, without a security sandbox.\n\n"
            L"Search provider: DuckDuckGo\nCtrl+L   Address bar\nCtrl+Tab   Next tab\nCtrl+Shift+T   Reopen last address",
            L"About Blood Browser",MB_OK|MB_ICONINFORMATION);
        break;
    default:
        if (id>=TabClose) closeTab(id-TabClose);
        else if (id>=TabBody && id<TabBody+int(tabs.size())) selectTab(id-TabBody);
        else if (id>=Site && id<Site+4) navigate(sites[id-Site].url);
    }
}
static bool down(int key) { return (GetKeyState(key)&0x8000)!=0; }
static bool shortcut(WPARAM key) {
    auto& t=current();
    bool shift=down(VK_SHIFT), ctrl=down(VK_CONTROL);
    if (ctrl) {
        switch(key) {
        case 'L': focus(address); return true;
        case 'T':
            newTab();
            if (shift && !lastClosed.empty()) navigate(std::exchange(lastClosed,{}));
            return true;
        case 'W': closeTab(active); return true;
        case 'R': reload(); return true;
        case VK_TAB: selectTab(active+(shift?-1:1)); return true;
        case VK_ADD: case VK_OEM_PLUS: zoom(10); return true;
        case VK_SUBTRACT: case VK_OEM_MINUS: zoom(-10); return true;
        case '0': zoom(0); return true;
        }
        if (key>='1' && key<='9') {
            if (key=='9') selectTab(int(tabs.size())-1);
            else if (int(key-'1')<int(tabs.size())) selectTab(int(key-'1'));
            return true;
        }
    }
    if (down(VK_MENU)) {
        if (key==VK_LEFT || key==VK_RIGHT || key==VK_HOME || key=='D') {
            perform(key==VK_LEFT ? Prev : key==VK_RIGHT ? Next : key=='D' ? Address : Home);
            return true;
        }
        return false;
    }
    if (key==VK_F5) { reload(); return true; }
    if (key==VK_F6) { focus(address); return true; }
    auto edit=GetFocus();
    if (edit==address || edit==search) {
        if (key==VK_RETURN) { perform(edit==address ? Enter : SearchGo); return true; }
        if (key==VK_ESCAPE) {
            SetWindowTextW(address,t.home ? L"" : t.url.c_str());
            SetFocus(window);
            return true;
        }
        if (key==VK_TAB) { SetFocus(edit==address && t.home ? search : window); return true; }
        if (ctrl && key=='A') { focus(edit); return true; }
        return false;
    }
    if (t.home) {
        if (key==VK_TAB) { focus(search); return true; }
        if (!ctrl && key>=VK_SPACE && key<=VK_OEM_102) SetFocus(search);
        return false;
    }
    if (ctrl && key=='V') {
        if (OpenClipboard(window)) {
            auto h=GetClipboardData(CF_UNICODETEXT);
            if (auto data=static_cast<const wchar_t*>(GlobalLock(h))) {
                enqueue({Paste,wstring(data,wcsnlen(data,200000))});
                GlobalUnlock(h);
            }
            CloseClipboard();
        }
        return true;
    }
    wstring name;
    switch (key) {
    case VK_RETURN: name=L"Enter"; break;
    case VK_BACK: name=L"Backspace"; break;
    case VK_DELETE: name=L"Delete"; break;
    case VK_TAB: name=L"Tab"; break;
    case VK_LEFT: name=L"ArrowLeft"; break;
    case VK_RIGHT: name=L"ArrowRight"; break;
    case VK_UP: name=L"ArrowUp"; break;
    case VK_DOWN: name=L"ArrowDown"; break;
    case VK_HOME: name=L"Home"; break;
    case VK_END: name=L"End"; break;
    case VK_PRIOR: name=L"PageUp"; break;
    case VK_NEXT: name=L"PageDown"; break;
    case VK_ESCAPE: name=L"Escape"; break;
    default: if (ctrl && key>='A' && key<='Z') name=wchar_t(key+32); else return false;
    }
    if (shift) name=L"Shift+"+name;
    if (ctrl) name=L"Control+"+name;
    enqueue({Key,name});
    return true;
}

static LRESULT CALLBACK procedure(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    int x=GET_X_LPARAM(lp), y=GET_Y_LPARAM(lp);
    switch(msg) {
    case WM_NCCALCSIZE:
        if (wp) {
            RECT& r=reinterpret_cast<NCCALCSIZE_PARAMS*>(lp)->rgrc[0];
            if (IsZoomed(hwnd)) {
                MONITORINFO m{};
                m.cbSize=sizeof(m);
                GetMonitorInfoW(MonitorFromWindow(hwnd,MONITOR_DEFAULTTONEAREST),&m);
                r=m.rcWork;
            }
            return 0;
        }
        break;
    case WM_NCHITTEST: {
        POINT pt{x,y};
        ScreenToClient(hwnd,&pt);
        int edge=px(5);
        if (!IsZoomed(hwnd)) {
            bool l=pt.x<edge,r=pt.x>=width-edge;
            if (pt.y<edge) return l ? HTTOPLEFT : r ? HTTOPRIGHT : HTTOP;
            if (pt.y>=height-edge) return l ? HTBOTTOMLEFT : r ? HTBOTTOMRIGHT : HTBOTTOM;
            if (l || r) return l ? HTLEFT : HTRIGHT;
        }
        if (pt.y<px(42) && !hit(pt.x,pt.y)) return HTCAPTION;
        return HTCLIENT;
    }
    case WM_GETMINMAXINFO:
        reinterpret_cast<MINMAXINFO*>(lp)->ptMinTrackSize={px(510),px(410)};
        return 0;
    case WM_CREATE: {
        window=hwnd;
        dpi=GetDpiForWindow(hwnd);
        auto makeEdit=[&](const wchar_t* name,const wchar_t* cue, int id) {
            HWND edit=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|WS_VISIBLE|ES_AUTOHSCROLL|WS_TABSTOP,
                0,0,0,0,hwnd,reinterpret_cast<HMENU>(INT_PTR(id)),GetModuleHandleW(nullptr),nullptr);
            SendMessageW(edit,EM_SETCUEBANNER,TRUE,reinterpret_cast<LPARAM>(cue));
            SendMessageW(edit,EM_SETLIMITTEXT,65535,0);
            SetPropW(edit,L"AccessibleName",const_cast<wchar_t*>(name));
            return edit;
        };
        address=makeEdit(L"Address bar",L"Search or enter address",101);
        search=makeEdit(L"Search",L"Search the web or enter a URL",102);
        if (!address || !search) return -1;
        fonts();
        RECT rect;
        GetClientRect(hwnd,&rect);
        width=rect.right;
        height=rect.bottom;
        newTab();
        SetTimer(hwnd,1,20,nullptr);
        return 0;
    }
    case WM_DPICHANGED: {
        dpi=LOWORD(wp);
        fonts();
        auto r=reinterpret_cast<RECT*>(lp);
        SetWindowPos(hwnd,nullptr,r->left,r->top,r->right-r->left,r->bottom-r->top,SWP_NOZORDER|SWP_NOACTIVATE);
        layout();
        return 0;
    }
    case WM_SIZE:
        if (wp!=SIZE_MINIMIZED && !tabs.empty()) {
            width=LOWORD(lp); height=HIWORD(lp);
            layout();
            current().nextTick=0;
        }
        return 0;
    case WM_CTLCOLOREDIT:
        if (reinterpret_cast<HWND>(lp)==address && GetFocus()!=address) {
            SetBkColor(reinterpret_cast<HDC>(wp),RGB(243,244,246));
            return reinterpret_cast<LRESULT>(grey);
        }
        SetBkColor(reinterpret_cast<HDC>(wp),RGB(255,255,255));
        return reinterpret_cast<LRESULT>(white);
    case WM_COMMAND:
        if (lp) {
            if (HIWORD(wp)==EN_SETFOCUS || HIWORD(wp)==EN_KILLFOCUS) {
                if (HIWORD(wp)==EN_KILLFOCUS && reinterpret_cast<HWND>(lp)==address &&
                    !tabs.empty() && !current().home) SetWindowTextW(address,current().url.c_str());
                InvalidateRect(reinterpret_cast<HWND>(lp),nullptr,TRUE);
                repaint();
            }
        } else if (!tabs.empty()) perform(LOWORD(wp));
        return 0;
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: if (!tabs.empty()) { paint(); return 0; } break;
    case WM_TIMER: if (!tabs.empty()) tick(); return 0;
    case ReplyReady:
        for (auto& t:tabs) if (t->id==wp && t->renderer) { received(*t,lp!=0); break; }
        return 0;
    case WM_MOUSEMOVE: {
        TRACKMOUSEEVENT track{sizeof(track),TME_LEAVE,hwnd,0};
        TrackMouseEvent(&track);
        int id=hit(x,y);
        if (hot!=id) { hot=id; repaint(); }
        if (id>=Site && id<Site+4) SetCursor(LoadCursorW(nullptr,IDC_HAND));
        if (!id && y>=px(bar) && !current().home && current().error.empty())
            enqueue({Hover,{},x,y-px(bar)});
        return 0;
    }
    case WM_MOUSELEAVE: if (hot) { hot=0; repaint(); } return 0;
    case WM_LBUTTONDOWN:
        if (int id=hit(x,y)) perform(id);
        else {
            SetFocus(window);
            if (y>=px(bar) && current().error.empty()) enqueue({Click,{},x,y-px(bar)});
        }
        return 0;
    case WM_MBUTTONUP: {
        int id=hit(x,y);
        if (id>=TabBody) closeTab(id%1000);
        return 0;
    }
    case WM_XBUTTONUP:
        perform(GET_XBUTTON_WPARAM(wp)==XBUTTON1 ? Prev : Next);
        return TRUE;
    case WM_MOUSEWHEEL: {
        POINT pt{x,y}; ScreenToClient(hwnd,&pt);
        int delta=GET_WHEEL_DELTA_WPARAM(wp);
        if (pt.y<px(42)) selectTab(active+(delta<0?1:-1));
        else if (wp&MK_CONTROL) zoom(delta>0 ? 10 : -10);
        else if (pt.y>=px(bar)) enqueue({Wheel,{},pt.x,pt.y-px(bar),-delta});
        return 0;
    }
    case WM_CHAR:
        if (IS_HIGH_SURROGATE(wp)) { highSurrogate=wchar_t(wp); return 0; }
        if (wp>=32 && wp!=127) {
            wstring s;
            if (IS_LOW_SURROGATE(wp) && highSurrogate) s+=highSurrogate;
            s+=wchar_t(wp);
            if (current().home) {
                focus(search);
                SendMessageW(search,EM_REPLACESEL,TRUE,reinterpret_cast<LPARAM>(s.c_str()));
            } else enqueue({Key,s});
        }
        highSurrogate=0;
        return 0;
    case WM_DESTROY:
        KillTimer(hwnd,1);
        tabs.clear();
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd,msg,wp,lp);
}

// Exercise the real window and two live child processes without showing the
// window or sending input to the desktop. No network or profile is needed.
static int checkDesktop() {
    auto drawCheck = []() {
        HDC surface = GetDC(window);
        HDC dc = CreateCompatibleDC(surface);
        HBITMAP bitmap = CreateCompatibleBitmap(surface,width,height);
        auto old = SelectObject(dc,bitmap);
        draw(dc,true);
        COLORREF pixel = GetPixel(dc,width/2,height-px(20));
        SelectObject(dc,old);
        DeleteObject(bitmap);
        DeleteDC(dc);
        ReleaseDC(window,surface);
        return pixel;
    };
    auto ready = [](const wchar_t* title) {
        ULONGLONG end = GetTickCount64() + 15000;
        while (GetTickCount64() < end) {
            auto& t = current();
            if (!t.error.empty()) return false;
            if (t.frame && t.title == title && !t.busy && t.queue.empty()) return true;
            MSG m;
            if (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) {
                if (m.message == WM_QUIT) return false;
                DispatchMessageW(&m);
            } else MsgWaitForMultipleObjects(0, nullptr, FALSE, 100, QS_ALLINPUT);
        }
        return false;
    };
    if (!icon || !largeIcon || drawCheck()!=RGB(255,255,255) || hit(px(200),px(64))!=Address) return 9;
    SetWindowTextW(address,L"example.com/path");
    if (destination(value(address))!=L"https://example.com/path") return 10;
    navigate(L"data:text/html,%3Ctitle%3EFirst%3C/title%3E%3Cbody%20style%3D%22background%3A%2317634d%22%3E"
             L"%3Cinput%20oninput%3D%22document.title%3Dthis.value%22%3E");
    if (!ready(L"First") || drawCheck()!=RGB(23,99,77)) return 11;
    auto original = current().id;
    auto url = current().url;
    enqueue({Click,{},px(40),px(18)});
    enqueue({Key,L"A"});
    if (!ready(L"A")) return 12;
    perform(hit(px(48+slots*tabWidth+16),px(23)));
    if (!current().home || !value(address).empty() || tabs.size()!=2) return 13;
    navigate(L"data:text/html,%3Ctitle%3ESecond%3C/title%3E");
    if (!ready(L"Second") || current().id==original) return 14;
    drawCheck();
    perform(hit(px(60),px(23)));
    if (current().id!=original || value(address)!=url) return 15;
    enqueue({Key,L"b"});
    if (!ready(L"Ab")) return 16;
    drawCheck();
    perform(hit(px(42+2*tabWidth-21),px(23)));
    if (tabs.size()!=1 || current().id!=original) return 17;
    perform(Home);
    if (!current().home || !value(address).empty()) return 18;
    perform(Next);
    if (current().home || value(address)!=url || current().title!=L"Ab") return 19;
    return 0;
}

extern "C" int blood_windows_desktop() {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    GdiplusStartupInput init;
    ULONG_PTR token;
    if (GdiplusStartup(&token,&init,nullptr)!=Ok) return 1;
    INITCOMMONCONTROLSEX common{sizeof(common),ICC_STANDARD_CLASSES};
    InitCommonControlsEx(&common);
    HINSTANCE instance=GetModuleHandleW(nullptr);
    icon=static_cast<HICON>(LoadImageW(instance,MAKEINTRESOURCEW(1),IMAGE_ICON,32,32,LR_DEFAULTCOLOR));
    largeIcon=static_cast<HICON>(LoadImageW(instance,MAKEINTRESOURCEW(1),IMAGE_ICON,128,128,LR_DEFAULTCOLOR));
    WNDCLASSW wc{};
    wc.hInstance=instance;
    wc.lpfnWndProc=procedure;
    wc.hCursor=LoadCursorW(nullptr,IDC_ARROW);
    wc.hIcon=icon;
    wc.lpszClassName=L"BloodDesktop";
    if (!RegisterClassW(&wc)) return 1;
    dpi=GetDpiForSystem();
    RECT work;
    SystemParametersInfoW(SPI_GETWORKAREA,0,&work,0);
    int w=min(px(1160),int(work.right-work.left)-px(42));
    int h=min(px(780),int(work.bottom-work.top)-px(42));
    HWND hwnd=CreateWindowExW(0,wc.lpszClassName,L"Blood Browser",
            WS_POPUP|WS_THICKFRAME|WS_SYSMENU|WS_MINIMIZEBOX|WS_MAXIMIZEBOX|WS_CLIPCHILDREN,
            (work.left+work.right-w)/2,(work.top+work.bottom-h)/2,w,h,nullptr,nullptr,instance,nullptr);
    if (!hwnd) return 1;
    MARGINS margins{0,0,1,0};
    DwmExtendFrameIntoClientArea(hwnd,&margins);
    SetWindowPos(hwnd,nullptr,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_FRAMECHANGED);
    int argc=0;
    auto args=CommandLineToArgvW(GetCommandLineW(),&argc);
    int result=0;
    if (args && argc==2 && !wcscmp(args[1],L"--check-desktop")) {
        result=checkDesktop();
        DestroyWindow(hwnd);
    } else {
        ShowWindow(hwnd,SW_SHOWNORMAL);
        UpdateWindow(hwnd);
        focus(address);
        if (args && argc>1) navigate(destination(args[1]));
    }
    LocalFree(args);
    MSG msg;
    while (GetMessageW(&msg,nullptr,0,0)>0) {
        if ((msg.message==WM_KEYDOWN || msg.message==WM_SYSKEYDOWN) && !tabs.empty() && shortcut(msg.wParam)) continue;
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    DeleteObject(addressFont);
    DeleteObject(searchFont);
    DeleteObject(white);
    DeleteObject(grey);
    DestroyIcon(icon);
    DestroyIcon(largeIcon);
    GdiplusShutdown(token);
    return result;
}
} // namespace desktop
