/** auto generated, do not edit */
import { pgTable, uuid, varchar, text, customType, boolean, integer, bigint, doublePrecision, jsonb, primaryKey, uniqueIndex, index } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

export const userProfile = customType<{
  data: string;
  driverData: string;
}>({
  dataType() {
    return 'user_profile';
  },
  toDriver(value: string) {
    return sql`ROW(${value})::user_profile`;
  },
  fromDriver(value: string) {
    const [userId] = value.slice(1, -1).split(',');
    return userId.trim();
  },
});

export type FileAttachment = {
  bucket_id: string;
  file_path: string;
};

export const fileAttachment = customType<{
  data: FileAttachment;
  driverData: string;
}>({
  dataType() {
    return 'file_attachment';
  },
  toDriver(value: FileAttachment) {
    return sql`ROW(${value.bucket_id},${value.file_path})::file_attachment`;
  },
  fromDriver(value: string): FileAttachment {
    const [bucketId, filePath] = value.slice(1, -1).split(',');
    return { bucket_id: bucketId.trim(), file_path: filePath.trim() };
  },
});

export const customTimestamptz = customType<{
  data: Date;
  driverData: string;
  config: { precision?: number};
}>({
  dataType(config) {
    const precision = typeof config?.precision !== 'undefined'
      ? ` (${config.precision})`
      : '';
    return `timestamptz${precision}`;
  },
  toDriver(value: Date | string | number){
    if(value == null) return value as any;
    if (typeof value === 'number') {
      return new Date(value).toISOString();
    }
    if(typeof value === 'string') {
      return value;
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    throw new Error('Invalid timestamp value');
  },
  fromDriver(value: string | Date): Date {
    if(value instanceof Date) return value;
    return new Date(value);
  },
});

/**
 * Model Sync Manager tables.
 */
export const users = pgTable("ms_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  feishuOpenId: varchar("feishu_open_id", { length: 128 }).notNull().unique(),
  feishuUserId: varchar("feishu_user_id", { length: 128 }),
  email: varchar("email", { length: 255 }),
  displayName: varchar("display_name", { length: 255 }).notNull(),
  role: varchar("role", { length: 32 }).notNull(),
  enabled: boolean("enabled").default(true).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

export const config = pgTable("ms_config", {
  key: varchar("key", { length: 128 }).primaryKey(),
  value: text("value").notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedBy: varchar("updated_by", { length: 255 }),
});

export const projects = pgTable("ms_projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  isActive: boolean("is_active").default(true).notNull(),
  allowedExtensionsJson: text("allowed_extensions_json").default('[".prt"]').notNull(),
  memberPolicyInitialized: boolean("member_policy_initialized").default(false).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

export const systems = pgTable("ms_systems", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 16 }).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  projectCodeUnique: uniqueIndex("ms_systems_project_code_uq").on(table.projectId, table.code),
}));

export const subsystems = pgTable("ms_subsystems", {
  id: uuid("id").defaultRandom().primaryKey(),
  systemId: uuid("system_id").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 16 }).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  systemCodeUnique: uniqueIndex("ms_subsystems_system_code_uq").on(table.systemId, table.code),
}));

export const projectMembers = pgTable("ms_project_members", {
  projectId: uuid("project_id").notNull(),
  userId: uuid("user_id").notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  createdBy: varchar("created_by", { length: 255 }),
}, (table) => ({
  pk: primaryKey({ columns: [table.projectId, table.userId] }),
}));

export const subsystemUploaders = pgTable("ms_subsystem_uploaders", {
  id: uuid("id").defaultRandom().primaryKey(),
  scopeKey: varchar("scope_key", { length: 128 }).notNull(),
  systemId: uuid("system_id").notNull(),
  subsystemId: uuid("subsystem_id"),
  userId: uuid("user_id").notNull(),
  createdBy: varchar("created_by", { length: 255 }),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  scopeUserUnique: uniqueIndex("ms_subsystem_uploaders_scope_user_uq").on(table.scopeKey, table.userId),
  userIdx: index("idx_ms_subsystem_uploaders_user").on(table.userId),
}));

