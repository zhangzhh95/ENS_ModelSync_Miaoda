BEGIN;

ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS source_scope varchar(32) NOT NULL DEFAULT 'public';
ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS required_agent_id varchar(128);
ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS fallback_to_owner_agent boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_ms_upload_batches_required_agent ON ms_upload_batches(required_agent_id);

ALTER TABLE ms_agent_heartbeats ADD COLUMN IF NOT EXISTS owner_user_id varchar(255);
ALTER TABLE ms_agent_heartbeats ADD COLUMN IF NOT EXISTS owner_name varchar(255);

ALTER TABLE ms_model_manage_nodes ADD COLUMN IF NOT EXISTS parent_node_id uuid;
CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_parent ON ms_model_manage_nodes(parent_node_id);

ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS expected_source_hash varchar(128);
ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS expected_dest_hash varchar(128);
ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS transfer_action varchar(32) NOT NULL DEFAULT 'local_upload';
ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS origin_path text;

CREATE TABLE IF NOT EXISTS ms_subsystem_uploaders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_key varchar(128) NOT NULL,
  system_id uuid NOT NULL,
  subsystem_id uuid,
  user_id uuid NOT NULL,
  created_by varchar(255),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS ms_subsystem_uploaders_scope_user_uq
  ON ms_subsystem_uploaders(scope_key, user_id);
CREATE INDEX IF NOT EXISTS idx_ms_subsystem_uploaders_user ON ms_subsystem_uploaders(user_id);

CREATE TABLE IF NOT EXISTS ms_model_baselines (
  model_key varchar(255) PRIMARY KEY,
  project_code varchar(64) NOT NULL,
  system_code varchar(16) NOT NULL,
  subsystem_code varchar(16) NOT NULL,
  file_name varchar(512) NOT NULL,
  file_hash varchar(128) NOT NULL,
  file_size bigint,
  dest_path text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  batch_uid varchar(128),
  established_by varchar(255),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_model_deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_project_code varchar(64) NOT NULL,
  target_system_code varchar(16) NOT NULL,
  target_subsystem_code varchar(16) NOT NULL,
  model_key varchar(255) NOT NULL,
  file_name varchar(512) NOT NULL,
  file_hash varchar(128) NOT NULL,
  file_size bigint,
  dest_path text NOT NULL,
  baseline_model_key varchar(255),
  is_provisional boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  batch_uid varchar(128),
  deployed_by varchar(255),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS ms_model_deployments_target_model_uq
  ON ms_model_deployments(target_project_code, target_system_code, target_subsystem_code, model_key);
CREATE INDEX IF NOT EXISTS idx_ms_model_deployments_model ON ms_model_deployments(model_key);

COMMIT;
