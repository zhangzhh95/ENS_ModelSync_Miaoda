from __future__ import annotations

import argparse
import base64
import ctypes
import datetime as dt
import hashlib
import http.server
import json
import msvcrt
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
import winreg
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urljoin, urlparse
from socketserver import ThreadingMixIn

import requests


SOURCE_FILE = Path(__file__).resolve()
for candidate in (SOURCE_FILE.parent, *SOURCE_FILE.parents[:3]):
    text = str(candidate)
    if text not in sys.path:
        sys.path.append(text)


APP_NAME = "ENS Model Sync Unified Agent"
TASK_NAME = "ENS Model Sync Unified Agent"
RUN_KEY_NAME = "ENSModelSyncUnifiedAgent"
AGENT_VERSION = "2026.07.23.7"
AGENT_CAPABILITIES = [
    "model_folder_export",
    "project_config_export",
    "upload_rules_v2",
    "owner_bound_upload_v1",
    "browser_bridge_upload_v1",
    "native_folder_selection_v1",
    "browser_bridge_export_v1",
]
CLOUD_HEARTBEAT_CAPABILITIES = [
    "model_folder_export",
    "project_config_export",
    "upload_rules_v2",
    "owner_bound_upload_v1",
]
AGENT_LAST_ACTION_MAX_LENGTH = 128
DEFAULT_APP_URL = "https://ylhhztcaf3.aiforce.cloud/app/app_4kdhcp0vhyv59"
APP_BASE_PATH = "/app/app_4kdhcp0vhyv59"
LOCAL_API_HOST = "127.0.0.1"
LOCAL_API_PORT = 39645
INSTALL_ROOT = Path(
    os.environ.get("ENS_AGENT_INSTALL_ROOT")
    or (Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "ENSModelSyncAgent")
)
CONFIG_PATH = INSTALL_ROOT / "agent-config.json"
LOG_PATH = INSTALL_ROOT / "agent.log"
STOP_PATH = INSTALL_ROOT / "stop.flag"
LOCK_PATH = INSTALL_ROOT / "agent.lock"
WORKER_PID_PATH = INSTALL_ROOT / "worker.pid"
INSTALLED_EXE = INSTALL_ROOT / "ENSModelSyncAgent.exe"
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008
ERROR_ALREADY_EXISTS = 183
MUTEX_NAME = r"Global\ENSModelSyncUnifiedAgent"
LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_WRITE_LOCK = threading.Lock()


def bundled_agent_token() -> str:
    bundle_root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    try:
        return (bundle_root / "agent-token.txt").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def log(message: str, *, level: str = "INFO") -> None:
    try:
        with LOG_WRITE_LOCK:
            INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
            if LOG_PATH.exists() and LOG_PATH.stat().st_size >= LOG_MAX_BYTES:
                rotated = LOG_PATH.with_suffix(".log.1")
                rotated.unlink(missing_ok=True)
                os.replace(LOG_PATH, rotated)
            stamp = dt.datetime.now().isoformat(timespec="seconds")
            with LOG_PATH.open("a", encoding="utf-8") as handle:
                handle.write(f"{stamp} [{level}] {message}\n")
    except Exception:
        pass


def load_config() -> dict[str, Any]:
    if not CONFIG_PATH.exists():
        raise RuntimeError(f"Agent configuration is missing: {CONFIG_PATH}")
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def save_config(config: dict[str, Any]) -> None:
    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
    temp_path = CONFIG_PATH.with_suffix(".tmp")
    temp_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temp_path, CONFIG_PATH)


def default_config() -> dict[str, Any]:
    return {
        "app_base_url": DEFAULT_APP_URL,
        "agent_token": bundled_agent_token(),
        "agent_id": socket.gethostname(),
        "owner_user_id": "",
        "owner_name": "",
        "source_home_root": str(Path.home()),
        "source_public_root": "",
        "cloud_poll_seconds": 15,
        "cloud_poll_enabled": False,
        "legacy_backup_enabled": True,
        "legacy_backup_interval_seconds": 300,
    }


def normalize_base_url(value: str) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text:
        return text
    parsed = urlparse(text)
    if parsed.scheme and parsed.netloc:
        path = parsed.path.rstrip("/")
        if not path and parsed.netloc.lower() in {
            "ylhhztcaf3.aiforce.cloud",
            "ylhhztcaf3.feishuapp.com",
        }:
            path = APP_BASE_PATH
        return f"{parsed.scheme}://{parsed.netloc}{path}"
    return text


def resolve_source_url(base_url: str, source_url: str) -> str:
    source_url = str(source_url or "").strip()
    if not source_url or source_url.startswith(("http://", "https://", "file://")):
        return source_url
    if source_url.startswith("/"):
        parsed = urlparse(normalize_base_url(base_url))
        if parsed.scheme and parsed.netloc:
            return urljoin(f"{parsed.scheme}://{parsed.netloc}/", source_url.lstrip("/"))
    return urljoin(normalize_base_url(base_url) + "/", source_url)


def format_heartbeat_action(action: str) -> str:
    action_text = str(action or "idle").strip() or "idle"
    suffix = f";v={AGENT_VERSION};caps={','.join(CLOUD_HEARTBEAT_CAPABILITIES)}"
    available = max(0, AGENT_LAST_ACTION_MAX_LENGTH - len(suffix))
    return f"{action_text[:available]}{suffix}"[-AGENT_LAST_ACTION_MAX_LENGTH:]