export const modelBaselines = pgTable("ms_model_baselines", {
  modelKey: varchar("model_key", { length: 255 }).primaryKey(),
  projectCode: varchar("project_code", { length: 64 }).notNull(),
  systemCode: varchar("system_code", { length: 16 }).notNull(),
  subsystemCode: varchar("subsystem_code", { length: 16 }).notNull(),
  fileName: varchar("file_name", { length: 512 }).notNull(),
  fileHash: varchar("file_hash", { length: 128 }).notNull(),
  fileSize: bigint("file_size", { mode: "number" }),
  destPath: text("dest_path").notNull(),
  version: integer("version").default(1).notNull(),
  batchUid: varchar("batch_uid", { length: 128 }),
  establishedBy: varchar("established_by", { length: 255 }),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

export const modelDeployments = pgTable("ms_model_deployments", {
  id: uuid("id").defaultRandom().primaryKey(),
  targetProjectCode: varchar("target_project_code", { length: 64 }).notNull(),
  targetSystemCode: varchar("target_system_code", { length: 16 }).notNull(),
  targetSubsystemCode: varchar("target_subsystem_code", { length: 16 }).notNull(),
  modelKey: varchar("model_key", { length: 255 }).notNull(),
  fileName: varchar("file_name", { length: 512 }).notNull(),
  fileHash: varchar("file_hash", { length: 128 }).notNull(),
  fileSize: bigint("file_size", { mode: "number" }),
  destPath: text("dest_path").notNull(),
  baselineModelKey: varchar("baseline_model_key", { length: 255 }),
  isProvisional: boolean("is_provisional").default(false).notNull(),
  version: integer("version").default(1).notNull(),
  batchUid: varchar("batch_uid", { length: 128 }),
  deployedBy: varchar("deployed_by", { length: 255 }),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  targetModelUnique: uniqueIndex("ms_model_deployments_target_model_uq").on(
    table.targetProjectCode, table.targetSystemCode, table.targetSubsystemCode, table.modelKey,
  ),
  modelIdx: index("idx_ms_model_deployments_model").on(table.modelKey),
}));

export const numberState = pgTable("ms_number_state", {
  projectCode: varchar("project_code", { length: 64 }).notNull(),
  systemCode: varchar("system_code", { length: 16 }).notNull(),
  subsystemCode: varchar("subsystem_code", { length: 16 }).notNull(),
  modelType: varchar("model_type", { length: 32 }).notNull(),
  lastSeq: integer("last_seq").default(0).notNull(),
  lockVersion: integer("lock_version").default(0).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedBy: varchar("updated_by", { length: 255 }).notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.projectCode, table.systemCode, table.subsystemCode, table.modelType] }),
}));

export const numberRequests = pgTable("ms_number_requests", {
  requestKey: varchar("request_key", { length: 128 }).primaryKey(),
  userId: uuid("user_id").notNull(),
  projectId: uuid("project_id").notNull(),
  systemId: uuid("system_id").notNull(),
  subsystemId: uuid("subsystem_id"),
  modelType: varchar("model_type", { length: 32 }).notNull(),
  requestedCount: integer("requested_count").notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  numbersJson: text("numbers_json"),
  errorMessage: text("error_message"),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  finishedAt: customTimestamptz("finished_at"),
});

export const numberBatches = pgTable("ms_number_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  requestKey: varchar("request_key", { length: 128 }).unique(),
  projectCode: varchar("project_code", { length: 64 }).notNull(),
  projectName: varchar("project_name", { length: 255 }).notNull(),
  systemCode: varchar("system_code", { length: 16 }).notNull(),
  systemName: varchar("system_name", { length: 255 }).notNull(),
  subsystemCode: varchar("subsystem_code", { length: 16 }).notNull(),
  subsystemName: varchar("subsystem_name", { length: 255 }).notNull(),
  modelType: varchar("model_type", { length: 32 }).notNull(),
  startSeq: integer("start_seq").notNull(),
  endSeq: integer("end_seq").notNull(),
  count: integer("count").notNull(),
  numbersJson: text("numbers_json").notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
});

export const modelManageComponents = pgTable("ms_model_manage_components", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerUserId: uuid("owner_user_id").notNull(),
  projectCode: varchar("project_code", { length: 64 }).notNull(),
  projectName: varchar("project_name", { length: 255 }).notNull(),
  systemCode: varchar("system_code", { length: 16 }).notNull(),
  systemName: varchar("system_name", { length: 255 }).notNull(),
  subsystemCode: varchar("subsystem_code", { length: 16 }).notNull(),
  subsystemName: varchar("subsystem_name", { length: 255 }).notNull(),
  parentComponentId: uuid("parent_component_id"),
  name: varchar("name", { length: 255 }).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  ownerIdx: index("idx_ms_model_manage_components_owner").on(table.ownerUserId),
}));

