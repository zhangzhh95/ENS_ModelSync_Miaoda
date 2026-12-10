CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS ms_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feishu_open_id varchar(128) NOT NULL UNIQUE,
  feishu_user_id varchar(128),
  email varchar(255),
  display_name varchar(255) NOT NULL,
  role varchar(32) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_config (
  key varchar(128) PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by varchar(255)
);

CREATE TABLE IF NOT EXISTS ms_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(255) NOT NULL,
  code varchar(64) NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  allowed_extensions_json text NOT NULL DEFAULT '[".prt"]',
  member_policy_initialized boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_systems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES ms_projects(id),
  name varchar(255) NOT NULL,
  code varchar(16) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(project_id, code)
);

CREATE TABLE IF NOT EXISTS ms_subsystems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  system_id uuid NOT NULL REFERENCES ms_systems(id),
  name varchar(255) NOT NULL,
  code varchar(16) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(system_id, code)
);

CREATE TABLE IF NOT EXISTS ms_project_members (
  project_id uuid NOT NULL REFERENCES ms_projects(id),
  user_id uuid NOT NULL REFERENCES ms_users(id),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by varchar(255),
  PRIMARY KEY(project_id, user_id)
);

CREATE TABLE IF NOT EXISTS ms_number_state (
  project_code varchar(64) NOT NULL,
  system_code varchar(16) NOT NULL,
  subsystem_code varchar(16) NOT NULL,
  model_type varchar(32) NOT NULL,
  last_seq integer NOT NULL DEFAULT 0,
  lock_version integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by varchar(255) NOT NULL,
  PRIMARY KEY(project_code, system_code, subsystem_code, model_type)
);

CREATE TABLE IF NOT EXISTS ms_number_requests (
  request_key varchar(128) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES ms_users(id),
  project_id uuid NOT NULL REFERENCES ms_projects(id),
  system_id uuid NOT NULL REFERENCES ms_systems(id),
  subsystem_id uuid REFERENCES ms_subsystems(id),
  model_type varchar(32) NOT NULL,
  requested_count integer NOT NULL,
  status varchar(32) NOT NULL,
  numbers_json text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS ms_number_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key varchar(128) UNIQUE,
  project_code varchar(64) NOT NULL,
  project_name varchar(255) NOT NULL,
  system_code varchar(16) NOT NULL,
  system_name varchar(255) NOT NULL,
  subsystem_code varchar(16) NOT NULL,
  subsystem_name varchar(255) NOT NULL,
  model_type varchar(32) NOT NULL,
  start_seq integer NOT NULL,
  end_seq integer NOT NULL,
  count integer NOT NULL,
  numbers_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by varchar(255) NOT NULL
);

CREATE TABLE IF NOT EXISTS ms_model_manage_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES ms_users(id),
  project_code varchar(64) NOT NULL,
  project_name varchar(255) NOT NULL,
  system_code varchar(16) NOT NULL,
  system_name varchar(255) NOT NULL,
  subsystem_code varchar(16) NOT NULL,
  subsystem_name varchar(255) NOT NULL,
  parent_component_id uuid,
  name varchar(255) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_model_manage_masters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES ms_users(id),
  model_number varchar(255) NOT NULL,
  project_code varchar(64) NOT NULL,
  project_name varchar(255) NOT NULL,
  system_code varchar(16) NOT NULL,
  system_name varchar(255) NOT NULL,
  subsystem_code varchar(16) NOT NULL,
  subsystem_name varchar(255) NOT NULL,
  model_type varchar(32) NOT NULL,
  description text NOT NULL DEFAULT '',
  status varchar(32) NOT NULL DEFAULT 'Create',
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_user_id, model_number)
);

