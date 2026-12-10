# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
import sys
from PyInstaller.utils.hooks import collect_submodules

ROOT = Path.cwd()
WORKSPACE_ROOT = ROOT.parent
PY_DLLS = Path(sys.base_prefix) / "DLLs"
HIDDEN_IMPORTS = [
    "modelsync_agent",
    "database",
    "db",
    "services.agent_service",
    "services.log_service",
    "utils.file_attrs",
    "unicodedata",
    "stringprep",
    "encodings.idna",
    "select",
    "socket",
    "_socket",
]
HIDDEN_IMPORTS += collect_submodules("idna")
HIDDEN_IMPORTS += collect_submodules("requests")
HIDDEN_IMPORTS += collect_submodules("urllib3")
HIDDEN_IMPORTS += collect_submodules("charset_normalizer")
BINARIES = []
if (PY_DLLS / "select.pyd").exists():
    BINARIES.append((str(PY_DLLS / "select.pyd"), "."))

a = Analysis(
    [str(ROOT / "agent" / "unified_agent.py")],
    pathex=[str(ROOT), str(WORKSPACE_ROOT)],
    binaries=BINARIES,
    datas=[
        (str(WORKSPACE_ROOT / "assets" / "desktop_logo.ico"), "assets"),
        (str(WORKSPACE_ROOT / "02_unified_agent" / "working_files" / "agent-token.txt"), "."),
    ],
    hiddenimports=HIDDEN_IMPORTS,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="ENSModelSyncAgentSetup",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    icon=str(WORKSPACE_ROOT / "assets" / "desktop_logo.ico"),
)