def parse_json_value(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(str(value or ""))
    except Exception:
        return {}


def write_project_config_files(target_path: str, files: list[dict[str, Any]]) -> dict[str, Any]:
    target_root = Path(str(target_path or "").strip())
    if not str(target_root):
        raise RuntimeError("targetPath is required")
    if not target_root.exists() or not target_root.is_dir():
        raise RuntimeError(f"target folder does not exist: {target_root}")
    written: list[str] = []
    for file_item in files:
        file_name = str(file_item.get("fileName") or "").strip()
        content = str(file_item.get("contentBase64") or "").strip()
        if not file_name or "/" in file_name or "\\" in file_name or not file_name.lower().endswith(".xlsx"):
            raise RuntimeError(f"invalid project config filename: {file_name}")
        target_file = target_root / file_name
        temp_file = target_file.with_name(f".{target_file.name}.{os.getpid()}.part")
        temp_file.write_bytes(base64.b64decode(content))
        os.replace(temp_file, target_file)
        written.append(str(target_file))
    return {"ok": True, "count": len(written), "files": written}


def row_value(row: dict[str, Any], snake: str, camel: str | None = None, default: Any = None) -> Any:
    if snake in row:
        return row[snake]
    if camel and camel in row:
        return row[camel]
    return default


def first_text(*values: Any) -> str:
    for value in values:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def markdown_cell(value: Any) -> str:
    text = str(value if value is not None else "").replace("\r", " ").replace("\n", " ").strip()
    return text.replace("|", "\\|")


def display_model_version(value: Any) -> str:
    try:
        sequence = int(value)
    except (TypeError, ValueError):
        return ""
    if sequence < 1:
        return ""
    return f"{((sequence - 1) // 10) + 1}.{(sequence - 1) % 10}"


def format_size(value: Any) -> str:
    try:
        size = int(value or 0)
    except Exception:
        return ""
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    if size < 1024 * 1024 * 1024:
        return f"{size / 1024 / 1024:.1f} MB"
    return f"{size / 1024 / 1024 / 1024:.1f} GB"


def unique_paths(paths: list[Path]) -> list[Path]:
    result: list[Path] = []
    seen: set[str] = set()
    for item in paths:
        try:
            key = str(item.expanduser().resolve()).lower()
        except Exception:
            key = str(item).lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def known_user_roots() -> list[Path]:
    home = Path.home()
    candidates = [home, home / "Desktop", home / "Documents", home / "Downloads"]
    for key in ("USERPROFILE", "OneDrive", "OneDriveCommercial", "OneDriveConsumer"):
        value = os.environ.get(key, "")
        if not value:
            continue
        base = Path(value)
        candidates.extend([base, base / "Desktop", base / "Documents", base / "Downloads"])
    return [item for item in unique_paths(candidates) if item.exists()]


def clean_child_environment() -> dict[str, str]:
    env = os.environ.copy()
    # PyInstaller one-file parent processes may point TLS variables at their
    # temporary _MEI extraction dir. A detached long-running child must unpack
    # independently and use its own certifi bundle.
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    for key in ("REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "SSL_CERT_FILE"):
        value = env.get(key, "")
        if "_MEI" in value and not Path(value).exists():
            env.pop(key, None)
    return env


def sanitize_tls_environment() -> None:
    for key in ("REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "SSL_CERT_FILE"):
        value = os.environ.get(key, "")
        if "_MEI" in value and not Path(value).exists():
            os.environ.pop(key, None)


def make_writable(path: Path) -> None:
    if not path.exists():
        return
    try:
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
    except Exception:
        pass
    try:
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        if attrs != 0xFFFFFFFF:
            ctypes.windll.kernel32.SetFileAttributesW(str(path), attrs & ~0x1)
    except Exception:
        pass


def make_readonly(path: Path) -> None:
    try:
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        if attrs != 0xFFFFFFFF:
            ctypes.windll.kernel32.SetFileAttributesW(str(path), attrs | 0x1)
            return
    except Exception:
        pass


def remove_tree(path: Path) -> None:
    def handle_error(function: Any, failed_path: str, _: Any) -> None:
        make_writable(Path(failed_path))
        function(failed_path)

    shutil.rmtree(path, onerror=handle_error)
    try:
        os.chmod(path, stat.S_IREAD)
    except Exception:
        pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(8 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class AgentApi:
    def __init__(self, base_url: str, token: str, timeout: int = 60) -> None:
        self.base_url = normalize_base_url(base_url)
        self.timeout = timeout
        self.session = requests.Session()
        self.session.headers.update({"content-type": "application/json", "user-agent": "ENS-ModelSync-Agent/1.0"})
        if token:
            self.session.headers["authorization"] = f"Bearer {token}"

    def post(self, route: str, body: dict[str, Any], *, retries: int = 3) -> dict[str, Any]:
        url = f"{self.base_url}{route}"
        last_error: Exception | None = None
        for attempt in range(retries):
            try:
                response = self.session.post(url, json=body, timeout=self.timeout, allow_redirects=False)
                if response.status_code in (301, 302, 303, 307, 308):
                    location = response.headers.get("location", "")
                    raise RuntimeError(f"Agent API redirected to interactive login: {location or response.status_code}")
                if response.status_code >= 400:
                    raise RuntimeError(f"Agent API {route} failed: HTTP {response.status_code} {response.text[:500]}")
                return response.json()
            except Exception as exc:
                last_error = exc
                if attempt + 1 < retries:
                    time.sleep(2 ** attempt)
        raise RuntimeError(str(last_error or "Agent API request failed"))


class CloudUploadWorker:
    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config
        self.machine_agent_id = str(config.get("agent_id") or socket.gethostname())
        self.owner_user_id = str(config.get("owner_user_id") or "").strip()
        self.owner_name = str(config.get("owner_name") or "").strip()
        self.agent_id = self.owner_user_id or self.machine_agent_id
        self.source_cache: dict[tuple[str, str], Path] = {}
        self.api = AgentApi(str(config.get("app_base_url") or DEFAULT_APP_URL), str(config.get("agent_token") or ""))

    def heartbeat(self, action: str, error: str | None = None) -> None:
        self.api.post("/api/model-sync/agent/heartbeat", {
            "agentId": self.agent_id,
            "machineAgentId": self.machine_agent_id,
            "ownerUserId": self.owner_user_id or None,
            "ownerName": self.owner_name or None,
            "lastAction": format_heartbeat_action(action),
            "lastError": error,
        })

    def download_to_temp(self, url: str, destination: Path) -> tuple[Path, str, int]:
        destination.parent.mkdir(parents=True, exist_ok=True)
        temp_path = destination.with_name(f".{destination.name}.{os.getpid()}.part")
        digest = hashlib.sha256()
        total = 0
        with requests.get(url, stream=True, timeout=180) as response:
            response.raise_for_status()
            with temp_path.open("wb") as handle:
                for block in response.iter_content(8 * 1024 * 1024):
                    if not block:
                        continue
                    handle.write(block)
                    digest.update(block)
                    total += len(block)
        return temp_path, digest.hexdigest(), total

    def copy_local_to_temp(self, source_path: Path, destination: Path) -> tuple[Path, str, int]:
        destination.parent.mkdir(parents=True, exist_ok=True)
        temp_path = destination.with_name(f".{destination.name}.{os.getpid()}.part")
        digest = hashlib.sha256()
        total = 0
        with source_path.open("rb") as src, temp_path.open("wb") as dst:
            for block in iter(lambda: src.read(8 * 1024 * 1024), b""):
                if not block:
                    continue
                dst.write(block)
                digest.update(block)
                total += len(block)
        return temp_path, digest.hexdigest(), total

    def source_root_candidates(self, source_scope: str, claim_config: dict[str, Any]) -> list[Path]:
        configured: list[str] = []
        if source_scope == "local":
            configured.extend([
                first_text(claim_config.get("sourceHomeRoot"), claim_config.get("source_home_root")),
                first_text(claim_config.get("homeRoot"), claim_config.get("home_root")),
                first_text(self.config.get("source_home_root"), self.config.get("home_root"), self.config.get("homeRoot")),
                os.environ.get("ENS_MODEL_SYNC_HOME_ROOT", ""),
                first_text(claim_config.get("sourcePublicRoot"), claim_config.get("source_public_root")),
                first_text(claim_config.get("publicRoot"), claim_config.get("public_root")),
                first_text(self.config.get("source_public_root"), self.config.get("public_root"), self.config.get("publicRoot")),
                os.environ.get("ENS_MODEL_SYNC_PUBLIC_ROOT", ""),
            ])
            candidates = [Path(item) for item in configured if item] + known_user_roots()
        elif source_scope == "home":
            configured.extend([
                first_text(claim_config.get("sourceHomeRoot"), claim_config.get("source_home_root")),
                first_text(claim_config.get("homeRoot"), claim_config.get("home_root")),
                first_text(self.config.get("source_home_root"), self.config.get("home_root"), self.config.get("homeRoot")),
                os.environ.get("ENS_MODEL_SYNC_HOME_ROOT", ""),
            ])
            candidates = [Path(item) for item in configured if item] + known_user_roots()
        elif source_scope == "public":
            configured.extend([
                first_text(claim_config.get("sourcePublicRoot"), claim_config.get("source_public_root")),
                first_text(claim_config.get("publicRoot"), claim_config.get("public_root")),
                first_text(self.config.get("source_public_root"), self.config.get("public_root"), self.config.get("publicRoot")),
                os.environ.get("ENS_MODEL_SYNC_PUBLIC_ROOT", ""),
            ])
            candidates = [Path(item) for item in configured if item]
        else:
            configured.extend([
                first_text(claim_config.get("sourceRoot"), claim_config.get("source_root")),
                first_text(self.config.get("source_root")),
                os.environ.get("ENS_MODEL_SYNC_SOURCE_ROOT", ""),
            ])
            candidates = [Path(item) for item in configured if item] + known_user_roots()
        return unique_paths(candidates)

    def search_relative_source(
        self,
        relative_path: str,
        source_scope: str,
        claim_config: dict[str, Any],
        expected_hash: str = "",
    ) -> Path | None:
        normalized = relative_path.replace("/", "\\").lstrip("\\/")
        parts = [part for part in normalized.split("\\") if part]
        if not parts:
            return None
        folder_name = parts[0]
        cache_key = (source_scope, folder_name.lower())
        cached_root = self.source_cache.get(cache_key)
        if cached_root:
            candidate = cached_root / Path(*parts)
            if candidate.exists() and (not expected_hash or sha256_file(candidate).lower() == expected_hash.lower()):
                return candidate

        first_match: Path | None = None
        for root in self.source_root_candidates(source_scope, claim_config):
            direct = root / Path(*parts)
            if direct.exists():
                first_match = first_match or direct
                if not expected_hash or sha256_file(direct).lower() == expected_hash.lower():
                    self.source_cache[cache_key] = root
                    return direct
            try:
                for child in root.iterdir():
                    if not child.is_dir():
                        continue
                    nested = child / Path(*parts)
                    if nested.exists():
                        first_match = first_match or nested
                        if not expected_hash or sha256_file(nested).lower() == expected_hash.lower():
                            self.source_cache[cache_key] = child
                            return nested
            except Exception:
                continue
        return first_match

    def resolve_agent_local_source(
        self,
        source: dict[str, Any],
        claim_config: dict[str, Any],
        expected_hash: str = "",
    ) -> Path | None:
        source_type = str(source.get("type") or "").strip()
        relative_path = str(source.get("relativePath") or source.get("relative_path") or "").strip()
        if source_type != "agent_local_folder" and not relative_path:
            return None
        path_text = str(source.get("path") or "").strip()
        if path_text:
            return Path(path_text)
        if not relative_path:
            return None
        selection_id = str(source.get("selectionId") or source.get("selection_id") or "").strip()
        selections = self.config.get("_source_selections") or {}
        selected_root = selections.get(selection_id)
        if selection_id and selected_root:
            root = Path(str(selected_root))
            relative_parts = [part for part in relative_path.replace("\\", "/").split("/") if part]
            if relative_parts and relative_parts[0].lower() == root.name.lower():
                relative_parts = relative_parts[1:]
            if not relative_parts or any(part in {".", ".."} for part in relative_parts):
                return None
            candidate = root.joinpath(*relative_parts)
            try:
                if os.path.commonpath([os.path.abspath(str(candidate)), os.path.abspath(str(root))]) != os.path.abspath(str(root)):
                    return None
            except ValueError:
                return None
            if candidate.is_file() and (not expected_hash or sha256_file(candidate).lower() == expected_hash.lower()):
                return candidate
            return None
        source_scope = str(source.get("sourceScope") or source.get("source_scope") or "").strip().lower()
        return self.search_relative_source(relative_path, source_scope, claim_config, expected_hash)

    def ensure_path_within(self, path: Path, root_text: str, label: str) -> None:
        root_text = str(root_text or "").strip()
        if not root_text:
            raise RuntimeError(f"{label} root is not configured")
        try:
            path_value = os.path.normcase(os.path.abspath(str(path)))
            root_value = os.path.normcase(os.path.abspath(root_text))
            if os.path.commonpath([path_value, root_value]) != root_value:
                raise RuntimeError(f"{label} path is outside configured root: {path}")
        except ValueError as exc:
            raise RuntimeError(f"{label} path is invalid: {path}") from exc

    def backup_before_overwrite(self, destination: Path, claim_config: dict[str, Any], snapshot: dict[str, Any], source_hash: str) -> Path:
        backup_root_text = first_text(claim_config.get("backupRoot"), claim_config.get("backup_root"))
        if not backup_root_text:
            raise RuntimeError("backup_root_missing_before_overwrite")
        rel_path = first_text(claim_config.get("relPath"), claim_config.get("rel_path"), destination.parent.name)
        batch_uid = first_text(snapshot.get("batchUid"), snapshot.get("batch_uid"), dt.datetime.now().strftime("%Y%m%d%H%M%S"))
        backup_path = Path(backup_root_text) / rel_path / "pre_overwrite" / batch_uid / destination.name
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(destination, backup_path)
        if sha256_file(backup_path) != source_hash:
            backup_path.unlink(missing_ok=True)
            raise RuntimeError(f"pre-overwrite backup verification failed: {destination}")
        return backup_path

    def process_file(self, file_row: dict[str, Any], snapshot: dict[str, Any], claim_config: dict[str, Any]) -> dict[str, Any]:
        source = parse_json_value(row_value(file_row, "source_file_ref", "sourceFileRef", ""))
        source_url = resolve_source_url(self.api.base_url, str(source.get("url") or "") if isinstance(source, dict) else "")
        source_path_text = str(source.get("path") or "") if isinstance(source, dict) else ""
        destination_text = str(row_value(file_row, "expected_dest_path", "expectedDestPath", "") or "").strip()
        if not destination_text:
            raise RuntimeError("expected_dest_path is missing")
        destination = Path(destination_text)
        public_root = first_text(claim_config.get("publicRoot"), claim_config.get("public_root"))
        self.ensure_path_within(destination, public_root, "destination")
        model_key = str(row_value(file_row, "model_key", "modelKey", ""))
        file_name = str(row_value(file_row, "file_name", "fileName", destination.name))
        upload_file_id = str(row_value(file_row, "id", "uploadFileId", ""))
        transfer_action = str(row_value(file_row, "transfer_action", "transferAction", "local_upload") or "local_upload")
        expected_source_hash = str(row_value(file_row, "expected_source_hash", "expectedSourceHash", "") or "").lower()
        expected_dest_hash = str(row_value(file_row, "expected_dest_hash", "expectedDestHash", "") or "").lower()
        if source_url.startswith("file://"):
            source_path_text = source_url.replace("file:///", "", 1).replace("file://", "", 1)
        source_path = Path(source_path_text) if source_path_text else None
        if not source_url and not source_path and isinstance(source, dict):
            source_path = self.resolve_agent_local_source(source, claim_config, expected_source_hash)
        if not source_url and not source_path:
            raise RuntimeError("source_file_ref does not contain a url, absolute path, or resolvable agent_local_folder relativePath")
        if source_path_text:
            source_path = Path(source_path_text)
        if source_path:
            if transfer_action == "baseline_copy":
                self.ensure_path_within(source_path, public_root, "baseline source")
            if not source_path.exists():
                raise RuntimeError(f"source file does not exist: {source_path}")
            temp_path, incoming_hash, incoming_size = self.copy_local_to_temp(source_path, destination)
        else:
            temp_path, incoming_hash, incoming_size = self.download_to_temp(source_url, destination)
        try:
            if expected_source_hash and incoming_hash.lower() != expected_source_hash:
                raise RuntimeError(f"source hash changed after precheck: expected {expected_source_hash}, got {incoming_hash}")
            if destination.exists() and destination.stat().st_size == incoming_size:
                current_hash = sha256_file(destination)
                if current_hash == incoming_hash:
                    temp_path.unlink(missing_ok=True)
                    stat_result = destination.stat()
                    return {
                        "uploadFileId": upload_file_id,
                        "modelKey": model_key,
                        "fileName": file_name,
                        "status": "skipped",
                        "version": row_value(file_row, "skipped_version", "skippedVersion", None),
                        "fileHash": current_hash,
                        "size": stat_result.st_size,
                        "mtime": stat_result.st_mtime,
                        "destPath": str(destination),
                        "message": "baseline_already_present" if transfer_action == "baseline_copy" else "unchanged",
                    }
            if destination.exists():
                current_hash = sha256_file(destination)
                if not expected_dest_hash:
                    raise RuntimeError(f"destination appeared after precheck; refusing unconfirmed overwrite: {destination}")
                if current_hash.lower() != expected_dest_hash:
                    raise RuntimeError(f"destination changed after precheck; refusing overwrite: {destination}")
                self.backup_before_overwrite(destination, claim_config, snapshot, current_hash)
            elif expected_dest_hash:
                raise RuntimeError(f"destination disappeared after precheck; please precheck again: {destination}")
            make_writable(destination)
            os.replace(temp_path, destination)
            make_readonly(destination)

            decisions = snapshot.get("decisions") or {}
            confirmed_renames = set(decisions.get("confirmedRenameKeys") or [])
            if model_key in confirmed_renames:
                for item in snapshot.get("renameWarnings") or []:
                    if str(item.get("modelKey") or "") != model_key:
                        continue
                    old_path = Path(str(item.get("oldDestPath") or ""))
                    if old_path and old_path != destination and old_path.parent == destination.parent and old_path.exists():
                        make_writable(old_path)
                        old_path.unlink()

            stat_result = destination.stat()
            return {
                "uploadFileId": upload_file_id,
                "modelKey": model_key,
                "fileName": file_name,
                "status": "success",
                "version": row_value(file_row, "success_version", "successVersion", None),
                "fileHash": incoming_hash,
                "size": stat_result.st_size,
                "mtime": stat_result.st_mtime,
                "destPath": str(destination),
                "message": "baseline_reused" if transfer_action == "baseline_copy" else None,
            }
        finally:
            temp_path.unlink(missing_ok=True)

    def upload_log_directory(self, claim: dict[str, Any], results: list[dict[str, Any]]) -> Path | None:
        for item in results:
            dest_path = str(item.get("destPath") or "").strip()
            if dest_path:
                return Path(dest_path).parent
        config = claim.get("config") or {}
        public_root = first_text(config.get("publicRoot"), config.get("public_root"))
        rel_path = first_text(config.get("relPath"), config.get("rel_path"))
        if public_root and rel_path:
            return Path(public_root) / rel_path
        return None

    def append_upload_log(self, claim: dict[str, Any], results: list[dict[str, Any]], status: str, backup: dict[str, Any]) -> dict[str, Any]:
        try:
            target_dir = self.upload_log_directory(claim, results)
            if not target_dir:
                return {"status": "skipped", "error": "target_dir_missing"}
            target_dir.mkdir(parents=True, exist_ok=True)
            log_path = target_dir / "upload_log.md"
            batch = claim.get("batch") or {}
            snapshot = parse_json_value(row_value(batch, "precheck_snapshot_json", "precheckSnapshotJson", {}))
            if not isinstance(snapshot, dict):
                snapshot = {}
            target = snapshot.get("target") or {}
            stamp = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            success_count = sum(item.get("status") == "success" for item in results)
            skipped_count = sum(item.get("status") == "skipped" for item in results)
            failed_count = sum(item.get("status") == "failed" for item in results)
            lines = [
                "",
                f"## {stamp} 上传记录",
                "",
                f"- 批次：{markdown_cell(row_value(batch, 'batch_uid', 'batchUid', ''))}",
                f"- 状态：{markdown_cell(status)}",
                f"- 上传人：{markdown_cell(row_value(batch, 'submitted_by_name', 'submittedByName', ''))}",
                f"- 项目：{markdown_cell(first_text(target.get('projectCode'), row_value(batch, 'target_project_code', 'targetProjectCode')))} / {markdown_cell(first_text(target.get('projectName'), row_value(batch, 'target_project_name', 'targetProjectName')))}",
                f"- 系统：{markdown_cell(first_text(target.get('systemCode'), row_value(batch, 'target_system_code', 'targetSystemCode')))} / {markdown_cell(first_text(target.get('systemName'), row_value(batch, 'target_system_name', 'targetSystemName')))}",
                f"- 子系统：{markdown_cell(first_text(target.get('subsystemCode'), row_value(batch, 'target_subsystem_code', 'targetSubsystemCode')))} / {markdown_cell(first_text(target.get('subsystemName'), row_value(batch, 'target_subsystem_name', 'targetSubsystemName')))}",
                f"- 顶层模型：{markdown_cell(row_value(batch, 'top_model_name', 'topModelName', ''))}",
                f"- 版本描述：{markdown_cell(row_value(batch, 'change_note', 'changeNote', ''))}",
                f"- 源位置：{markdown_cell(snapshot.get('sourceScope') or row_value(batch, 'source_scope', 'sourceScope', ''))}",
                f"- Agent：{markdown_cell(self.owner_name or self.owner_user_id or self.agent_id)} / {markdown_cell(self.machine_agent_id)}",
                f"- 文件统计：成功 {success_count}，未变化 {skipped_count}，失败 {failed_count}，总计 {len(results)}",
                f"- 备份快照：{markdown_cell(backup.get('snapshotName') or backup.get('error') or backup.get('status') or '')}",
                "",
                "| 序号 | 模型号/标准件 | 类型 | 文件名 | 状态 | 版本 | SHA256 | 大小 | 目标路径 | 说明 |",
                "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
            ]
            for idx, item in enumerate(results, start=1):
                model_key = item.get("modelKey") or ""
                file_kind = "标准件" if not model_key or not str(model_key).startswith(str(target.get("projectCode") or "")) else "模型号"
                digest = str(item.get("fileHash") or "")
                lines.append(
                    "| "
                    + " | ".join([
                        str(idx),
                        markdown_cell(model_key),
                        markdown_cell(file_kind),
                        markdown_cell(item.get("fileName")),
                        markdown_cell(item.get("status")),
                        markdown_cell(display_model_version(item.get("version"))),
                        markdown_cell(digest[:12] if digest else ""),
                        markdown_cell(format_size(item.get("size"))),
                        markdown_cell(item.get("destPath")),
                        markdown_cell(item.get("message")),
                    ])
                    + " |"
                )
            lines.append("")
            with log_path.open("a", encoding="utf-8", newline="\n") as handle:
                handle.write("\n".join(lines))
            return {"status": "success", "path": str(log_path)}
        except Exception as exc:
            log(f"Failed to append upload log: {exc}", level="ERROR")
            return {"status": "failed", "error": str(exc)}

    def create_snapshot(self, claim: dict[str, Any], results: list[dict[str, Any]]) -> dict[str, Any]:
        successful = [item for item in results if item.get("status") == "success"]
        if not successful:
            return {"status": "skipped", "error": "no_changed_files"}
        batch = claim.get("batch") or {}
        config = claim.get("config") or {}
        backup_root_text = str(config.get("backupRoot") or config.get("backup_root") or "").strip()
        if not backup_root_text:
            return {"status": "failed", "error": "backup_root_missing"}
        backup_root = Path(backup_root_text)
        first_dest = Path(str(successful[0].get("destPath") or ""))
        source_dir = first_dest.parent
        rel_path = str(config.get("relPath") or config.get("rel_path") or source_dir.name)
        stamp = dt.datetime.now().strftime("%Y%m%d%H%M%S")
        snapshot_name = f"{source_dir.name}_{stamp}"
        final_dir = backup_root / rel_path / snapshot_name
        temp_dir = final_dir.with_name(final_dir.name + "_tmp")
        try:
            if temp_dir.exists():
                remove_tree(temp_dir)
            temp_dir.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(source_dir, temp_dir, copy_function=shutil.copy2)
            os.replace(temp_dir, final_dir)
            snapshots = sorted(
                [item for item in final_dir.parent.iterdir() if item.is_dir() and not item.name.endswith("_tmp")],
                key=lambda item: item.stat().st_mtime,
                reverse=True,
            )
            for old in snapshots[5:]:
                remove_tree(old)
            return {"status": "success", "snapshotName": snapshot_name, "path": str(final_dir)}
        except Exception as exc:
            log(f"Cloud backup failed for {row_value(batch, 'batch_uid', 'batchUid', '')}: {exc}", level="ERROR")
            return {"status": "failed", "error": str(exc)}

    def count_files(self, path: Path) -> int:
        total = 0
        for item in path.rglob("*"):
            if item.is_file():
                total += 1
        return total

    def unique_export_destination(self, target_root: Path, source_dir: Path) -> Path:
        destination = target_root / source_dir.name
        if not destination.exists():
            return destination
        stamp = dt.datetime.now().strftime("%Y%m%d%H%M%S")
        return target_root / f"{source_dir.name}_{stamp}"

    def process_export_job(self, claim: dict[str, Any]) -> bool:
        job = claim.get("exportJob") or claim.get("export_job") or {}
        job_uid = str(row_value(job, "job_uid", "jobUid", "")).strip()
        source_text = str(row_value(job, "source_path", "sourcePath", "") or "").strip()
        target_text = str(row_value(job, "target_path", "targetPath", "") or "").strip()
        meta = parse_json_value(row_value(job, "snapshot_name", "snapshotName", {}))
        if not isinstance(meta, dict):
            meta = {}
        if not job_uid:
            return False
        copied_files = 0
        total_files = 0
        error_message = None
        try:
            target_root = Path(target_text)
            if not target_root.exists() or not target_root.is_dir():
                raise RuntimeError(f"target folder does not exist: {target_root}")
            if meta.get("type") == "project_config_export":
                files = meta.get("files") or []
                total_files = len(files)
                result = write_project_config_files(str(target_root), files)
                copied_files = int(result.get("count") or 0)
                status = "success"
                log(f"Exported {copied_files} project config files to {target_root}")
            else:
                source_dir = Path(source_text)
                if not source_dir.exists() or not source_dir.is_dir():
                    raise RuntimeError(f"source model folder does not exist: {source_dir}")
                total_files = self.count_files(source_dir)
                destination = self.unique_export_destination(target_root, source_dir)
                shutil.copytree(source_dir, destination, copy_function=shutil.copy2)
                copied_files = self.count_files(destination)
                status = "success"
                log(f"Exported model folder {source_dir} to {destination}")
        except Exception as exc:
            status = "failed"
            error_message = str(exc)
            log(f"Model folder export failed for {job_uid}: {exc}", level="ERROR")
        self.api.post(f"/api/model-sync/agent/exports/{job_uid}/complete", {
            "agentId": self.agent_id,
            "machineAgentId": self.machine_agent_id,
            "status": status,
            "totalFiles": total_files,
            "copiedFiles": copied_files,
            "errorMessage": error_message,
        })
        self.heartbeat("export_completed" if status == "success" else "export_failed", error_message)
        return True

    def execute_upload_task(self, claim: dict[str, Any]) -> dict[str, Any]:
        batch = claim.get("batch") or {}
        batch_uid = str(row_value(batch, "batch_uid", "batchUid", ""))
        if not batch_uid:
            raise RuntimeError("upload task is missing batchUid")
        snapshot = parse_json_value(row_value(batch, "precheck_snapshot_json", "precheckSnapshotJson", {}))
        claim_config = claim.get("config") or {}
        results: list[dict[str, Any]] = []
        for file_row in claim.get("files") or []:
            try:
                results.append(self.process_file(file_row, snapshot if isinstance(snapshot, dict) else {}, claim_config if isinstance(claim_config, dict) else {}))
            except Exception as exc:
                results.append({
                    "uploadFileId": str(row_value(file_row, "id", "uploadFileId", "")),
                    "modelKey": str(row_value(file_row, "model_key", "modelKey", "")),
                    "fileName": str(row_value(file_row, "file_name", "fileName", "")),
                    "status": "failed",
                    "message": str(exc),
                })
        success_count = sum(item.get("status") == "success" for item in results)
        skipped_count = sum(item.get("status") == "skipped" for item in results)
        failed_count = sum(item.get("status") == "failed" for item in results)
        failure_messages = [
            f"{item.get('fileName')}: {item.get('message')}"
            for item in results
            if item.get("status") == "failed"
        ]
        backup = self.create_snapshot(claim, results)
        status = "partial_failed" if failed_count and success_count else "failed" if failed_count else "success"
        upload_log = self.append_upload_log(claim, results, status, backup)
        completion = {
            "agentId": self.agent_id,
            "machineAgentId": self.machine_agent_id,
            "status": status,
            "successFiles": success_count,
            "skippedFiles": skipped_count,
            "failedFiles": failed_count,
            "files": results,
            "backupStatus": backup.get("status"),
            "backupSnapshotName": backup.get("snapshotName"),
            "backupError": backup.get("error"),
            "uploadLogStatus": upload_log.get("status"),
            "uploadLogPath": upload_log.get("path"),
            "uploadLogError": upload_log.get("error"),
            "errorMessage": "；".join(failure_messages[:3]) if failure_messages else None,
        }
        return completion

    def run_once(self) -> bool:
        self.heartbeat("polling")
        claim = self.api.post("/api/model-sync/agent/claim", {
            "agentId": self.agent_id,
            "ownerUserId": self.owner_user_id or None,
            "capabilities": AGENT_CAPABILITIES,
        })
        if claim.get("taskType") == "model_folder_export" or claim.get("exportJob") or claim.get("export_job"):
            return self.process_export_job(claim)
        if not claim.get("batch"):
            self.heartbeat("idle")
            return False
        batch = claim.get("batch") or {}
        batch_uid = str(row_value(batch, "batch_uid", "batchUid", ""))
        completion = self.execute_upload_task(claim)
        self.api.post(f"/api/model-sync/agent/uploads/{batch_uid}/complete", completion)
        self.heartbeat("upload_completed" if not completion["failedFiles"] else "upload_partial_failed")
        return True


def legacy_backup_loop(stop_event: threading.Event, config: dict[str, Any]) -> None:
    if not config.get("legacy_backup_enabled", True):
        return
    interval = max(60, int(config.get("legacy_backup_interval_seconds") or 300))
    while not stop_event.is_set():
        try:
            import modelsync_agent

            modelsync_agent.run_agent_once(agent_id=str(config.get("agent_id") or socket.gethostname()))
        except Exception as exc:
            log(f"Legacy backup loop failed: {exc}\n{traceback.format_exc()}", level="ERROR")
        stop_event.wait(interval)


def cloud_upload_loop(stop_event: threading.Event, config: dict[str, Any]) -> None:
    interval = max(5, int(config.get("cloud_poll_seconds") or 15))
    worker = CloudUploadWorker(config)
    while not stop_event.is_set():
        try:
            processed = worker.run_once()
            if processed:
                continue
        except Exception as exc:
            log(f"Cloud upload loop failed: {exc}", level="ERROR")
            try:
                worker.heartbeat("error", str(exc))
            except Exception:
                pass
        stop_event.wait(interval)


def choose_upload_folder() -> Path | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    root.update()
    try:
        selected = filedialog.askdirectory(
            parent=root,
            title="Select the complete model folder",
            mustexist=True,
        )
        return Path(selected) if selected else None
    finally:
        root.destroy()


def folder_manifest(root: Path, selection_id: str) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    for path in sorted((item for item in root.rglob("*") if item.is_file()), key=lambda item: str(item).lower()):
        stat_result = path.stat()
        relative_path = f"{root.name}/{path.relative_to(root).as_posix()}"
        files.append({
            "fileName": path.name,
            "relativePath": relative_path,
            "fileSize": stat_result.st_size,
            "sourceMtime": int(stat_result.st_mtime * 1000),
            "sourceFileRef": json.dumps({
                "type": "agent_local_folder",
                "selectionId": selection_id,
                "fileName": path.name,
                "relativePath": relative_path,
                "sourceScope": "local",
            }, ensure_ascii=False),
        })
    return files


def selected_file_path(root: Path, relative_path: str) -> Path:
    parts = [part for part in str(relative_path or "").replace("\\", "/").split("/") if part]
    if parts and parts[0].lower() == root.name.lower():
        parts = parts[1:]
    if not parts or any(part in {".", ".."} for part in parts):
        raise RuntimeError("invalid file path in selected folder")
    path = root.joinpath(*parts)
    try:
        if os.path.commonpath([os.path.abspath(str(path)), os.path.abspath(str(root))]) != os.path.abspath(str(root)):
            raise RuntimeError("selected file path is outside the selected folder")
    except ValueError as exc:
        raise RuntimeError("invalid selected file path") from exc
    if not path.is_file():
        raise RuntimeError(f"file no longer exists in selected folder: {relative_path}")
    return path


class LocalAgentHttpServer(ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class LocalAgentHandler(http.server.BaseHTTPRequestHandler):
    server_version = "ENSModelSyncAgentLocal/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        log(f"Local API: {format % args}")

    def _set_headers(self, status: int = 200, content_type: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("content-type", content_type)
        origin = str(self.headers.get("origin") or "").rstrip("/")
        allowed_origins = {
            "https://ylhhztcaf3.aiforce.cloud",
            "https://ylhhztcaf3.feishuapp.com",
            "http://127.0.0.1:5175",
            "http://localhost:5175",
            "http://127.0.0.1:8080",
            "http://localhost:8080",
        }
        if origin in allowed_origins:
            self.send_header("access-control-allow-origin", origin)
            self.send_header("vary", "origin")
        self.send_header("access-control-allow-methods", "GET,POST,OPTIONS")
        self.send_header("access-control-allow-headers", "content-type")
        self.send_header("access-control-allow-private-network", "true")
        self.end_headers()

    def _write_json(self, payload: dict[str, Any], status: int = 200) -> None:
        self._set_headers(status)
        self.wfile.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))

    def do_OPTIONS(self) -> None:
        self._set_headers(204)

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] != "/status":
            self._write_json({"ok": False, "error": "not found"}, 404)
            return
        self._write_json({
            "ok": True,
            "version": AGENT_VERSION,
            "capabilities": AGENT_CAPABILITIES,
            "ownerUserId": str(getattr(self.server, "config", {}).get("owner_user_id") or ""),
            "ownerName": str(getattr(self.server, "config", {}).get("owner_name") or ""),
            "agentId": str(getattr(self.server, "config", {}).get("agent_id") or socket.gethostname()),
        })

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path not in {
            "/project-config-export",
            "/upload-task",
            "/select-upload-folder",
            "/hash-selection",
            "/select-export-target",
            "/export-model-folder",
        }:
            self._write_json({"ok": False, "error": "not found"}, 404)
            return
        try:
            length = int(self.headers.get("content-length") or "0")
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            if path == "/select-export-target":
                target_path = choose_export_target()
                self._write_json({"ok": True, "cancelled": not bool(target_path), "targetPath": target_path})
                return
            if path == "/export-model-folder":
                config = getattr(self.server, "config", {})
                owner_user_id = str(config.get("owner_user_id") or "").strip()
                requested_owner = str(body.get("ownerUserId") or "").strip()
                if not owner_user_id or requested_owner != owner_user_id:
                    raise RuntimeError("当前 Agent 未绑定到提交下载任务的飞书用户")
                result = execute_local_model_export(
                    str(body.get("sourcePath") or ""),
                    str(body.get("targetPath") or ""),
                )
                log(
                    f"Browser-bridged export completed: source={body.get('sourcePath')}, "
                    f"target={result.get('destinationPath')}, files={result.get('copiedFiles')}"
                )
                self._write_json({"ok": True, "completion": result})
                return
            if path == "/select-upload-folder":
                selected_root = choose_upload_folder()
                if not selected_root:
                    self._write_json({"ok": True, "cancelled": True, "files": []})
                    return
                selection_id = uuid.uuid4().hex
                manifest = folder_manifest(selected_root, selection_id)
                if not manifest:
                    raise RuntimeError("selected folder is empty")
                getattr(self.server, "source_selections", {})[selection_id] = str(selected_root)
                log(f"Upload folder selected: selection={selection_id}, folder={selected_root}, files={len(manifest)}")
                self._write_json({
                    "ok": True,
                    "selectionId": selection_id,
                    "folderName": selected_root.name,
                    "fileCount": len(manifest),
                    "files": manifest,
                })
                return
            if path == "/hash-selection":
                selection_id = str(body.get("selectionId") or "").strip()
                selected_root_text = getattr(self.server, "source_selections", {}).get(selection_id)
                if not selected_root_text:
                    raise RuntimeError("folder selection session expired; select the complete model folder again")
                selected_root = Path(selected_root_text)
                hashes = []
                for relative_path in body.get("relativePaths") or []:
                    source_path = selected_file_path(selected_root, str(relative_path))
                    hashes.append({
                        "relativePath": str(relative_path),
                        "localHash": sha256_file(source_path),
                    })
                log(f"Upload selection hashed: selection={selection_id}, files={len(hashes)}")
                self._write_json({"ok": True, "selectionId": selection_id, "hashes": hashes})
                return
            if path == "/upload-task":
                config = getattr(self.server, "config", {})
                owner_user_id = str(config.get("owner_user_id") or "").strip()
                requested_owner = str(body.get("ownerUserId") or "").strip()
                if not owner_user_id or requested_owner != owner_user_id:
                    raise RuntimeError("当前 Agent 未绑定到提交上传任务的飞书用户")
                worker_config = dict(config)
                worker_config["_source_selections"] = dict(getattr(self.server, "source_selections", {}))
                worker = CloudUploadWorker(worker_config)
                completion = worker.execute_upload_task(body.get("task") or {})
                failures = [
                    f"{item.get('fileName')}: {item.get('message')}"
                    for item in completion.get("files", [])
                    if item.get("status") == "failed"
                ]
                log(
                    f"Browser-bridged upload completed: status={completion.get('status')}, "
                    f"success={completion.get('successFiles')}, skipped={completion.get('skippedFiles')}, "
                    f"failed={completion.get('failedFiles')}"
                    + (f", errors={' | '.join(failures)}" if failures else "")
                )
                self._write_json({"ok": True, "completion": completion})
                return
            result = write_project_config_files(str(body.get("targetPath") or ""), body.get("files") or [])
            log(f"Local project config export completed: {result.get('count')} files")
            self._write_json(result)
        except Exception as exc:
            log(f"Local project config export failed: {exc}", level="ERROR")
            self._write_json({"ok": False, "error": str(exc)}, 500)


def local_api_loop(stop_event: threading.Event, config: dict[str, Any]) -> None:
    try:
        server = LocalAgentHttpServer((LOCAL_API_HOST, LOCAL_API_PORT), LocalAgentHandler)
        server.config = config
        server.source_selections = {}
        server.timeout = 1
    except OSError as exc:
        log(f"Local API failed to start on {LOCAL_API_HOST}:{LOCAL_API_PORT}: {exc}", level="ERROR")
        return
    log(f"Local API started on http://{LOCAL_API_HOST}:{LOCAL_API_PORT}")
    while not stop_event.is_set():
        server.handle_request()
    server.server_close()


def acquire_single_instance() -> Any:
    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
    mutex = ctypes.windll.kernel32.CreateMutexW(None, False, MUTEX_NAME)
    if not mutex:
        raise ctypes.WinError()
    if ctypes.windll.kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
        ctypes.windll.kernel32.CloseHandle(mutex)
        return None
    handle = LOCK_PATH.open("a+b")
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        handle.close()
        ctypes.windll.kernel32.CloseHandle(mutex)
        return None
    return {"file": handle, "mutex": mutex}


def release_single_instance(lock: Any) -> None:
    if not lock:
        return
    file_handle = lock.get("file")
    mutex = lock.get("mutex")
    if file_handle:
        try:
            file_handle.seek(0)
            msvcrt.locking(file_handle.fileno(), msvcrt.LK_UNLCK, 1)
        except Exception:
            pass
        try:
            file_handle.close()
        except Exception:
            pass
    if mutex:
        try:
            ctypes.windll.kernel32.CloseHandle(mutex)
        except Exception:
            pass


def worker_lock_is_free() -> bool:
    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
    handle = LOCK_PATH.open("a+b")
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        return True
    except OSError:
        return False
    finally:
        handle.close()


def wait_for_worker_stop(timeout_seconds: float = 20.0) -> bool:
    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        if worker_lock_is_free():
            return True
        time.sleep(0.5)
    return worker_lock_is_free()


def force_stop_installed_worker() -> None:
    try:
        pid = int(WORKER_PID_PATH.read_text(encoding="ascii").strip())
    except (OSError, ValueError):
        pid = 0
    if pid > 0 and pid != os.getpid():
        subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, creationflags=CREATE_NO_WINDOW)
    else:
        subprocess.run(["taskkill", "/IM", INSTALLED_EXE.name, "/F"], capture_output=True, creationflags=CREATE_NO_WINDOW)
    WORKER_PID_PATH.unlink(missing_ok=True)


def run_worker(*, once: bool = False) -> int:
    lock = acquire_single_instance()
    if lock is None:
        log("Another Unified Agent worker is already running")
        return 0
    STOP_PATH.unlink(missing_ok=True)
    WORKER_PID_PATH.write_text(str(os.getpid()), encoding="ascii")
    config = load_config()
    try:
        log("Unified Agent worker started")
        if once:
            cloud = CloudUploadWorker(config)
            try:
                cloud.run_once()
            except Exception as exc:
                log(f"Worker-once cloud check failed: {exc}", level="ERROR")
            if config.get("legacy_backup_enabled", True):
                try:
                    import modelsync_agent

                    modelsync_agent.run_agent_once(agent_id=str(config.get("agent_id") or socket.gethostname()))
                except Exception as exc:
                    log(f"Worker-once legacy backup failed: {exc}", level="ERROR")
            return 0

        stop_event = threading.Event()
        threads = [
            threading.Thread(target=local_api_loop, args=(stop_event, config), name="local-api", daemon=True),
            threading.Thread(target=legacy_backup_loop, args=(stop_event, config), name="legacy-backup", daemon=True),
        ]
        if config.get("cloud_poll_enabled", False):
            threads.append(threading.Thread(target=cloud_upload_loop, args=(stop_event, config), name="cloud-upload", daemon=True))
        for thread in threads:
            thread.start()
        try:
            while not STOP_PATH.exists():
                time.sleep(2)
        finally:
            stop_event.set()
            for thread in threads:
                thread.join(timeout=10)
            STOP_PATH.unlink(missing_ok=True)
            log("Unified Agent worker stopped")
    finally:
        WORKER_PID_PATH.unlink(missing_ok=True)
        release_single_instance(lock)
    return 0


def executable_path() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve()
    return Path(__file__).resolve()


def worker_command(path: Path) -> str:
    return f'"{path}" --worker'


def remove_startup_entries() -> None:
    subprocess.run(["schtasks", "/End", "/TN", TASK_NAME], capture_output=True, creationflags=CREATE_NO_WINDOW)
    subprocess.run(["schtasks", "/Delete", "/TN", TASK_NAME, "/F"], capture_output=True, creationflags=CREATE_NO_WINDOW)
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, RUN_KEY_NAME)
    except FileNotFoundError:
        pass


def register_startup(path: Path) -> str:
    command = worker_command(path)
    result = subprocess.run(
        ["schtasks", "/Create", "/TN", TASK_NAME, "/TR", command, "/SC", "ONLOGON", "/RL", "LIMITED", "/F"],
        capture_output=True,
        text=True,
        creationflags=CREATE_NO_WINDOW,
    )
    if result.returncode == 0:
        return "Windows计划任务"
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run") as key:
        winreg.SetValueEx(key, RUN_KEY_NAME, 0, winreg.REG_SZ, command)
    return "当前用户启动项"


def register_protocol(path: Path) -> None:
    command = f'"{path}" --protocol "%1"'
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\ensmodelsyncagent") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "URL:ENS Model Sync Agent")
        winreg.SetValueEx(key, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\ensmodelsyncagent\shell\open\command") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, command)


def unregister_protocol() -> None:
    for key_path in [
        r"Software\Classes\ensmodelsyncagent\shell\open\command",
        r"Software\Classes\ensmodelsyncagent\shell\open",
        r"Software\Classes\ensmodelsyncagent\shell",
        r"Software\Classes\ensmodelsyncagent",
    ]:
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key_path)
        except FileNotFoundError:
            pass


def start_installed_worker() -> None:
    if not worker_lock_is_free():
        log("Installed worker is already running; skip duplicate start")
        return
    subprocess.Popen(
        [str(INSTALLED_EXE), "--worker"],
        cwd=str(INSTALL_ROOT),
        creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS,
        close_fds=True,
        env=clean_child_environment(),
    )


def restart_installed_worker() -> None:
    STOP_PATH.write_text("stop", encoding="ascii")
    if not wait_for_worker_stop(8):
        force_stop_installed_worker()
        if not wait_for_worker_stop(3):
            raise RuntimeError("旧版 Agent 进程未能停止，请在任务管理器结束 ENSModelSyncAgent.exe 后重试")
    STOP_PATH.unlink(missing_ok=True)
    start_installed_worker()


def apply_protocol_owner(config: dict[str, Any], action: str, owner_user_id: str, owner_name: str) -> bool:
    if action not in {"bind", "wake"} or not owner_user_id:
        return False
    changed = str(config.get("owner_user_id") or "").strip() != owner_user_id
    config["owner_user_id"] = owner_user_id
    if owner_name:
        changed = changed or str(config.get("owner_name") or "").strip() != owner_name
        config["owner_name"] = owner_name
    config["agent_id"] = str(config.get("agent_id") or socket.gethostname())
    return changed


def choose_export_target() -> str:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    root.update()
    try:
        return filedialog.askdirectory(parent=root, title="选择模型文件夹导出目标位置", mustexist=True) or ""
    finally:
        root.destroy()


def execute_local_model_export(source_path: str, target_path: str) -> dict[str, Any]:
    source_dir = Path(str(source_path or "").strip())
    target_root = Path(str(target_path or "").strip())
    if not source_dir.exists() or not source_dir.is_dir():
        raise RuntimeError(f"共享盘源模型文件夹不存在或不可访问：{source_dir}")
    if not target_root.exists() or not target_root.is_dir():
        raise RuntimeError(f"下载目标文件夹不存在：{target_root}")
    total_files = sum(1 for item in source_dir.rglob("*") if item.is_file())
    destination = target_root / source_dir.name
    if destination.exists():
        stamp = dt.datetime.now().strftime("%Y%m%d%H%M%S")
        destination = target_root / f"{source_dir.name}_{stamp}"
    shutil.copytree(source_dir, destination, copy_function=shutil.copy2)
    copied_files = sum(1 for item in destination.rglob("*") if item.is_file())
    return {
        "status": "success",
        "totalFiles": total_files,
        "copiedFiles": copied_files,
        "destinationPath": str(destination),
        "errorMessage": None,
    }


def deploy(config: dict[str, Any]) -> str:
    source = executable_path()
    if not getattr(sys, "frozen", False):
        raise RuntimeError("请先构建单文件 EXE，再运行部署。")
    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
    STOP_PATH.write_text("stop", encoding="ascii")
    remove_startup_entries()
    if not wait_for_worker_stop(20):
        force_stop_installed_worker()
        if not wait_for_worker_stop(5):
            log("Existing worker did not release cleanly before update; continuing after force stop", level="WARN")
    if source != INSTALLED_EXE:
        temp_exe = INSTALLED_EXE.with_suffix(".new")
        shutil.copy2(source, temp_exe)
        try:
            os.replace(temp_exe, INSTALLED_EXE)
        except PermissionError:
            force_stop_installed_worker()
            time.sleep(1)
            os.replace(temp_exe, INSTALLED_EXE)
    save_config(config)
    STOP_PATH.unlink(missing_ok=True)
    method = register_startup(INSTALLED_EXE)
    register_protocol(INSTALLED_EXE)
    start_installed_worker()
    return method


def uninstall() -> None:
    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)
    STOP_PATH.write_text("stop", encoding="ascii")
    remove_startup_entries()
    unregister_protocol()
    if not wait_for_worker_stop(10):
        force_stop_installed_worker()