CREATE TABLE IF NOT EXISTS ms_model_manage_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES ms_users(id),
  component_id uuid NOT NULL REFERENCES ms_model_manage_components(id),
  master_id uuid NOT NULL REFERENCES ms_model_manage_masters(id),
  is_master_node boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_upload_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_uid varchar(128) NOT NULL UNIQUE,
  target_project_code varchar(64) NOT NULL,
  target_project_name varchar(255) NOT NULL,
  target_system_code varchar(16) NOT NULL,
  target_system_name varchar(255) NOT NULL,
  target_subsystem_code varchar(16) NOT NULL,
  target_subsystem_name varchar(255) NOT NULL,
  submitted_by_user_id uuid NOT NULL REFERENCES ms_users(id),
  submitted_by_name varchar(255) NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at timestamptz,
  finished_at timestamptz,
  status varchar(32) NOT NULL,
  source_scope varchar(32) NOT NULL DEFAULT 'public',
  required_agent_id varchar(128),
  fallback_to_owner_agent boolean NOT NULL DEFAULT false,
  top_model_name varchar(512) NOT NULL,
  change_note text NOT NULL,
  total_files integer NOT NULL DEFAULT 0,
  success_files integer NOT NULL DEFAULT 0,
  skipped_files integer NOT NULL DEFAULT 0,
  failed_files integer NOT NULL DEFAULT 0,
  redundant_candidates integer NOT NULL DEFAULT 0,
  quarantined_files integer NOT NULL DEFAULT 0,
  deleted_files integer NOT NULL DEFAULT 0,
  agent_id varchar(128),
  error_message text,
  precheck_snapshot_json jsonb
);

CREATE TABLE IF NOT EXISTS ms_upload_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_uid varchar(128) NOT NULL REFERENCES ms_upload_batches(batch_uid),
  model_key varchar(255) NOT NULL,
  file_name varchar(512) NOT NULL,
  file_ext varchar(32) NOT NULL,
  file_kind varchar(32) NOT NULL,
  source_file_ref text NOT NULL,
  expected_dest_path text NOT NULL,
  file_size bigint,
  source_mtime double precision,
  file_hash varchar(128),
  version integer,
  precheck_status varchar(32) NOT NULL,
  precheck_message text,
  status varchar(32) NOT NULL,
  message text,
  imported_at timestamptz,
  imported_by varchar(255)
);

CREATE TABLE IF NOT EXISTS ms_model_versions (
  model_key varchar(255) NOT NULL,
  version integer NOT NULL,
  file_hash varchar(128),
  size bigint,
  mtime double precision,
  dest_path text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  imported_by varchar(255) NOT NULL,
  batch_uid varchar(128),
  file_name varchar(512),
  PRIMARY KEY(model_key, version)
);

CREATE TABLE IF NOT EXISTS ms_backup_jobs (
  job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_uid varchar(128),
  rel_path text NOT NULL,
  src_path text NOT NULL,
  dst_root text NOT NULL,
  snapshot_name varchar(255),
  status varchar(32) NOT NULL,
  total_files integer,
  total_bytes bigint,
  copied_files integer,
  copied_bytes bigint,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at timestamptz,
  finished_at timestamptz,
  heartbeat_at timestamptz,
  worker_id varchar(128),
  error_message text
);

CREATE TABLE IF NOT EXISTS ms_agent_leases (
  lease_name varchar(128) PRIMARY KEY,
  holder_id varchar(128) NOT NULL,
  expires_at_epoch bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ms_agent_heartbeats (
  agent_id varchar(128) PRIMARY KEY,
  owner_user_id varchar(255),
  owner_name varchar(255),
  last_seen_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_action varchar(128) NOT NULL,
  last_error text
);

CREATE TABLE IF NOT EXISTS ms_quarantine_batches (
  batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_uid varchar(128) NOT NULL,
  rel_path text NOT NULL,
  quarantine_path text NOT NULL,
  created_by varchar(255) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at_epoch bigint NOT NULL,
  status varchar(32) NOT NULL
);

CREATE TABLE IF NOT EXISTS ms_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action varchar(128) NOT NULL,
  level varchar(32) NOT NULL,
  user_id uuid,
  user_name varchar(255),
  role varchar(32),
  object_type varchar(128),
  object_id varchar(255),
  message text NOT NULL,
  context_json jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ms_upload_files_batch ON ms_upload_files(batch_uid);
CREATE INDEX IF NOT EXISTS idx_ms_upload_files_model ON ms_upload_files(model_key);
CREATE INDEX IF NOT EXISTS idx_ms_upload_batches_status ON ms_upload_batches(status);
CREATE INDEX IF NOT EXISTS idx_ms_upload_batches_required_agent ON ms_upload_batches(required_agent_id);
CREATE INDEX IF NOT EXISTS idx_ms_backup_jobs_status ON ms_backup_jobs(status);
CREATE INDEX IF NOT EXISTS idx_ms_model_manage_components_owner ON ms_model_manage_components(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_owner ON ms_model_manage_nodes(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_component ON ms_model_manage_nodes(component_id);
