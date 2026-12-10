# Upload Rules V2 Handoff

## Scope

This release changes subsystem upload authorization, cross-subsystem model handling, hash verification, baseline reuse, and Agent overwrite protection. UI styling outside these flows is unchanged.

## Rules

1. Every second-level subsystem, including system-level `000`, has one or more upload owners.
2. Only an owner of the target subsystem may submit an upload. Model-number requester ownership does not grant upload permission.
3. A model uploaded to its model-number subsystem is an owner-scope upload and may establish or update the official baseline.
4. A cross-subsystem model without an official baseline requires explicit confirmation and is stored as a provisional deployment in the target subsystem.
5. When a cross-subsystem model matches an existing official baseline by SHA-256, the local file is ignored and the Agent copies the official baseline to the target subsystem.
6. When a cross-subsystem model differs from an existing official baseline, the local file is blocked. The user may use the official baseline or cancel and request a new model number.
7. When an owner later establishes the first official baseline and provisional copies already exist, matching copies are informational; differing copies require explicit owner confirmation.

## Hash And Agent Contract

- The browser computes SHA-256 in chunks and sends only file metadata and hashes during precheck. Source file content is not uploaded to Miaoda.
- The Agent advertises capability `upload_rules_v2` and version `2026.07.21-upload-rules.2`.
- The Agent re-hashes the source immediately before execution and rejects stale source snapshots.
- The Agent rejects paths outside configured roots, unexpected destination files, and destination hashes changed after precheck.
- A confirmed replacement first copies the destination into `pre_overwrite/<batchUid>/` under the backup root and verifies the backup hash.
- Old Agents may remain visible in heartbeat history but cannot claim V2 upload tasks. The UI identifies an online old Agent and requires redeployment.

## Data Model

- `ms_subsystem_uploaders`: target subsystem to permitted user mappings.
- `ms_model_baselines`: one official baseline per managed model number.
- `ms_model_deployments`: one current deployment per target subsystem and model number, including provisional state.
- `ms_upload_files`: adds expected source hash, expected destination hash, transfer action, and baseline origin path.
- `ms_config.upload_rules_v2_schema_backfill_done`: one-time legacy baseline/deployment migration marker after the V2 schema is present.
- `server/database/migrations/20260721_upload_rules_v2.sql`: idempotent DDL applied to development through Miaoda `apps +db-execute`, then promoted to online through a Miaoda release.
- `server/database/migrations/20260721_upload_rules_v2_backfill.sql`: idempotent legacy deployment/baseline backfill promoted to online through Miaoda DML execution.

The project configuration workbook keeps its Windows-compatible main sheet and adds an `上传负责人` sheet for review and backup.

## API And UI

- `PUT /api/model-sync/subsystem-uploaders` saves owners for a system-level or second-level subsystem.
- Project Configuration > System Configuration saves first-level system information and its owners in one action; these users own the system-level `000` upload scope.
- Project Configuration > Subsystem Configuration saves second-level system information and its owners in one action. The table shows a read-only owner summary with edit and guarded delete actions.
- The subsystem table remains empty until a first-level system is selected, then shows only that system's second-level systems.
- Both owner selectors list every enabled user from User Management in a searchable multi-select popover. Table rows show only a compact selected-user summary; assigning a non-superadmin owner automatically adds that user to the corresponding project membership in the same transaction.
- Batch workbook and paste import support `一级系统负责人` and `二级系统负责人` columns. Names or enterprise emails are accepted and multiple users use common Chinese or ASCII separators.
- Upload target selectors only expose scopes assigned to the current user.
- Precheck presents separate decisions for missing baselines, matching baselines, conflicting baselines, and provisional conflicts.
- Help content documents the owner, hash, baseline, and Agent rules.

## Verification

- TypeScript server and client type checks.
- Five rule-classification tests covering owner upload and all cross-subsystem branches.
- Three Agent execution tests covering stale source rejection, unexpected destination rejection, and verified pre-overwrite backup.
- Windows preview script verifies a Superadmin session and the DEMO project through the local backend.