export const modelManageMasters = pgTable("ms_model_manage_masters", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerUserId: uuid("owner_user_id").notNull(),
  modelNumber: varchar("model_number", { length: 255 }).notNull(),
  projectCode: varchar("project_code", { length: 64 }).notNull(),
  projectName: varchar("project_name", { length: 255 }).notNull(),
  systemCode: varchar("system_code", { length: 16 }).notNull(),
  systemName: varchar("system_name", { length: 255 }).notNull(),
  subsystemCode: varchar("subsystem_code", { length: 16 }).notNull(),
  subsystemName: varchar("subsystem_name", { length: 255 }).notNull(),
  modelType: varchar("model_type", { length: 32 }).notNull(),
  description: text("description").default("").notNull(),
  status: varchar("status", { length: 32 }).default("Create").notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  ownerModelUnique: uniqueIndex("ms_model_manage_masters_owner_model_uq").on(table.ownerUserId, table.modelNumber),
}));

export const modelManageNodes = pgTable("ms_model_manage_nodes", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerUserId: uuid("owner_user_id").notNull(),
  componentId: uuid("component_id").notNull(),
  parentNodeId: uuid("parent_node_id"),
  masterId: uuid("master_id").notNull(),
  isMasterNode: boolean("is_master_node").default(false).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => ({
  ownerIdx: index("idx_ms_model_manage_nodes_owner").on(table.ownerUserId),
  componentIdx: index("idx_ms_model_manage_nodes_component").on(table.componentId),
  parentIdx: index("idx_ms_model_manage_nodes_parent").on(table.parentNodeId),
}));

export const uploadBatches = pgTable("ms_upload_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  batchUid: varchar("batch_uid", { length: 128 }).notNull().unique(),
  targetProjectCode: varchar("target_project_code", { length: 64 }).notNull(),
  targetProjectName: varchar("target_project_name", { length: 255 }).notNull(),
  targetSystemCode: varchar("target_system_code", { length: 16 }).notNull(),
  targetSystemName: varchar("target_system_name", { length: 255 }).notNull(),
  targetSubsystemCode: varchar("target_subsystem_code", { length: 16 }).notNull(),
  targetSubsystemName: varchar("target_subsystem_name", { length: 255 }).notNull(),
  submittedByUserId: uuid("submitted_by_user_id").notNull(),
  submittedByName: varchar("submitted_by_name", { length: 255 }).notNull(),
  submittedAt: customTimestamptz("submitted_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  startedAt: customTimestamptz("started_at"),
  finishedAt: customTimestamptz("finished_at"),
  status: varchar("status", { length: 32 }).notNull(),
  sourceScope: varchar("source_scope", { length: 32 }).default("public").notNull(),
  requiredAgentId: varchar("required_agent_id", { length: 128 }),
  fallbackToOwnerAgent: boolean("fallback_to_owner_agent").default(false).notNull(),
  topModelName: varchar("top_model_name", { length: 512 }).notNull(),
  changeNote: text("change_note").notNull(),
  totalFiles: integer("total_files").default(0).notNull(),
  successFiles: integer("success_files").default(0).notNull(),
  skippedFiles: integer("skipped_files").default(0).notNull(),
  failedFiles: integer("failed_files").default(0).notNull(),
  redundantCandidates: integer("redundant_candidates").default(0).notNull(),
  quarantinedFiles: integer("quarantined_files").default(0).notNull(),
  deletedFiles: integer("deleted_files").default(0).notNull(),
  agentId: varchar("agent_id", { length: 128 }),
  errorMessage: text("error_message"),
  precheckSnapshotJson: jsonb("precheck_snapshot_json"),
});

