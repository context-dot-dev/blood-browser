"""Build the native Windows desktop executable with Blood and LLVM-MinGW."""
import argparse
import concurrent.futures
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = ROOT / "out"
VERSION = "0.0.21"
LLVM = "20261215"
HOST = "aarch64" if os.environ.get("PROCESSOR_ARCHITEW6432", os.environ.get(
    "PROCESSOR_ARCHITECTURE", "")).lower() == "arm64" else "x86_64"
TOOLCHAIN = f"llvm-mingw-{LLVM}-ucrt-{HOST}"
BIN = OUT / TOOLCHAIN / "bin"
BLOOD = OUT / "blood/bin/blood.exe"


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def get_tools():
    def unpack(url, dest, name, sha):
        archive = OUT / name
        if not archive.exists():
            print(f"Fetching {url}", flush=True)
            temp = archive.with_suffix(".part")
            urllib.request.urlretrieve(url, temp)
            temp.replace(archive)
        with archive.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != sha:
                raise SystemExit(f"SHA-256 mismatch for {archive}")
        with zipfile.ZipFile(archive) as f:
            f.extractall(dest)

    OUT.mkdir(exist_ok=True)
    if not BLOOD.exists():
        unpack(f"https://github.com/anomalyco/blood/releases/download/v{VERSION}/blood-{VERSION}-windows-x86_64.zip",
               OUT / "blood", "blood.zip", "14a9f40f751ad9c623b910f37febeb1b6077b25432b237b0650890751e27f664")
    if not (BIN / "clang.exe").exists():
        sha = {"aarch64": "229e7ee3a76c1a8a1814691508bbd1671976262f7b63b9c260aeac3bad047bc6",
               "x86_64": "3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797"}
        unpack(f"https://github.com/mstorsjo/llvm-mingw/releases/download/{LLVM}/{TOOLCHAIN}.zip",
               OUT, f"llvm-{HOST}.zip", sha[HOST])
    os.environ["PATH"] = str(BIN) + os.pathsep + os.environ["PATH"]
    os.environ["BLOOD_PKG_CACHE"] = str(OUT / "win-cache")
    os.environ["BLOOD_CC"] = str(BIN / "clang.exe")
    os.environ.setdefault("BLOOD_JOBS", "3")
    os.environ.setdefault("BLOOD_THREADS", "4")


def fetch():
    git = shutil.which("git.exe")
    if not git:
        raise SystemExit("Git for Windows is required to fetch locked dependencies")
    os.environ["DESKTOP_BUILD_GIT"] = git
    shim = OUT / "git-config.exe"
    run(BIN / "clang.exe", HERE / "git-config.c", "-municode", "-o", shim)
    os.environ["BLOOD_GIT"] = str(shim)
    run(BLOOD, "pkg", "fetch")


def compile_engine(ir, triple, jobs, opt):
    manifest = (ir / "MANIFEST.txt").read_text(encoding="utf-8").splitlines()
    if f"target: {triple}-pc-windows-msvc" not in manifest or "entry: desktop.main" not in manifest:
        raise SystemExit(f"Wrong IR target or entry in {ir}")
    obj = ir / "obj"
    obj.mkdir(exist_ok=True)
    units = []
    for line in manifest:
        if line.startswith("cflags: "):
            flags = line.split()[1:]
        if line.startswith("native-cflags: "):
            native = line.split()[1:]
        if line.startswith("native-src: "):
            units.append((line.split()[1], native))
        if re.match(r"^\d{4}-\S+\.ll \d", line):
            units.append((line.split()[0], flags))
    if not units:
        raise SystemExit("No Blood modules to compile")
    print(f"Compiling {len(units)} modules for {triple}", flush=True)

    def compile_unit(unit):
        name, options = unit
        path = obj / (name.replace("/", "-") + ".o")
        digest = hashlib.sha256(repr((options, opt, LLVM)).encode() + (ir / name).read_bytes()).hexdigest()
        stamp = path.with_suffix(".sha256")
        if not (path.exists() and stamp.exists() and stamp.read_text() == digest and name.endswith(".ll")):
            stamp.unlink(missing_ok=True)
            run(BIN / "clang.exe", "-c", *options, "-O" + opt, name, "-o", path, cwd=ir)
            stamp.write_text(digest)
        return path

    with concurrent.futures.ThreadPoolExecutor(jobs) as pool:
        objects = list(pool.map(compile_unit, units))
    (ir / "objects.rsp").write_text("\n".join(f'"{p.as_posix()}"' for p in objects), encoding="utf-8")