def show_installer() -> int:
    import tkinter as tk
    from tkinter import messagebox, ttk

    root = tk.Tk()
    root.title(APP_NAME)
    root.geometry("700x520")
    root.resizable(False, False)
    root.configure(bg="#f4f6f8")

    existing: dict[str, Any] = {}
    if CONFIG_PATH.exists():
        try:
            existing = load_config()
        except Exception:
            existing = {}

    base_url = tk.StringVar(value=str(existing.get("app_base_url") or DEFAULT_APP_URL))
    token = tk.StringVar(value=str(existing.get("agent_token") or bundled_agent_token()))
    poll_seconds = tk.StringVar(value=str(existing.get("cloud_poll_seconds") or 15))
    source_home_root = tk.StringVar(value=str(existing.get("source_home_root") or str(Path.home())))
    source_public_root = tk.StringVar(value=str(existing.get("source_public_root") or ""))
    legacy_enabled = tk.BooleanVar(value=bool(existing.get("legacy_backup_enabled", True)))
    status = tk.StringVar(value="准备部署")

    style = ttk.Style(root)
    style.configure("Title.TLabel", font=("Segoe UI", 18, "bold"), background="#f4f6f8")
    style.configure("Body.TLabel", font=("Microsoft YaHei UI", 10), background="#f4f6f8")

    frame = ttk.Frame(root, padding=24)
    frame.pack(fill="both", expand=True)
    ttk.Label(frame, text="模型同步统一 Agent", style="Title.TLabel").grid(row=0, column=0, columnspan=2, sticky="w")
    ttk.Label(frame, text="部署后无感运行，同时处理妙搭模型上传和原模型备份任务。", style="Body.TLabel").grid(row=1, column=0, columnspan=2, sticky="w", pady=(4, 20))

    ttk.Label(frame, text="Agent API 地址").grid(row=2, column=0, sticky="w", pady=8)
    ttk.Entry(frame, textvariable=base_url, width=64).grid(row=2, column=1, sticky="ew", pady=8)
    ttk.Label(frame, text="Agent 访问令牌").grid(row=3, column=0, sticky="w", pady=8)
    ttk.Entry(frame, textvariable=token, width=64, show="*").grid(row=3, column=1, sticky="ew", pady=8)
    ttk.Label(frame, text="上传轮询间隔（秒）").grid(row=4, column=0, sticky="w", pady=8)
    ttk.Entry(frame, textvariable=poll_seconds, width=12).grid(row=4, column=1, sticky="w", pady=8)
    ttk.Label(frame, text="Home 区搜索根目录").grid(row=5, column=0, sticky="w", pady=8)
    ttk.Entry(frame, textvariable=source_home_root, width=64).grid(row=5, column=1, sticky="ew", pady=8)
    ttk.Label(frame, text="Public 区搜索根目录").grid(row=6, column=0, sticky="w", pady=8)
    ttk.Entry(frame, textvariable=source_public_root, width=64).grid(row=6, column=1, sticky="ew", pady=8)
    ttk.Checkbutton(frame, text="同时运行原模型备份 Agent", variable=legacy_enabled).grid(row=7, column=1, sticky="w", pady=8)

    status_label = ttk.Label(frame, textvariable=status, foreground="#475569")
    status_label.grid(row=8, column=0, columnspan=2, sticky="w", pady=(18, 10))

    def do_deploy() -> None:
        try:
            interval = int(poll_seconds.get())
            if interval < 5:
                raise ValueError("轮询间隔不能小于 5 秒")
            url = normalize_base_url(base_url.get())
            if not url.startswith("https://") and not url.startswith("http://127.0.0.1"):
                raise ValueError("Agent API 地址必须使用 HTTPS")
            status.set("正在部署并启动后台 Agent...")
            root.update_idletasks()
            method = deploy({
                "app_base_url": url,
                "agent_token": token.get().strip(),
                "agent_id": socket.gethostname(),
                "owner_user_id": str(existing.get("owner_user_id") or ""),
                "owner_name": str(existing.get("owner_name") or ""),
                "source_home_root": source_home_root.get().strip(),
                "source_public_root": source_public_root.get().strip(),
                "cloud_poll_seconds": interval,
                "cloud_poll_enabled": False,
                "legacy_backup_enabled": legacy_enabled.get(),
                "legacy_backup_interval_seconds": 300,
            })
            status.set(f"部署成功：{method}")
            messagebox.showinfo("部署成功", f"统一 Agent 已部署并启动。\n\n安装目录：{INSTALL_ROOT}\n启动方式：{method}")
            root.destroy()
        except Exception as exc:
            status.set("部署失败")
            messagebox.showerror("部署失败", str(exc))

    def do_uninstall() -> None:
        if not messagebox.askyesno("确认卸载", "确定停止并取消统一 Agent 的开机启动吗？"):
            return
        uninstall()
        status.set("已停止并取消开机启动")
        messagebox.showinfo("完成", "统一 Agent 已停止，开机启动已移除。配置和日志仍保留在安装目录。")

    buttons = ttk.Frame(frame)
    buttons.grid(row=9, column=0, columnspan=2, sticky="e", pady=(12, 0))
    ttk.Button(buttons, text="卸载", command=do_uninstall).pack(side="left", padx=(0, 10))
    ttk.Button(buttons, text="部署 / 更新", command=do_deploy).pack(side="left")
    frame.columnconfigure(1, weight=1)
    root.mainloop()
    return 0


