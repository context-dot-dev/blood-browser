# Windows x64 CLI

Download `blood-browser-windows-x64.exe` and `SHA256SUMS` from the same GitHub release. The experimental executable is unsigned and requires an x86-64-v3 CPU, including AVX2. In PowerShell, check the hash before running it.

```powershell
$exe = 'blood-browser-windows-x64.exe'
$hash = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
if (-not ((Get-Content SHA256SUMS) -contains "$hash  $exe")) { throw 'Unexpected executable hash' }
.\blood-browser-windows-x64.exe text --html '<h1>Hello</h1>'
.\blood-browser-windows-x64.exe html example.com
```

Releases containing the Windows npm package also work with `npx -y @context-dot-dev/blood-browser html example.com`. Leave optional dependencies enabled. Node and the launcher resolve a matching `@context-dot-dev/blood-browser-win32-x64` package locally.

## Scope

Page commands include HTML, text, Markdown, JavaScript evaluation, screenshots and PDFs. Multiple URLs run sequentially. Each invocation shares a process, so a crash ends the batch. Only open trusted pages. The service, agent, saved scripts, MCP, CDP and WebDriver still need Unix worker support. Windows uses the system DNS resolver. A slow DNS lookup can block the I/O thread.

## Build and test

The Programs workflow cross-compiles on Ubuntu and runs the resulting file on Windows Server 2025. Select `windows_only` in the manual workflow to check this path without publishing. The full release also checks the exact version and SHA-256 of each platform file.

To reproduce the release build from a Linux x64 checkout with the pinned Blood toolchain, Clang, LLD and MinGW-w64 installed, run

```sh
blood pkg fetch
mkdir -p out/win-ir
blood build app.main --emit-ir --target x86_64-pc-windows-msvc -o out/win-ir
packaging/windows/build-x64.sh out/win-ir out/blood-browser-windows-x64.exe
```

Run `node packaging/npm/test/windows.mjs` for the quick packaging test on any host. It uses a synthetic PE header and checks package selection and invalid inputs. The release workflow runs the browser smoke suite on Windows, installs the two tarballs offline and checks the executable bytes, CLI output and exit status.

## Publishing

Before merging, register the Windows npm package under the project's scope and configure its npm trusted publisher for `context-dot-dev/blood-browser`, workflow `publish.yml`, environment `npm`. Enable direct `npm publish` and [validate the trusted publisher](https://docs.npmjs.com/trusted-publishers/) with the first successful release within two days of setup. Use the same arrangement as the other platform packages. If registration needs an initial version, use a separate prerelease outside the stable version sequence. The workflow has no long-lived npm token.

After CI passes on main, Publish attaches the verified executable and checksum to the GitHub release. The npm job publishes the Windows package first and verifies each platform's integrity before uploading the launcher. A failed Windows publication stops the npm job. Correct the registry configuration and rerun the workflow at the same commit to reuse the released files. Never replace a published version with different bytes.
