#!/usr/bin/env python3
"""Trims unused GUI, gaming, media, browser, and large non-essential dylibs
from a bundled 64-bit Wine runtime used by ZKDesk's headless COM worker.
"""

import re
import sys
from pathlib import Path

SKIP_DYLIB_PREFIXES = (
    "libicu",
    "libMoltenVK",
    "libSDL2",
    "libxml2",
    "libxslt",
    "libexslt",
    "libpcap",
)

X64_PRUNE_PATTERNS = (
    "light.msstyles",
    "winedbg.exe",
    "winecfg.exe",
    "wordpad.exe",
    "notepad.exe",
    "iexplore.exe",
    "regedit.exe",
    "taskmgr.exe",
    "oleview.exe",
    "winhlp32.exe",
    "hh.exe",
    "write.exe",
    "clock.exe",
    "winemine.exe",
    "progman.exe",
    "wined3d.dll",
    "d3d*.dll",
    "dxgi.dll",
    "d2d1.dll",
    "dwrite.dll",
    "opengl32.dll",
    "glu32.dll",
    "vulkan*.dll",
    "winevulkan.dll",
    "dinput*.dll",
    "dsound.dll",
    "xaudio*.dll",
    "xinput*.dll",
    "x3daudio*.dll",
    "xactengine*.dll",
    "xapofx*.dll",
    "mf*.dll",
    "evr.dll",
    "quartz.dll",
    "qcap.dll",
    "qedit.dll",
    "qdvd.dll",
    "qasf.dll",
    "wmadmod.dll",
    "wmvdecod.dll",
    "winegstreamer.dll",
    "winedmo.dll",
    "mp3dmod.dll",
    "mshtml.*",
    "jscript.dll",
    "vbscript.dll",
    "ieframe.dll",
    "ieproxy.dll",
    "mshta.exe",
    "msxml*.dll",
    "msi.dll",
    "msimtf.dll",
    "msdmo.dll",
    "msvideo*.dll",
    "avicap32.dll",
    "avifil32.dll",
    "amstream.dll",
    "devenum.dll",
    "dmusic.dll",
    "dmband.dll",
    "dmcompos.dll",
    "dmime.dll",
    "dmloader.dll",
    "dmscript.dll",
    "dmstyle.dll",
    "dmsynth.dll",
    "dplay*.dll",
    "dpnet.dll",
    "dpnhpast.dll",
    "dpvoice.dll",
    "dpwsockx.dll",
    "ddraw*.dll",
    "dshow*.dll",
    "msvcp60.dll",
    "msvcp70.dll",
    "msvcp71.dll",
    "msvcp80.dll",
    "msvcp90.dll",
    "msvcr70.dll",
    "msvcr71.dll",
    "msvcr80.dll",
    "msvcr90.dll",
    "msvcirt.dll",
    "*.cpl",
    "*.scr",
    "gdiplus.dll",
    "cryptui.dll",
    "openal32.dll",
    "opencl.dll",
    "wmp.dll",
    "wmphoto.dll",
    "wmvcore.dll",
    "riched20.dll",
    "riched32.dll",
    "msftedit.dll",
)

# Direct Win32 DLL imports of ZKTeco 64-bit SDK + zk_worker.exe (never delete).
SDK_REQUIRED = {
    "advapi32.dll",
    "comdlg32.dll",
    "crypt32.dll",
    "gdi32.dll",
    "iphlpapi.dll",
    "kernel32.dll",
    "ole32.dll",
    "oleacc.dll",
    "oleaut32.dll",
    "setupapi.dll",
    "shell32.dll",
    "shlwapi.dll",
    "user32.dll",
    "winspool.drv",
    "ws2_32.dll",
    "wsock32.dll",
}

# Safe to prune even when mentioned in wine.inf (non-essential GUI/browser/3D).
SAFE_DROP_IN_INF = {
    "light.msstyles",
    "winedbg.exe",
    "wined3d.dll",
    "opengl32.dll",
    "mshtml.dll",
    "mshtml.tlb",
    "jscript.dll",
    "vbscript.dll",
    "ieframe.dll",
    "winecfg.exe",
    "wordpad.exe",
    "notepad.exe",
    "iexplore.exe",
    "regedit.exe",
    "taskmgr.exe",
}


def trim_wine(wine_dir: Path) -> None:
    if not (wine_dir / "bin" / "wine").exists():
        raise SystemExit(f"Not a valid Wine root: {wine_dir}")

    inf_path = wine_dir / "share" / "wine" / "wine.inf"
    inf_refs: set[str] = set()
    if inf_path.is_file():
        text = inf_path.read_text(encoding="utf-8", errors="ignore").lower()
        inf_refs = set(
            re.findall(r"[a-z0-9_.-]+\.(?:dll|exe|drv|sys|cpl|ocx|tlb|acm|ax|msstyles)", text)
        )

    removed_files = 0
    removed_bytes = 0

    lib_dir = wine_dir / "lib"
    if lib_dir.is_dir():
        for pref in SKIP_DYLIB_PREFIXES:
            for f in lib_dir.glob(f"{pref}*"):
                if f.is_symlink() or f.is_file():
                    if not f.is_symlink():
                        removed_bytes += f.stat().st_size
                    f.unlink()
                    removed_files += 1

    x64_dir = wine_dir / "lib" / "wine" / "x86_64-windows"
    if x64_dir.is_dir():
        for pat in X64_PRUNE_PATTERNS:
            for f in x64_dir.glob(pat):
                nm = f.name.lower()
                if not f.is_file() or nm in SDK_REQUIRED:
                    continue
                if nm in inf_refs and nm not in SAFE_DROP_IN_INF:
                    continue
                removed_bytes += f.stat().st_size
                f.unlink()
                removed_files += 1

    print(
        f"Trimmed {removed_files} unused Wine files "
        f"({removed_bytes / 1024 / 1024:.1f} MB freed) in {wine_dir}"
    )


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: trim_wine.py <wine-dir>")
    trim_wine(Path(sys.argv[1]))
