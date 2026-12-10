BEGIN;

INSERT INTO ms_model_deployments(
  target_project_code, target_system_code, target_subsystem_code, model_key, file_name,
  file_hash, file_size, dest_path, baseline_model_key, is_provisional, version, batch_uid, deployed_by
)
SELECT DISTINCT ON (ub.target_project_code, ub.target_system_code, ub.target_subsystem_code, uf.model_key)
  ub.target_project_code,
  ub.target_system_code,
  ub.target_subsystem_code,
  uf.model_key,
  uf.file_name,
  uf.file_hash,
  uf.file_size,
  uf.expected_dest_path,
  CASE WHEN uf.model_key ~ '^[A-Z0-9]+-[A-Z]{2}[A-Z0-9]{3,4}-[APS][0-9]{4}$' THEN uf.model_key ELSE NULL END,
  CASE WHEN uf.model_key ~ '^[A-Z0-9]+-[A-Z]{2}[A-Z0-9]{3,4}-[APS][0-9]{4}$' THEN
    split_part(uf.model_key, '-', 1) <> ub.target_project_code
    OR substring(split_part(uf.model_key, '-', 2) from 1 for 2) <> ub.target_system_code
    OR substring(split_part(uf.model_key, '-', 2) from 3) <> ub.target_subsystem_code
  ELSE false END,
  COALESCE(uf.version, 1),
  ub.batch_uid,
  ub.submitted_by_name
FROM ms_upload_files uf
JOIN ms_upload_batches ub ON ub.batch_uid=uf.batch_uid
WHERE uf.status IN ('success', 'skipped')
  AND COALESCE(uf.file_hash, '') <> ''
  AND COALESCE(uf.expected_dest_path, '') <> ''
ORDER BY ub.target_project_code, ub.target_system_code, ub.target_subsystem_code, uf.model_key,
  uf.imported_at DESC NULLS LAST, ub.submitted_at DESC
ON CONFLICT(target_project_code, target_system_code, target_subsystem_code, model_key) DO NOTHING;

INSERT INTO ms_model_baselines(
  model_key, project_code, system_code, subsystem_code, file_name, file_hash, file_size,
  dest_path, version, batch_uid, established_by
)
SELECT DISTINCT ON (d.model_key)
  d.model_key,
  d.target_project_code,
  d.target_system_code,
  d.target_subsystem_code,
  d.file_name,
  d.file_hash,
  d.file_size,
  d.dest_path,
  d.version,
  d.batch_uid,
  d.deployed_by
FROM ms_model_deployments d
WHERE d.model_key ~ '^[A-Z0-9]+-[A-Z]{2}[A-Z0-9]{3,4}-[APS][0-9]{4}$'
  AND d.is_provisional=false
  AND split_part(d.model_key, '-', 1)=d.target_project_code
  AND substring(split_part(d.model_key, '-', 2) from 1 for 2)=d.target_system_code
  AND substring(split_part(d.model_key, '-', 2) from 3)=d.target_subsystem_code
ORDER BY d.model_key, d.version DESC, d.updated_at DESC
ON CONFLICT(model_key) DO NOTHING;

INSERT INTO ms_config(key, value, updated_at)
VALUES('upload_rules_v2_schema_backfill_done', '1', CURRENT_TIMESTAMP)
ON CONFLICT(key) DO UPDATE SET value='1', updated_at=CURRENT_TIMESTAMP;

COMMIT;
