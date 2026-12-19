// Eliune for Windows. A single portable executable with a complete HTML resource.
// Cache only the app shell at a stable URL. All user files stay in the browser.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <strsafe.h>
#include <string.h>

static int error_message(PCWSTR text) {
    MessageBoxW(NULL, text, L"Eliune", MB_ICONERROR | MB_OK);
    return 1;
}

static BOOL ensure_dir(WCHAR path[MAX_PATH], PCWSTR name) {
    if (!PathAppendW(path, name)) return FALSE;
    if (CreateDirectoryW(path, NULL)) return TRUE;
    if (GetLastError() != ERROR_ALREADY_EXISTS) return FALSE;
    DWORD attrs = GetFileAttributesW(path);
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) &&
           !(attrs & FILE_ATTRIBUTE_REPARSE_POINT);
}

static BOOL up_to_date(PCWSTR path, const BYTE *data, DWORD size) {
    HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL,
                           OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (f == INVALID_HANDLE_VALUE) return FALSE;
    LARGE_INTEGER length;
    BOOL matches = GetFileSizeEx(f, &length) && length.QuadPart == size;
    BYTE buf[16384];
    for (DWORD off = 0; matches && off < size; ) {
        DWORD n = 0, want = min(size - off, (DWORD)sizeof(buf));
        matches = ReadFile(f, buf, want, &n, NULL) && n == want && !memcmp(data + off, buf, n);
        off += n;
    }
    CloseHandle(f);
    return matches;
}

static BOOL app_file(HINSTANCE app, WCHAR path[MAX_PATH]) {
    HRSRC res = FindResourceW(app, MAKEINTRESOURCEW(101), RT_RCDATA);
    if (!res) return FALSE;
    DWORD size = SizeofResource(app, res);
    HGLOBAL resource = LoadResource(app, res);
    if (!size || !resource) return FALSE;
    const BYTE *data = (const BYTE *)LockResource(resource);
    WCHAR dir[MAX_PATH], temp[MAX_PATH];
    if (!data || FAILED(SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA | CSIDL_FLAG_CREATE,
            NULL, SHGFP_TYPE_CURRENT, dir)) || !ensure_dir(dir, L"Eliune") ||
            !ensure_dir(dir, L"app") || !PathCombineW(path, dir, L"Eliune.html")) return FALSE;
    if (up_to_date(path, data, size)) return TRUE;
    if (!GetTempFileNameW(dir, L"eli", 0, temp)) return FALSE;
    HANDLE f = CreateFileW(temp, GENERIC_WRITE, 0, NULL, TRUNCATE_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    DWORD written = 0;
    BOOL ok = f != INVALID_HANDLE_VALUE && WriteFile(f, data, size, &written, NULL) &&
              written == size && FlushFileBuffers(f);
    if (f != INVALID_HANDLE_VALUE) CloseHandle(f);
    if (ok) ok = MoveFileExW(temp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    if (!ok) DeleteFileW(temp);
    return ok || up_to_date(path, data, size);
}

static BOOL open_file(PCWSTR program, PCWSTR args) {
    SHELLEXECUTEINFOW request = {0};
    request.cbSize = sizeof(request);
    request.fMask = SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
    request.lpVerb = L"open";
    request.lpFile = program;
    request.lpParameters = args;
    request.nShow = SW_SHOWNORMAL;
    return ShellExecuteExW(&request);
}

static BOOL open_app(PCWSTR path) {
    // Use the installed browser as a window host. Do not start a web server,
    // create browser profiles, alter file associations or relax browser security.
    static const PCWSTR hosts[] = { L"Microsoft\\Edge\\Application\\msedge.exe",
                                    L"Google\\Chrome\\Application\\chrome.exe" };
    static const int folders[] = { CSIDL_PROGRAM_FILESX86, CSIDL_PROGRAM_FILES, CSIDL_LOCAL_APPDATA };
    WCHAR url[4096], args[4144];
    DWORD len = ARRAYSIZE(url);
    if (SUCCEEDED(UrlCreateFromPathW(path, url, &len, 0)) &&
        SUCCEEDED(StringCchPrintfW(args, ARRAYSIZE(args), L"--app=\"%ls\"", url))) {
        for (size_t i = 0; i < ARRAYSIZE(hosts); ++i) {
            for (size_t j = 0; j < ARRAYSIZE(folders); ++j) {
                WCHAR exe[MAX_PATH];
                if (SUCCEEDED(SHGetFolderPathW(NULL, folders[j], NULL, SHGFP_TYPE_CURRENT, exe)) &&
                    PathAppendW(exe, hosts[i]) && PathFileExistsW(exe) &&
                    open_file(exe, args)) return TRUE;
            }
        }
    }
    return open_file(path, NULL);
}

int WINAPI wWinMain(HINSTANCE app, HINSTANCE prev, PWSTR args, int show) {
    (void)prev; (void)args; (void)show;
    WCHAR path[MAX_PATH];
    HRESULT hr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    int result = 0;
    if (!app_file(app, path))
        result = error_message(L"无法准备离线应用。请检查用户目录的可用空间和写入权限。");
    else if (!open_app(path))
        result = error_message(L"无法打开浏览器。请用浏览器打开以下本地文件。\n\n"
                               L"%LOCALAPPDATA%\\Eliune\\app\\Eliune.html");
    if (SUCCEEDED(hr)) CoUninitialize();
    return result;
}