export const uploadFiles = pgTable("ms_upload_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  batchUid: varchar("batch_uid", { length: 128 }).notNull(),
  modelKey: varchar("model_key", { length: 255 }).notNull(),
  fileName: varchar("file_name", { length: 512 }).notNull(),
  fileExt: varchar("file_ext", { length: 32 }).notNull(),
  fileKind: varchar("file_kind", { length: 32 }).notNull(),
  sourceFileRef: text("source_file_ref").notNull(),
  expectedDestPath: text("expected_dest_path").notNull(),
  fileSize: bigint("file_size", { mode: "number" }),
  sourceMtime: doublePrecision("source_mtime"),
  fileHash: varchar("file_hash", { length: 128 }),
  expectedSourceHash: varchar("expected_source_hash", { length: 128 }),
  expectedDestHash: varchar("expected_dest_hash", { length: 128 }),
  transferAction: varchar("transfer_action", { length: 32 }).default("local_upload").notNull(),
  originPath: text("origin_path"),
  version: integer("version"),
  precheckStatus: varchar("precheck_status", { length: 32 }).notNull(),
  precheckMessage: text("precheck_message"),
  status: varchar("status", { length: 32 }).notNull(),
  message: text("message"),
  importedAt: customTimestamptz("imported_at"),
  importedBy: varchar("imported_by", { length: 255 }),
});

export const modelVersions = pgTable("ms_model_versions", {
  modelKey: varchar("model_key", { length: 255 }).notNull(),
  version: integer("version").notNull(),
  fileHash: varchar("file_hash", { length: 128 }),
  size: bigint("size", { mode: "number" }),
  mtime: doublePrecision("mtime"),
  destPath: text("dest_path").notNull(),
  importedAt: customTimestamptz("imported_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  importedBy: varchar("imported_by", { length: 255 }).notNull(),
  batchUid: varchar("batch_uid", { length: 128 }),
  fileName: varchar("file_name", { length: 512 }),
}, (table) => ({
  pk: primaryKey({ columns: [table.modelKey, table.version] }),
}));

export const backupJobs = pgTable("ms_backup_jobs", {
  jobId: uuid("job_id").defaultRandom().primaryKey(),
  batchUid: varchar("batch_uid", { length: 128 }),
  relPath: text("rel_path").notNull(),
  srcPath: text("src_path").notNull(),
  dstRoot: text("dst_root").notNull(),
  snapshotName: varchar("snapshot_name", { length: 255 }),
  status: varchar("status", { length: 32 }).notNull(),
  totalFiles: integer("total_files"),
  totalBytes: bigint("total_bytes", { mode: "number" }),
  copiedFiles: integer("copied_files"),
  copiedBytes: bigint("copied_bytes", { mode: "number" }),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  startedAt: customTimestamptz("started_at"),
  finishedAt: customTimestamptz("finished_at"),
  heartbeatAt: customTimestamptz("heartbeat_at"),
  workerId: varchar("worker_id", { length: 128 }),
  errorMessage: text("error_message"),
});

export const agentLeases = pgTable("ms_agent_leases", {
  leaseName: varchar("lease_name", { length: 128 }).primaryKey(),
  holderId: varchar("holder_id", { length: 128 }).notNull(),
  expiresAtEpoch: bigint("expires_at_epoch", { mode: "number" }).notNull(),
  updatedAt: customTimestamptz("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

export const agentHeartbeats = pgTable("ms_agent_heartbeats", {
  agentId: varchar("agent_id", { length: 128 }).primaryKey(),
  ownerUserId: varchar("owner_user_id", { length: 255 }),
  ownerName: varchar("owner_name", { length: 255 }),
  lastSeenAt: customTimestamptz("last_seen_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  lastAction: varchar("last_action", { length: 128 }).notNull(),
  lastError: text("last_error"),
});

export const quarantineBatches = pgTable("ms_quarantine_batches", {
  batchId: uuid("batch_id").defaultRandom().primaryKey(),
  batchUid: varchar("batch_uid", { length: 128 }).notNull(),
  relPath: text("rel_path").notNull(),
  quarantinePath: text("quarantine_path").notNull(),
  createdBy: varchar("created_by", { length: 255 }).notNull(),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  expiresAtEpoch: bigint("expires_at_epoch", { mode: "number" }).notNull(),
  status: varchar("status", { length: 32 }).notNull(),
});

export const auditLogs = pgTable("ms_audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  action: varchar("action", { length: 128 }).notNull(),
  level: varchar("level", { length: 32 }).notNull(),
  userId: uuid("user_id"),
  userName: varchar("user_name", { length: 255 }),
  role: varchar("role", { length: 32 }),
  objectType: varchar("object_type", { length: 128 }),
  objectId: varchar("object_id", { length: 255 }),
  message: text("message").notNull(),
  contextJson: jsonb("context_json"),
  createdAt: customTimestamptz("created_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});