def link(ir, arch, triple):
    platform = ROOT / "packaging/windows"
    cc = BIN / f"{triple}-w64-mingw32-clang.exe"
    cxx = BIN / f"{triple}-w64-mingw32-clang++.exe"
    extras = []
    for src in ["roots.c", "fltused.c"] + (["stack-probe.S"] if arch == "x64" else []):
        dest = ir / (src + ".o")
        run(cc, "-O2", "-c", platform / src, "-o", dest)
        extras.append(dest)
    run(cxx, "-std=c++20", "-Wall", "-Wextra", "-O2", "-c", HERE / "browser.cpp", "-o", ir / "browser.o")
    version = re.search(r'pub const VERSION: str = "(\d+)\.(\d+)\.(\d+)"',
                        (ROOT / "pkg/app/main.blood").read_text(encoding="utf-8")).groups()
    run(BIN / f"{triple}-w64-mingw32-windres.exe", *[f"-D{k}={v}" for k, v in
        zip(("MAJOR", "MINOR", "PATCH"), version)], "-O", "res", "desktop.rc", ir / "desktop.res", cwd=HERE)
    exe = OUT / f"BloodBrowser-{arch}.exe"
    # desktop.res owns both the process manifest and version information.
    run(cxx, "-static", "-mwindows", "-s", "-Wl,--stack,16777216",
        "-o", exe, ir / "browser.o", *extras, "@" + str(ir / "objects.rsp"),
        ir / "desktop.res", "-lgdiplus", "-ldwmapi", "-lcomctl32",
        "-lsynchronization", "-lbcrypt", "-lws2_32", "-lcrypt32")
    print(exe, flush=True)
    package(exe)


def package(exe):
    files = ["LICENSE", "THIRD-PARTY.md", "UNICODE-LICENSE.txt", "pkg/fonts/OFL.txt",
             "pkg/avif/NOTICE", "pkg/webcrypto/LICENSE", "packaging/blood-notices.md"]
    notices = "".join(f"\n======== {name} ========\n\n" +
                      (ROOT / name).read_text(encoding="utf-8") for name in files)
    notices += "\n\n" + (BIN.parent / "LICENSE.TXT").read_text(encoding="utf-8")
    with zipfile.ZipFile(exe.with_suffix(".zip"), "w", zipfile.ZIP_DEFLATED) as z:
        z.write(exe, "BloodBrowser.exe")
        z.writestr("NOTICES.txt", notices)
        z.write(HERE / "README.md", "README.md")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--arch", choices=["arm64", "x64", "both"], default="both")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--opt", choices=["0", "1", "2", "3"], default="1")
    ap.add_argument("--from-ir", action="store_true", help="Reuse existing Blood IR for native changes")
    ap.add_argument("--link-only", action="store_true", help="Rebuild just the C++ shell and link")
    args = ap.parse_args()
    if sys.platform != "win32":
        ap.error("Run this build on Windows")
    get_tools()
    if not args.from_ir and not args.link_only:
        fetch()
    for arch in (["arm64", "x64"] if args.arch == "both" else [args.arch]):
        triple = "aarch64" if arch == "arm64" else "x86_64"
        ir = OUT / f"desktop-{arch}"
        if not args.from_ir and not args.link_only:
            run(BLOOD, "build", "desktop.main", "--emit-ir", "--target", f"{triple}-pc-windows-msvc",
                "-o", ir.relative_to(ROOT))
        if not args.link_only:
            compile_engine(ir, triple, args.jobs, args.opt)
        link(ir, arch, triple)


if __name__ == "__main__":
    main()
