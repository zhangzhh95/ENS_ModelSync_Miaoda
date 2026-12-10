import json
import os
import stat
import tempfile
import unittest
from pathlib import Path

from agent.unified_agent import (
    CLOUD_HEARTBEAT_CAPABILITIES,
    AgentApi,
    CloudUploadWorker,
    apply_protocol_owner,
    display_model_version,
    folder_manifest,
    format_heartbeat_action,
    normalize_base_url,
    resolve_source_url,
    selected_file_path,
    sha256_file,
)


class AgentMetadataTests(unittest.TestCase):
    def test_preserves_app_path_for_agent_api(self):
        base_url = "http://localhost:3002/app/app_test/"
        self.assertEqual(normalize_base_url(base_url), "http://localhost:3002/app/app_test")
        self.assertEqual(AgentApi(base_url, "").base_url, "http://localhost:3002/app/app_test")

    def test_migrates_legacy_production_origin_to_app_path(self):
        self.assertEqual(
            normalize_base_url("https://ylhhztcaf3.aiforce.cloud"),
            "https://ylhhztcaf3.aiforce.cloud/app/app_4kdhcp0vhyv59",
        )

    def test_resolves_platform_source_from_origin_root(self):
        self.assertEqual(
            resolve_source_url("https://example.com/app/app_test", "/spark/object/a.prt"),
            "https://example.com/spark/object/a.prt",
        )

    def test_heartbeat_metadata_fits_legacy_column(self):
        value = format_heartbeat_action("local_e2e_ready")
        self.assertLessEqual(len(value), 128)
        self.assertIn("v=", value)
        for capability in CLOUD_HEARTBEAT_CAPABILITIES:
            self.assertIn(capability, value)

    def test_formats_model_version_sequence(self):
        self.assertEqual(display_model_version(1), "1.0")
        self.assertEqual(display_model_version(10), "1.9")
        self.assertEqual(display_model_version(11), "2.0")

    def test_wake_protocol_binds_owner_and_is_idempotent(self):
        config = {"agent_id": "PC-01", "owner_user_id": "", "owner_name": ""}
        self.assertTrue(apply_protocol_owner(config, "wake", "ou_user_1", "张三"))
        self.assertEqual(config["owner_user_id"], "ou_user_1")
        self.assertEqual(config["owner_name"], "张三")
        self.assertFalse(apply_protocol_owner(config, "wake", "ou_user_1", "张三"))


class UploadExecutionGuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.public_root = self.root / "public"
        self.backup_root = self.root / "backup"
        self.source_root = self.root / "source"
        self.public_root.mkdir()
        self.source_root.mkdir()
        self.worker = CloudUploadWorker({"app_base_url": "http://127.0.0.1", "agent_token": ""})
        self.config = {
            "publicRoot": str(self.public_root),
            "backupRoot": str(self.backup_root),
            "relPath": "DEMO\\DM001",
        }
        self.snapshot = {"batchUid": "test_batch", "decisions": {}}

    def tearDown(self):
        for path in self.root.rglob("*"):
            try:
                os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
            except OSError:
                pass
        self.temp.cleanup()

    def file_row(self, source: Path, destination: Path, expected_source_hash: str, expected_dest_hash: str = ""):
        return {
            "id": "00000000-0000-0000-0000-000000000001",
            "model_key": "DEMO-DM001-P0001",
            "file_name": destination.name,
            "source_file_ref": json.dumps({"type": "agent_local_folder", "path": str(source)}),
            "expected_dest_path": str(destination),
            "expected_source_hash": expected_source_hash,
            "expected_dest_hash": expected_dest_hash,
            "transfer_action": "local_upload",
        }

    def test_rejects_source_changed_after_precheck(self):
        source = self.source_root / "model.prt"
        source.write_bytes(b"changed")
        destination = self.public_root / "DEMO" / "DM001" / "model.prt"
        row = self.file_row(source, destination, "0" * 64)
        with self.assertRaisesRegex(RuntimeError, "source hash changed after precheck"):
            self.worker.process_file(row, self.snapshot, self.config)
        self.assertFalse(destination.exists())

    def test_rejects_unexpected_existing_destination(self):
        source = self.source_root / "model.prt"
        source.write_bytes(b"new")
        destination = self.public_root / "DEMO" / "DM001" / "model.prt"
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"unexpected")
        row = self.file_row(source, destination, sha256_file(source))
        with self.assertRaisesRegex(RuntimeError, "refusing unconfirmed overwrite"):
            self.worker.process_file(row, self.snapshot, self.config)
        self.assertEqual(destination.read_bytes(), b"unexpected")

    def test_backs_up_confirmed_destination_before_replace(self):
        source = self.source_root / "model.prt"
        source.write_bytes(b"new-version")
        destination = self.public_root / "DEMO" / "DM001" / "model.prt"
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"old-version")
        old_hash = sha256_file(destination)
        row = self.file_row(source, destination, sha256_file(source), old_hash)

        result = self.worker.process_file(row, self.snapshot, self.config)

        self.assertEqual(result["status"], "success")
        self.assertEqual(destination.read_bytes(), b"new-version")
        backup = self.backup_root / "DEMO" / "DM001" / "pre_overwrite" / "test_batch" / "model.prt"
        self.assertEqual(backup.read_bytes(), b"old-version")

    def test_local_scope_searches_home_and_public_roots_and_uses_precheck_hash(self):
        home_root = self.root / "home"
        shared_root = self.root / "shared"
        relative_path = Path("SelectedModel") / "model.prt"
        (home_root / relative_path).parent.mkdir(parents=True)
        (shared_root / relative_path).parent.mkdir(parents=True)
        (home_root / relative_path).write_bytes(b"wrong-copy")
        expected_source = shared_root / relative_path
        expected_source.write_bytes(b"selected-copy")

        found = self.worker.search_relative_source(
            str(relative_path),
            "local",
            {
                "sourceHomeRoot": str(home_root),
                "sourcePublicRoot": str(shared_root),
            },
            sha256_file(expected_source),
        )

        self.assertEqual(found, expected_source)

    def test_native_folder_selection_resolves_exact_selected_file(self):
        selected_root = self.root / "SelectedModel"
        source = selected_root / "nested" / "model.prt"
        source.parent.mkdir(parents=True)
        source.write_bytes(b"selected-copy")
        manifest = folder_manifest(selected_root, "selection-1")

        self.assertEqual(len(manifest), 1)
        source_ref = json.loads(manifest[0]["sourceFileRef"])
        worker = CloudUploadWorker({
            "app_base_url": "http://127.0.0.1",
            "agent_token": "",
            "_source_selections": {"selection-1": str(selected_root)},
        })
        found = worker.resolve_agent_local_source(source_ref, {}, sha256_file(source))

        self.assertEqual(found, source)
        self.assertEqual(selected_file_path(selected_root, manifest[0]["relativePath"]), source)


if __name__ == "__main__":
    unittest.main()