def handle_protocol(url: str) -> int:
    parsed = urlparse(url)
    action = (parsed.netloc or parsed.path or "wake").strip("/").lower()
    params = parse_qs(parsed.query)
    log(f"Protocol action received: {action}")
    config = load_config() if CONFIG_PATH.exists() else default_config()
    owner_user_id = unquote((params.get("ownerUserId") or [""])[0]).strip()
    owner_name = unquote((params.get("ownerName") or [""])[0]).strip()
    owner_changed = apply_protocol_owner(config, action, owner_user_id, owner_name)
    if action in {"bind", "wake"} and owner_user_id:
        save_config(config)
        log(f"Agent bound to owner {owner_user_id or '-'} by {action}")
    if not INSTALLED_EXE.exists():
        log("Protocol wake requested before Agent was installed", level="ERROR")
        return 2
    if action == "export":
        log("Legacy export protocol ignored; use browser bridge export API", level="WARN")
        start_installed_worker()
        return 0
    if action in {"bind", "wake"}:
        if owner_changed or worker_lock_is_free():
            restart_installed_worker()
        else:
            start_installed_worker()
    else:
        start_installed_worker()
    return 0


def self_test() -> int:
    import modelsync_agent

    assert normalize_base_url("https://example.com/") == "https://example.com"
    assert resolve_source_url("https://example.com/app/app_x", "/spark/object/a.prt") == "https://example.com/spark/object/a.prt"
    assert urlparse("ensmodelsyncagent://wake?ownerUserId=u").netloc == "wake"
    assert callable(modelsync_agent.run_agent_once)
    sample = {"batch_uid": "x", "batchUid": "y"}
    assert row_value(sample, "batch_uid", "batchUid") == "x"
    assert parse_json_value('{"url":"https://example.com/a"}')["url"].startswith("https://")
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / "sample.bin"
        path.write_bytes(b"model-sync-agent")
        assert sha256_file(path) == hashlib.sha256(b"model-sync-agent").hexdigest()
        upload_file = Path(temp) / "01_valid_all_pass" / "DEMO-DM001-A0001.prt"
        upload_file.parent.mkdir(parents=True, exist_ok=True)
        upload_file.write_bytes(b"demo")
        worker = CloudUploadWorker({
            "app_base_url": "https://example.com/app/app_x",
            "agent_token": "",
            "agent_id": "machine",
            "owner_user_id": "user-1",
            "source_home_root": temp,
        })
        assert worker.resolve_agent_local_source({
            "type": "agent_local_folder",
            "relativePath": "01_valid_all_pass/DEMO-DM001-A0001.prt",
            "sourceScope": "home",
        }, {}) == upload_file
    print("SELF_TEST_OK")
    return 0


def main() -> int:
    sanitize_tls_environment()
    parser = argparse.ArgumentParser(prog="ENSModelSyncAgent")
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--worker-once", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--protocol")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.protocol:
        return handle_protocol(args.protocol)
    if args.worker or args.worker_once:
        return run_worker(once=args.worker_once)
    return show_installer()


if __name__ == "__main__":
    raise SystemExit(main())
