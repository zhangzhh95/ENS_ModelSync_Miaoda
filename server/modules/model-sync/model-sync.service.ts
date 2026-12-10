import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@lark-apaas/fullstack-nestjs-core';
import { PLATFORM_HTTP_CLIENT, type PlatformHttpClient } from '@lark-apaas/nestjs-common';
import { sql } from 'drizzle-orm';
import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import type { AgentCompleteDto, CurrentUser, IncomingFile, ModelType, Role, UploadSubmitDto } from './model-sync.types';
import { classifyManagedUpload } from './upload-rules';
import { OWNER_BOUND_UPLOAD_CAPABILITY, ownerUploadAgentKey } from './upload-routing';
import { normalizeAgentLastAction } from './agent-heartbeat';
import { parseModelNumberPrefix, SUBSYSTEM_CODE_RE } from '../../../shared/model-number';
import { modelNumberTargetSchema, projectSystemTargetSchema } from '../../../shared/model-target';
import type { DeleteModelManageTaskResult } from '../../../shared/api.interface';

const PROJECT_RE = /^[A-Z0-9]+$/;
const SYSTEM_RE = /^[A-Z]{2}$/;
const ROLES: Role[] = ['User', 'Admin', 'Superadmin'];
const MODEL_TYPES: ModelType[] = ['part', 'assembly', 'trial'];
const MODEL_MANAGE_STATUSES = ['Create', 'Ready', 'UnderReview', 'Approve'];
function normalizeCode(value: unknown): string {
  return String(value || '').trim().toUpperCase();
}

function modelTypeToCode(modelType: string): string {
  return modelType === 'assembly' ? 'A' : modelType === 'trial' ? 'S' : 'P';
}

function codeToModelType(code: string): ModelType {
  if (code === 'A') return 'assembly';
  if (code === 'S') return 'trial';
  return 'part';
}

function modelTypeLabel(modelType: string): string {
  if (modelType === 'assembly') return '正式件-装配体';
  if (modelType === 'trial') return '试制件';
  if (modelType === 'custom_part') return '自定义零件';
  return '正式件-零件';
}

function extOf(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

function baseName(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(0, idx) : fileName;
}

function parseDrawingNo(fileName: string) {
  const parsed = parseModelNumberPrefix(baseName(fileName));
  if (!parsed) return null;
  return {
    drawingNo: parsed.drawingNo,
    projectCode: parsed.projectCode,
    systemCode: parsed.systemCode,
    subsystemCode: parsed.subsystemCode,
    modelType: codeToModelType(parsed.modelTypeCode),
    serial: parsed.serial,
  };
}

function normalizeForFuzzy(value: string): string {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function approxContainsHamming1(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (haystack.includes(needle)) return true;
  if (haystack.length < needle.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let diff = 0;
    const part = haystack.slice(i, i + needle.length);
    for (let j = 0; j < needle.length; j += 1) {
      if (part[j] !== needle[j]) diff += 1;
      if (diff > 1) break;
    }
    if (diff <= 1) return true;
  }
  return false;
}

function safeJsonParse<T>(value: unknown, fallback: T): T {
  try {
    if (value && typeof value === 'object') return value as T;
    if (typeof value !== 'string') return fallback;
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function execFileJson(command: string, args: string[], cwd: string): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || stdout || error.message));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(stdout || '飞书表格创建结果解析失败'));
      }
    });
  });
}

@Injectable()
export class ModelSyncService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(PLATFORM_HTTP_CLIENT) private readonly platformHttp: PlatformHttpClient,
  ) {}

  private uploadRoutingSchemaReady: Promise<void> | null = null;
  private uploadRulesSchemaReady: Promise<void> | null = null;
  private uploadRoutingColumnsReady: Promise<boolean> | null = null;
  private modelManageSchemaReady: Promise<void> | null = null;
  private exportJobsSchemaReady: Promise<void> | null = null;
  private feishuTenantTokenCache: { token: string; expiresAt: number } | null = null;

  private async rows<T = any>(query: any): Promise<T[]> {
    const result = await this.db.execute(query);
    return result as unknown as T[];
  }

  private isSensitiveConfigKey(key: string) {
    return /(secret|token|password|credential)/i.test(key);
  }

  private sanitizeConfigs(configs: any[]) {
    return configs.map((item) => ({
      ...item,
      value: this.isSensitiveConfigKey(String(item.key || '')) ? '' : item.value,
      configured: this.isSensitiveConfigKey(String(item.key || '')) ? Boolean(item.value) : undefined,
    }));
  }

  private async requireAgentToken(req: Request) {
    const authorization = String(req.headers.authorization || '');
    const received = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!received) throw new ForbiddenException('Agent token 无效');
    const configuredToken = String(process.env.MODEL_SYNC_AGENT_TOKEN || '').trim();
    const configuredHash = configuredToken
      ? createHash('sha256').update(configuredToken).digest('hex')
      : String((await this.rows<{ value: string }>(sql`SELECT value FROM ms_config WHERE key='agent_token_sha256' LIMIT 1`))[0]?.value || '');
    if (!/^[a-f0-9]{64}$/i.test(configuredHash)) throw new ForbiddenException('Agent token 尚未配置');
    const receivedHash = createHash('sha256').update(received).digest();
    const expectedHash = Buffer.from(configuredHash, 'hex');
    if (expectedHash.length !== receivedHash.length || !timingSafeEqual(expectedHash, receivedHash)) {
      throw new ForbiddenException('Agent token 无效');
    }
  }

  private async previewSafe<T>(operation: Promise<T>, fallback: T): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      console.warn('[dashboard] optional query skipped:', (error as Error)?.message || error);
      return fallback;
    }
  }

  private async ensureUploadRoutingSchema() {
    if (this.uploadRoutingSchemaReady) return this.uploadRoutingSchemaReady;
    this.uploadRoutingSchemaReady = this.ensureUploadRoutingSchemaOnce();
    return this.uploadRoutingSchemaReady;
  }

  private async ensureUploadRoutingSchemaOnce() {
    const safeExecute = async (query: any) => {
      try { await this.db.execute(query); } catch (err) { console.warn('[schema] upload-routing DDL skipped:', (err as Error)?.message || err); }
    };
    await safeExecute(sql`ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS source_scope varchar(32) NOT NULL DEFAULT 'public'`);
    await safeExecute(sql`ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS required_agent_id varchar(128)`);
    await safeExecute(sql`ALTER TABLE ms_upload_batches ADD COLUMN IF NOT EXISTS fallback_to_owner_agent boolean NOT NULL DEFAULT false`);
    await safeExecute(sql`ALTER TABLE ms_agent_heartbeats ADD COLUMN IF NOT EXISTS owner_user_id varchar(255)`);
    await safeExecute(sql`ALTER TABLE ms_agent_heartbeats ADD COLUMN IF NOT EXISTS owner_name varchar(255)`);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_upload_batches_required_agent ON ms_upload_batches(required_agent_id)`);
    await safeExecute(sql`
      UPDATE ms_upload_batches ub
      SET required_agent_id=COALESCE(NULLIF(u.feishu_user_id, ''), NULLIF(u.feishu_open_id, ''), u.id::text),
          source_scope='local',
          fallback_to_owner_agent=false
      FROM ms_users u
      WHERE ub.submitted_by_user_id=u.id
        AND ub.status='pending_agent'
        AND COALESCE(ub.required_agent_id, '')=''
    `);
    this.uploadRoutingColumnsReady = null;
  }

  private async ensureUploadRulesSchema() {
    if (this.uploadRulesSchemaReady) return this.uploadRulesSchemaReady;
    this.uploadRulesSchemaReady = this.ensureUploadRulesSchemaOnce();
    return this.uploadRulesSchemaReady;
  }

  private async ensureUploadRulesSchemaOnce() {
    const safeExecute = async (query: any) => {
      try { await this.db.execute(query); } catch (err) { console.warn('[schema] upload-rules DDL skipped:', (err as Error)?.message || err); }
    };
    await safeExecute(sql`
      CREATE TABLE IF NOT EXISTS ms_subsystem_uploaders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_key varchar(128) NOT NULL,
        system_id uuid NOT NULL REFERENCES ms_systems(id) ON DELETE CASCADE,
        subsystem_id uuid REFERENCES ms_subsystems(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES ms_users(id) ON DELETE CASCADE,
        created_by varchar(255),
        created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(scope_key, user_id)
      )
    `);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_subsystem_uploaders_user ON ms_subsystem_uploaders(user_id)`);
    await safeExecute(sql`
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
      )
    `);
    await safeExecute(sql`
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
        updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(target_project_code, target_system_code, target_subsystem_code, model_key)
      )
    `);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_model_deployments_model ON ms_model_deployments(model_key)`);
    await safeExecute(sql`ALTER TABLE ms_model_deployments ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1`);
    await safeExecute(sql`ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS expected_source_hash varchar(128)`);
    await safeExecute(sql`ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS expected_dest_hash varchar(128)`);
    await safeExecute(sql`ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS transfer_action varchar(32) NOT NULL DEFAULT 'local_upload'`);
    await safeExecute(sql`ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS origin_path text`);
    await safeExecute(sql`ALTER TABLE ms_upload_files ADD COLUMN IF NOT EXISTS version integer`);
    const backfillDone = (await this.rows<{ value: string }>(sql`
      SELECT value FROM ms_config WHERE key='upload_rules_v2_schema_backfill_done' LIMIT 1
    `))[0]?.value === '1';
    if (!backfillDone) {
      if (await this.backfillModelBaselines()) {
        await safeExecute(sql`
          INSERT INTO ms_config(key, value, updated_at)
          VALUES('upload_rules_v2_schema_backfill_done', '1', CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value='1', updated_at=CURRENT_TIMESTAMP
        `);
      }
    }
  }

  private async backfillModelBaselines() {
    try {
      const deployments = await this.rows<any>(sql`
        SELECT DISTINCT ON (ub.target_project_code, ub.target_system_code, ub.target_subsystem_code, uf.model_key)
               ub.target_project_code AS "projectCode", ub.target_system_code AS "systemCode",
               ub.target_subsystem_code AS "subsystemCode", uf.model_key AS "modelKey", uf.file_name AS "fileName",
               uf.file_hash AS "fileHash", uf.file_size AS "fileSize", uf.expected_dest_path AS "destPath",
               COALESCE(uf.version, 1) AS version, uf.batch_uid AS "batchUid", ub.submitted_by_name AS "deployedBy"
        FROM ms_upload_files uf
        JOIN ms_upload_batches ub ON ub.batch_uid=uf.batch_uid
        WHERE uf.status IN ('success', 'skipped') AND COALESCE(uf.file_hash, '') <> '' AND COALESCE(uf.expected_dest_path, '') <> ''
        ORDER BY ub.target_project_code, ub.target_system_code, ub.target_subsystem_code, uf.model_key, uf.imported_at DESC NULLS LAST
      `);
      for (const item of deployments) {
        const parsed = parseDrawingNo(String(item.modelKey || item.fileName || ''));
        const isProvisional = Boolean(parsed && (parsed.projectCode !== item.projectCode
          || parsed.systemCode !== item.systemCode || parsed.subsystemCode !== item.subsystemCode));
        await this.db.execute(sql`
          INSERT INTO ms_model_deployments(target_project_code, target_system_code, target_subsystem_code, model_key, file_name,
            file_hash, file_size, dest_path, baseline_model_key, is_provisional, version, batch_uid, deployed_by)
          VALUES(${item.projectCode}, ${item.systemCode}, ${item.subsystemCode}, ${item.modelKey}, ${item.fileName}, ${item.fileHash},
            ${item.fileSize || null}, ${item.destPath}, ${parsed?.drawingNo || null}, ${isProvisional}, ${Number(item.version || 1)},
            ${item.batchUid || null}, ${item.deployedBy || 'legacy_backfill'})
          ON CONFLICT(target_project_code, target_system_code, target_subsystem_code, model_key) DO NOTHING
        `);
      }
      const versions = await this.rows<any>(sql`
        SELECT DISTINCT ON (model_key) model_key AS "modelKey", file_name AS "fileName", file_hash AS "fileHash",
               size, dest_path AS "destPath", version, batch_uid AS "batchUid"
        FROM ms_model_versions
        WHERE COALESCE(file_hash, '') <> '' AND COALESCE(dest_path, '') <> ''
        ORDER BY model_key, version DESC
      `);
      for (const item of versions) {
        const parsed = parseDrawingNo(String(item.modelKey || item.fileName || ''));
        if (!parsed) continue;
        const normalizedPath = String(item.destPath || '').replace(/\//g, '\\').toLowerCase();
        const ownerSegment = `\\${parsed.projectCode}\\${parsed.systemCode}${parsed.subsystemCode}\\`.toLowerCase();
        if (!normalizedPath.includes(ownerSegment)) continue;
        await this.db.execute(sql`
          INSERT INTO ms_model_baselines(model_key, project_code, system_code, subsystem_code, file_name, file_hash, file_size,
            dest_path, version, batch_uid, established_by)
          VALUES(${parsed.drawingNo}, ${parsed.projectCode}, ${parsed.systemCode}, ${parsed.subsystemCode}, ${item.fileName},
            ${item.fileHash}, ${item.size || null}, ${item.destPath}, ${Number(item.version || 1)}, ${item.batchUid || null}, 'legacy_backfill')
          ON CONFLICT(model_key) DO NOTHING
        `);
      }
      return true;
    } catch (error) {
      console.warn('[schema] baseline backfill skipped:', (error as Error)?.message || error);
      return false;
    }
  }

  private async hasUploadRoutingColumns() {
    if (this.uploadRoutingColumnsReady) return this.uploadRoutingColumnsReady;
    this.uploadRoutingColumnsReady = (async () => {
      try {
        const rows = await this.rows<{ count: string }>(sql`
          SELECT COUNT(*)::text AS count
          FROM information_schema.columns
          WHERE table_name='ms_upload_batches'
            AND column_name IN ('source_scope', 'required_agent_id', 'fallback_to_owner_agent')
        `);
        return Number(rows[0]?.count || 0) === 3;
      } catch (error) {
        console.warn('[schema] upload-routing column check failed:', (error as Error)?.message || error);
        return false;
      }
    })();
    return this.uploadRoutingColumnsReady;
  }

  private async ensureModelManageSchema() {
    if (this.modelManageSchemaReady) return this.modelManageSchemaReady;
    this.modelManageSchemaReady = this.ensureModelManageSchemaOnce();
    return this.modelManageSchemaReady;
  }

  private async ensureModelManageSchemaOnce() {
    const safeExecute = async (query: any) => {
      try { await this.db.execute(query); } catch (err) { console.warn('[schema] model-manage DDL skipped:', (err as Error)?.message || err); }
    };
    await safeExecute(sql`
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
      )
    `);
    await safeExecute(sql`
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
      )
    `);
    await safeExecute(sql`
      CREATE TABLE IF NOT EXISTS ms_model_manage_nodes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_user_id uuid NOT NULL REFERENCES ms_users(id),
        component_id uuid NOT NULL REFERENCES ms_model_manage_components(id),
        parent_node_id uuid,
        master_id uuid NOT NULL REFERENCES ms_model_manage_masters(id),
        is_master_node boolean NOT NULL DEFAULT false,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await safeExecute(sql`ALTER TABLE ms_model_manage_nodes ADD COLUMN IF NOT EXISTS parent_node_id uuid`);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_model_manage_components_owner ON ms_model_manage_components(owner_user_id)`);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_owner ON ms_model_manage_nodes(owner_user_id)`);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_component ON ms_model_manage_nodes(component_id)`);
    await safeExecute(sql`CREATE INDEX IF NOT EXISTS idx_ms_model_manage_nodes_parent ON ms_model_manage_nodes(parent_node_id)`);
  }

  private async ensureExportJobsSchema() {
    if (this.exportJobsSchemaReady) return this.exportJobsSchemaReady;
    this.exportJobsSchemaReady = Promise.resolve();
    return this.exportJobsSchemaReady;
  }

  private async loadUserIdentityAliases() {
    const configRows = await this.rows<{ value: string }>(sql`
      SELECT value FROM ms_config WHERE key='user_identity_aliases' LIMIT 1
    `);
    const aliases = safeJsonParse<Record<string, string>>(configRows[0]?.value, {});
    const users = await this.rows<any>(sql`
      SELECT id, feishu_open_id, feishu_user_id
      FROM ms_users
    `);
    for (const user of users) {
      for (const key of [user.feishu_open_id, user.feishu_user_id]) {
        const normalized = this.normalizeIdentityText(key);
        if (normalized && !aliases[normalized]) aliases[normalized] = String(user.id);
      }
    }
    return aliases;
  }

  private async saveUserIdentityAliases(aliases: Record<string, string>, updatedBy?: string | null) {
    await this.db.execute(sql`
      INSERT INTO ms_config(key, value, updated_by)
      VALUES('user_identity_aliases', ${JSON.stringify(aliases)}, ${updatedBy || null})
      ON CONFLICT(key) DO UPDATE SET
        value=EXCLUDED.value,
        updated_by=EXCLUDED.updated_by,
        updated_at=CURRENT_TIMESTAMP
    `);
  }

  private currentUserAgentKey(user: CurrentUser) {
    return ownerUploadAgentKey(user);
  }

  private isAgentOnlineAt(value: unknown) {
    const time = new Date(String(value || '')).getTime();
    return Number.isFinite(time) && Date.now() - time < 2 * 60 * 1000;
  }

  private shouldFallbackToOwnerAgent(batch: any, body: AgentCompleteDto) {
    const snapshot = safeJsonParse<any>(batch?.precheck_snapshot_json || batch?.precheckSnapshotJson, {});
    if (String(batch?.source_scope || batch?.sourceScope || snapshot.sourceScope || '') !== 'public') return false;
    if (batch?.fallback_to_owner_agent || batch?.fallbackToOwnerAgent || snapshot.fallbackToOwnerAgent) return false;
    if (!['failed', 'partial_failed'].includes(String(body.status))) return false;
    const text = [
      body.errorMessage,
      ...(body.files || []).map((file) => file.message),
    ].filter(Boolean).join('\n').toLowerCase();
    return [
      'source file does not exist',
      'access is denied',
      'permission denied',
      'no such file',
      'cannot find the path',
    ].some((item) => text.includes(item));
  }

  private getHeader(req: Request, name: string) {
    return req.header(name) || req.header(name.toLowerCase()) || req.header(name.toUpperCase());
  }

  private decodeHeaderValue(value: unknown) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }

  private readCookie(req: Request, name: string) {
    const cookie = String(req.header('cookie') || '');
    const part = cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith(`${name}=`));
    return part ? decodeURIComponent(part.slice(name.length + 1)) : '';
  }

  private resolveAppId(req: Request, ctx: any, platform: any) {
    const headerAppId = this.getHeader(req, 'x-app-id');
    const fromPath = String((req as any).originalUrl || req.url || '').match(/\/app\/(app_[^/]+)/)?.[1];
    const fromBasePath = String(process.env.CLIENT_BASE_PATH || '').match(/\/app\/(app_[^/]+)/)?.[1];
    return String(ctx.appId || ctx.app_id || headerAppId || platform.appId || platform.app_id || fromPath || fromBasePath || 'app_4kdhcp0vhyv59').trim();
  }

  private async convertApaasUserToLark(appId: string, userId: string) {
    if (!appId || !userId) return '';
    try {
      const response = await this.platformHttp.post(`/v1/app/${appId}/account/user/convert`, {
        convertType: 30,
        userIDList: [userId],
      });
      const raw = await response.text();
      if (!response.ok || !raw) return '';
      const json: any = JSON.parse(raw);
      const item = json?.data?.items?.[0];
      return String(item?.targetUserID || item?.target_user_id || '').trim();
    } catch (error) {
      console.warn('[identity] convert apaas user to lark failed:', (error as Error)?.message || error);
      return '';
    }
  }

  private async loadRuntimeIdentity(req: Request, appId: string) {
    const cookie = String(req.header('cookie') || '');
    if (!cookie || !appId) return {};
    const host = String(this.getHeader(req, 'x-forwarded-host') || req.header('host') || '').trim();
    if (!host) return {};
    const proto = String(this.getHeader(req, 'x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https')).split(',')[0].trim();
    const tenantDomainName = host.split('.')[0] || '';
    const csrf = this.readCookie(req, 'suda-csrf-token');
    const url = `${proto}://${host}/app/${appId}/__runtime__/api/v1/account/login/user`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie,
          ...(csrf ? { 'x-suda-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({ appID: appId, tenantDomainName }),
      });
      const json: any = await response.json().catch(() => ({}));
      if (!response.ok) return {};
      const userInfo = json?.data?.userInfo || json?.data?.user_info || {};
      const apaasUserId = String(userInfo.userID || userInfo.user_id || '').trim();
      const larkUserId = String(userInfo.larkUserID || userInfo.lark_user_id || '').trim()
        || await this.convertApaasUserToLark(appId, apaasUserId);
      const rawName = userInfo.name;
      const name = typeof rawName === 'object'
        ? (rawName.zh_cn || rawName.en_us || rawName[0]?.text || '')
        : String(rawName || '');
      return {
        apaasUserId,
        larkUserId,
        email: userInfo.email || null,
        name,
        source: larkUserId ? 'runtime-session-lark' : apaasUserId ? 'runtime-session-apaas' : '',
      };
    } catch (error) {
      console.warn('[identity] runtime account lookup failed:', (error as Error)?.message || error);
      return {};
    }
  }

  private getContext(req: Request) {
    const ctx = (req as any).userContext || {};
    const platform = (req as any).__platform_data__ || {};
    const headerUserId = this.getHeader(req, 'x-user-id');
    const headerTenantId = this.getHeader(req, 'x-tenant-id');
    const runtimeApaasUserId = this.getHeader(req, 'x-runtime-apaas-user-id');
    const runtimeLarkUserId = this.getHeader(req, 'x-runtime-lark-user-id');
    const runtimeEmail = this.getHeader(req, 'x-runtime-user-email');
    const runtimeName = this.decodeHeaderValue(this.getHeader(req, 'x-runtime-user-name'));
    const platformUser = platform.user || platform.userInfo || platform.webUser || platform.webuser || {};
    const ctxUser = ctx.user || ctx.userInfo || ctx.webUser || ctx.webuser || {};
    const identity = String(
      ctx.userId || ctx.user_id || ctx.userID ||
      headerUserId ||
      runtimeLarkUserId ||
      runtimeApaasUserId ||
      ctxUser.userId || ctxUser.user_id || ctxUser.userID || ctxUser.id ||
      platform.userId || platform.user_id || platform.userID ||
      platformUser.userId || platformUser.user_id || platformUser.userID || platformUser.id ||
      ctx.openId || ctx.open_id || ctx.openID ||
      ctxUser.openId || ctxUser.open_id || ctxUser.openID ||
      platform.openId || platform.open_id || platform.openID ||
      platformUser.openId || platformUser.open_id || platformUser.openID ||
      ''
    ).trim();
    const userId = ctx.userId || ctx.user_id || ctx.userID ||
      headerUserId ||
      runtimeLarkUserId ||
      runtimeApaasUserId ||
      ctxUser.userId || ctxUser.user_id || ctxUser.userID || ctxUser.id ||
      platform.userId || platform.user_id || platform.userID ||
      platformUser.userId || platformUser.user_id || platformUser.userID || platformUser.id ||
      null;
    const email = ctx.email || ctxUser.email || runtimeEmail || platform.email || platformUser.email || null;
    const displayName = ctx.name || ctx.displayName || ctx.display_name || ctx.userName ||
      ctxUser.name || ctxUser.displayName || ctxUser.display_name || ctxUser.userName ||
      runtimeName ||
      platform.name || platform.displayName || platform.display_name || platform.userName ||
      platformUser.name || platformUser.displayName || platformUser.display_name || platformUser.userName;
    const name = typeof displayName === 'object'
      ? (displayName.zh_cn || displayName.en_us || JSON.stringify(displayName))
      : displayName;
    return {
      openId: identity,
      userId,
      email,
      name: name || '当前用户',
      tenantId: ctx.tenantId || ctx.tenant_id || headerTenantId || platform.tenantId || platform.tenant_id || null,
      appId: this.resolveAppId(req, ctx, platform),
      clientRuntimeApaasUserId: String(runtimeApaasUserId || '').trim(),
      clientRuntimeLarkUserId: String(runtimeLarkUserId || '').trim(),
      clientRuntimeIdentities: [runtimeLarkUserId, runtimeApaasUserId].map((item) => String(item || '').trim()).filter(Boolean),
      identitySource: headerUserId || ctx.userId ? 'request-context' : runtimeLarkUserId || runtimeApaasUserId ? 'client-runtime-sdk' : identity ? 'platform-data' : '',
    };
  }

  private async resolveContext(req: Request) {
    const ctx = this.getContext(req);
    const runtime = await this.loadRuntimeIdentity(req, String(ctx.appId || ''));
    const isLocalPreview = process.env.MIAODA_LOCAL_DEV === '1';
    const runtimeIdentities = [
      (runtime as any).larkUserId,
      (runtime as any).apaasUserId,
    ].map((item) => String(item || '').trim()).filter(Boolean);
    const clientRuntimeIdentities = Array.isArray((ctx as any).clientRuntimeIdentities)
      ? (ctx as any).clientRuntimeIdentities.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    const convertedClientLarkUserId = !(ctx as any).clientRuntimeLarkUserId && (ctx as any).clientRuntimeApaasUserId
      ? await this.convertApaasUserToLark(String(ctx.appId || ''), String((ctx as any).clientRuntimeApaasUserId || ''))
      : '';
    const requestContextIdentities = isLocalPreview || runtimeIdentities.length || clientRuntimeIdentities.length
      ? [ctx.userId, ctx.openId].map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    const candidates = Array.from(new Set([
      ...runtimeIdentities,
      convertedClientLarkUserId,
      ...clientRuntimeIdentities,
      ...requestContextIdentities,
    ].filter(Boolean)));
    return {
      ...ctx,
      userId: ctx.userId || (runtime as any).larkUserId || (runtime as any).apaasUserId || null,
      openId: ctx.openId || (runtime as any).larkUserId || (runtime as any).apaasUserId || '',
      email: ctx.email || (runtime as any).email || null,
      name: ctx.name === '当前用户' && (runtime as any).name ? (runtime as any).name : ctx.name,
      runtime,
      candidates,
      identitySource: ctx.identitySource || (runtime as any).source || '',
    };
  }

  private async ensureCurrentUser(req: Request, resolvedContext?: Awaited<ReturnType<ModelSyncService['resolveContext']>>): Promise<CurrentUser> {
    const ctx = resolvedContext || await this.resolveContext(req);
    const isLocalPreview = process.env.MIAODA_LOCAL_DEV === '1';
    const identities = Array.isArray(ctx.candidates)
      ? ctx.candidates
      : Array.from(new Set([ctx.userId, ctx.openId].map((item) => String(item || '').trim()).filter(Boolean)));
    if (isLocalPreview && !identities.length) identities.push('local-preview-superadmin');
    if (!identities.length) {
      throw new ForbiddenException('未识别到飞书企业用户身份，请从飞书工作台或已登录的飞书网页端打开应用');
    }
    const identityList = sql.join(identities.map((item) => sql`${item}`), sql`, `);
    const aliasMap = await this.loadUserIdentityAliases();
    const aliasUserIds = Array.from(new Set(identities.map((item) => aliasMap[item]).filter(Boolean)));
    const directUsers = await this.rows<CurrentUser>(sql`
      SELECT id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
             display_name AS "displayName", role, enabled
      FROM ms_users
      WHERE feishu_open_id IN (${identityList})
         OR feishu_user_id IN (${identityList})
      LIMIT 1
    `);
    const aliasUsers = directUsers[0] || !aliasUserIds.length ? [] : await this.rows<CurrentUser>(sql`
      SELECT id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
             display_name AS "displayName", role, enabled
      FROM ms_users
      WHERE id IN (${sql.join(aliasUserIds.map((item) => sql`${item}`), sql`, `)})
      LIMIT 1
    `);
    const existing = directUsers[0] ? directUsers : aliasUsers;
    if (existing[0]) {
      await this.rememberUserIdentityAliases(existing[0].id, identities, 'runtime-login');
      if (isLocalPreview && (existing[0].role !== 'Superadmin' || !existing[0].enabled)) {
        const previewUsers = await this.rows<CurrentUser>(sql`
          UPDATE ms_users
          SET role='Superadmin', enabled=true, display_name='预览超级管理员', updated_at=CURRENT_TIMESTAMP
          WHERE id=${existing[0].id}
          RETURNING id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
                    display_name AS "displayName", role, enabled
        `);
        return previewUsers[0];
      }
      if (!existing[0].enabled) throw new ForbiddenException('当前用户已被禁用');
      return existing[0];
    }

    const fallbackName = this.normalizeIdentityText(ctx.name);
    const fallbackEmail = this.normalizeIdentityText(ctx.email).toLowerCase();
    const canUseNameFallback = !!fallbackName && fallbackName !== '当前用户' && fallbackName !== '褰撳墠鐢ㄦ埛';
    const fallbackUsers = await this.rows<CurrentUser>(sql`
      SELECT id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
             display_name AS "displayName", role, enabled
      FROM ms_users
      WHERE (${fallbackEmail} <> '' AND lower(coalesce(email, ''))=${fallbackEmail})
         OR (${canUseNameFallback} AND display_name=${fallbackName})
      ORDER BY updated_at DESC
      LIMIT 2
    `);
    if (fallbackUsers.length === 1) {
      const fallbackUser = fallbackUsers[0];
      await this.rememberUserIdentityAliases(fallbackUser.id, identities, 'runtime-fallback');
      await this.audit('identity_alias_resolved', 'info', fallbackUser, '通过运行时姓名或邮箱补全用户身份别名', {
        parsedName: ctx.name,
        parsedEmail: ctx.email,
        identityCandidates: identities,
        identitySource: ctx.identitySource,
      });
      if (!fallbackUser.enabled) throw new ForbiddenException('褰撳墠鐢ㄦ埛宸茶绂佺敤');
      return fallbackUser;
    }

    if (!isLocalPreview) {
      await this.audit('identity_authorization_missed', 'warn', null, '运行时身份未匹配到用户管理授权记录', {
        parsedName: ctx.name,
        parsedEmail: ctx.email,
        parsedOpenId: ctx.openId,
        parsedUserId: ctx.userId,
        identitySource: ctx.identitySource,
        identityCandidates: identities,
        fallbackUserCount: fallbackUsers.length,
      });
      throw new ForbiddenException('当前飞书用户尚未在用户管理中授权，请联系超级管理员添加用户权限');
    }
    const role: Role = 'Superadmin';
    const enabled = true;
    const inserted = await this.rows<CurrentUser>(sql`
      INSERT INTO ms_users(feishu_open_id, feishu_user_id, email, display_name, role, enabled)
      VALUES(${ctx.openId || identities[0]}, ${ctx.userId || identities[0]}, ${ctx.email}, ${isLocalPreview ? '预览超级管理员' : ctx.name}, ${role}, ${enabled})
      RETURNING id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
                display_name AS "displayName", role, enabled
    `);
    await this.audit('login_success', 'info', inserted[0], '用户进入应用并完成映射', { autoRole: role, enabled });
    if (!enabled) throw new ForbiddenException('当前飞书用户尚未被管理员添加到用户管理中');
    return inserted[0];
  }

  private async ensureDemoData() {
    await this.db.transaction(async (tx: any) => {
      const projects = await tx.execute(sql`
        INSERT INTO ms_projects(name, code, is_active, allowed_extensions_json, member_policy_initialized)
        VALUES('示例项目', 'DEMO', true, '[".prt",".asm",".sldprt",".sldasm"]', true)
        ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name, updated_at=CURRENT_TIMESTAMP
        RETURNING id
      `) as any[];
      const projectId = projects[0].id;
      const systems = await tx.execute(sql`
        INSERT INTO ms_systems(project_id, name, code, is_active)
        VALUES(${projectId}, '示例系统', 'DM', true)
        ON CONFLICT(project_id, code) DO UPDATE SET name=EXCLUDED.name, updated_at=CURRENT_TIMESTAMP
        RETURNING id
      `) as any[];
      const systemId = systems[0].id;
      await tx.execute(sql`
        INSERT INTO ms_subsystems(system_id, name, code, is_active)
        VALUES(${systemId}, '示例子系统', '001', true)
        ON CONFLICT(system_id, code) DO UPDATE SET name=EXCLUDED.name, updated_at=CURRENT_TIMESTAMP
      `);
    });
  }

  private requireRole(user: CurrentUser, roles: Role[]) {
    if (!roles.includes(user.role)) throw new ForbiddenException('权限不足');
  }

  private async audit(action: string, level: string, user: CurrentUser | null, message: string, context?: unknown) {
    await this.db.execute(sql`
      INSERT INTO ms_audit_logs(action, level, user_id, user_name, role, message, context_json)
      VALUES(${action}, ${level}, ${user?.id || null}, ${user?.displayName || null}, ${user?.role || null}, ${message}, ${JSON.stringify(context || {})}::jsonb)
    `);
  }

  private normalizeIdentityText(value: unknown) {
    return String(value || '').trim();
  }

  private async rememberUserIdentityAliases(userId: string, identities: unknown[], source: string) {
    const aliases = await this.loadUserIdentityAliases();
    const keys = Array.from(new Set(identities.map((item) => this.normalizeIdentityText(item)).filter(Boolean)));
    let changed = false;
    for (const key of keys) {
      if (!aliases[key]) {
        aliases[key] = userId;
        changed = true;
      }
    }
    if (changed) await this.saveUserIdentityAliases(aliases, source);
  }

  async bootstrap(req: Request) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureUploadRoutingSchema();
    await this.ensureUploadRulesSchema();
    await this.ensureModelManageSchema();
    await this.ensureDemoData();
    return {
      user,
      constants: {
        roles: ROLES,
        modelTypes: MODEL_TYPES,
        uploadStatuses: ['draft', 'prechecking', 'pending_agent', 'running', 'success', 'partial_failed', 'failed', 'canceled'],
        shareDiskNotice: '企业共享盘不是 HTTP 文件服务，妙搭云端不能直接访问 UNC 路径；模型文件落盘必须由内网 Agent 桥接完成。',
      },
    };
  }

  async dashboard(req: Request) {
    const ctx = await this.resolveContext(req);
    const user = await this.ensureCurrentUser(req, ctx);
    await this.ensureUploadRoutingSchema();
    await this.ensureUploadRulesSchema();
    await this.ensureModelManageSchema();
    await this.previewSafe(this.ensureDemoData(), undefined);
    const [
      users,
      configs,
      projects,
      systems,
      subsystems,
      projectMembers,
      subsystemUploaders,
      recentNumbers,
      latestNumbers,
      latestUploadRecords,
      recentUploads,
      agents,
      backups,
    ] = await Promise.all([
      this.previewSafe(this.rows(sql`SELECT id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", display_name AS "displayName", role, enabled, email FROM ms_users ORDER BY created_at DESC`), [user]),
      this.previewSafe(this.rows(sql`SELECT key, value FROM ms_config ORDER BY key`), []),
      this.previewSafe(this.rows(sql`SELECT id, name, code, is_active AS "isActive", allowed_extensions_json AS "allowedExtensionsJson", member_policy_initialized AS "memberPolicyInitialized" FROM ms_projects ORDER BY code`), []),
      this.previewSafe(this.rows(sql`SELECT id, project_id AS "projectId", name, code, is_active AS "isActive" FROM ms_systems ORDER BY code`), []),
      this.previewSafe(this.rows(sql`SELECT id, system_id AS "systemId", name, code, is_active AS "isActive" FROM ms_subsystems ORDER BY code`), []),
      this.previewSafe(this.rows(sql`SELECT project_id AS "projectId", user_id AS "userId" FROM ms_project_members`), []),
      this.previewSafe(this.rows(sql`
        SELECT scope_key AS "scopeKey", system_id AS "systemId", subsystem_id AS "subsystemId", user_id AS "userId"
        FROM ms_subsystem_uploaders
      `), []),
      this.previewSafe(this.numberHistory(req, { limit: 100, createdBy: user.displayName }), []),
      this.previewSafe(this.latestNumberResult(user), []),
      this.previewSafe(this.latestUploadRecords(user), []),
      this.previewSafe(this.uploadHistory(req, { limit: 30 }), []),
      this.previewSafe(this.rows(sql`SELECT agent_id AS "agentId", NULL::text AS "ownerUserId", NULL::text AS "ownerName", last_seen_at AS "lastSeenAt", last_action AS "lastAction", last_error AS "lastError" FROM ms_agent_heartbeats ORDER BY last_seen_at DESC LIMIT 20`), []),
      this.previewSafe(this.rows(sql`SELECT job_id AS "jobId", batch_uid AS "batchUid", rel_path AS "relPath", status, heartbeat_at AS "heartbeatAt", error_message AS "errorMessage" FROM ms_backup_jobs ORDER BY created_at DESC LIMIT 20`), []),
    ]);
    await this.previewSafe(this.audit('dashboard_loaded', 'info', user, 'Dashboard loaded', {
      parsedOpenId: ctx.openId,
      parsedUserId: ctx.userId,
      parsedName: ctx.name,
      identitySource: ctx.identitySource,
      identityCandidates: ctx.candidates,
      role: user.role,
    }), undefined);
    const allProjects = Array.isArray(projects) ? projects as any[] : [];
    const allSystems = Array.isArray(systems) ? systems as any[] : [];
    const allSubsystems = Array.isArray(subsystems) ? subsystems as any[] : [];
    const allProjectMembers = Array.isArray(projectMembers) ? projectMembers as any[] : [];
    const accessibleProjectIds = new Set<string>();
    const memberProjectIds = new Set(allProjectMembers.filter((m) => m.userId === user.id).map((m) => m.projectId));
    const visibleProjects = user.role === 'Superadmin'
      ? allProjects
      : allProjects.filter((project) => {
        const memberPolicyInitialized = Boolean(project.memberPolicyInitialized);
        const visible = !memberPolicyInitialized || memberProjectIds.has(project.id);
        if (visible) accessibleProjectIds.add(project.id);
        return visible;
      });
    if (user.role === 'Superadmin') {
      visibleProjects.forEach((project) => accessibleProjectIds.add(project.id));
    }
    const visibleSystems = allSystems.filter((system) => accessibleProjectIds.has(system.projectId));
    const visibleSystemIds = new Set(visibleSystems.map((system) => system.id));
    const visibleSubsystems = allSubsystems.filter((subsystem) => visibleSystemIds.has(subsystem.systemId));
    const visibleProjectMembers = user.role === 'Superadmin'
      ? projectMembers
      : allProjectMembers.filter((member) => accessibleProjectIds.has(member.projectId));
    const visibleSubsystemUploaders = (Array.isArray(subsystemUploaders) ? subsystemUploaders as any[] : [])
      .filter((item) => visibleSystemIds.has(item.systemId));
    return {
      user,
      users,
      configs: this.sanitizeConfigs(configs),
      projects: visibleProjects,
      systems: visibleSystems,
      subsystems: visibleSubsystems,
      projectMembers: visibleProjectMembers,
      subsystemUploaders: visibleSubsystemUploaders,
      recentNumbers,
      latestNumbers,
      latestUploadRecords,
      recentUploads,
      agents,
      backups,
    };
  }

  async setUserRole(req: Request, id: string, body: { role: string; enabled?: boolean }) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    if (!ROLES.includes(body.role as Role)) throw new BadRequestException('角色不合法');
    const rows = await this.rows(sql`
      UPDATE ms_users SET role=${body.role}, enabled=${body.enabled ?? true}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${id}
      RETURNING id, display_name AS "displayName", role, enabled
    `);
    await this.audit('role_changed', 'info', user, '修改用户角色', { id, role: body.role, enabled: body.enabled ?? true });
    return rows[0];
  }

  async saveUser(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    return this.saveManagedUser(user, body);
  }

  async saveUsers(req: Request, body: { users: any[]; role: string; projectIds: string[] }) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    const users = Array.isArray(body?.users) ? body.users : [];
    if (!users.length) throw new BadRequestException('请粘贴并解析至少一个企业用户');
    if (users.length > 200) throw new BadRequestException('单次最多批量导入 200 个用户');
    const role = String(body?.role || 'User') as Role;
    if (!ROLES.includes(role)) throw new BadRequestException('角色不合法');
    const projectIds = Array.isArray(body?.projectIds) ? body.projectIds : [];
    const normalized = users.map((item) => ({
      ...item,
      role,
      projectIds,
      feishuUserId: String(item?.feishuUserId || '').trim(),
      displayName: String(item?.displayName || '').trim(),
    }));
    if (normalized.some((item) => !item.feishuUserId || !item.displayName)) {
      throw new BadRequestException('批量用户中存在缺少飞书身份或显示名称的记录');
    }
    const uniqueUsers = Array.from(new Map(normalized.map((item) => [item.feishuUserId, item])).values());
    const saved = [];
    for (const item of uniqueUsers) saved.push(await this.saveManagedUser(user, item));
    await this.audit('users_batch_saved', 'info', user, '批量添加或更新用户', {
      count: saved.length,
      role,
      projectIds,
    });
    return { count: saved.length, users: saved };
  }

  private async saveManagedUser(user: CurrentUser, body: any) {
    const feishuUserId = String(body.feishuUserId || '').trim();
    const apaasUserId = String(body.apaasUserId || body.userId || '').trim();
    const openId = apaasUserId || feishuUserId;
    const displayName = String(body.displayName || '').trim();
    const email = String(body.email || '').trim() || null;
    const role = String(body.role || 'User') as Role;
    if (!feishuUserId) throw new BadRequestException('请选择企业飞书用户');
    if (!displayName) throw new BadRequestException('所选用户缺少显示名称');
    if (!ROLES.includes(role)) throw new BadRequestException('角色不合法');
    const existing = await this.rows<CurrentUser>(sql`
      SELECT id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
             display_name AS "displayName", role, enabled
      FROM ms_users
      WHERE feishu_open_id IN (${openId}, ${feishuUserId})
         OR feishu_user_id IN (${openId}, ${feishuUserId})
      LIMIT 1
    `);
    if (existing[0]) {
      const rows = await this.rows<CurrentUser>(sql`
        UPDATE ms_users
        SET feishu_open_id=${openId},
            feishu_user_id=${feishuUserId},
            email=${email},
            display_name=${displayName},
            role=${role},
            enabled=true,
            updated_at=CURRENT_TIMESTAMP
        WHERE id=${existing[0].id}
        RETURNING id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
                  display_name AS "displayName", role, enabled
      `);
      await this.setUserProjectsInternal(rows[0].id, body.projectIds || [], user.displayName);
      await this.rememberUserIdentityAliases(rows[0].id, [apaasUserId, feishuUserId, openId], 'user-management');
      await this.audit('user_saved', 'info', user, '添加或更新用户', { id: rows[0].id, role, projectIds: body.projectIds || [], apaasUserId, feishuUserId });
      return rows[0];
    }
    const rows = await this.rows<CurrentUser>(sql`
      INSERT INTO ms_users(feishu_open_id, feishu_user_id, email, display_name, role, enabled)
      VALUES(${openId}, ${feishuUserId}, ${email}, ${displayName}, ${role}, true)
      ON CONFLICT(feishu_open_id) DO UPDATE SET
        feishu_user_id=EXCLUDED.feishu_user_id,
        email=EXCLUDED.email,
        display_name=EXCLUDED.display_name,
        role=EXCLUDED.role,
        enabled=true,
        updated_at=CURRENT_TIMESTAMP
      RETURNING id, feishu_open_id AS "feishuOpenId", feishu_user_id AS "feishuUserId", email,
                display_name AS "displayName", role, enabled
    `);
    await this.setUserProjectsInternal(rows[0].id, body.projectIds || [], user.displayName);
    await this.rememberUserIdentityAliases(rows[0].id, [apaasUserId, feishuUserId, openId], 'user-management');
    await this.audit('user_saved', 'info', user, '添加或更新用户', { id: rows[0].id, role, projectIds: body.projectIds || [], apaasUserId, feishuUserId });
    return rows[0];
  }

  async deleteUser(req: Request, id: string) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    if (id === user.id) throw new BadRequestException('不能删除当前登录用户');
    const rows = await this.db.transaction(async (tx: any) => {
      await tx.execute(sql`DELETE FROM ms_project_members WHERE user_id=${id}`);
      return await tx.execute(sql`DELETE FROM ms_users WHERE id=${id} RETURNING id, display_name AS "displayName", role, enabled`) as any[];
    });
    if (!rows[0]) throw new NotFoundException('用户不存在或已删除');
    await this.audit('user_deleted', 'warn', user, '删除用户', { id, displayName: rows[0].displayName });
    return { ok: true };
  }

  async transferUserData(req: Request, sourceUserId: string, targetUserId: string) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    const cleanTargetUserId = String(targetUserId || '').trim();
    if (!cleanTargetUserId) throw new BadRequestException('请选择接收数据的在职员工');
    if (sourceUserId === cleanTargetUserId) throw new BadRequestException('不能转移给同一个用户');

    const sourceRows = await this.rows<any>(sql`
      SELECT id, display_name AS "displayName", enabled
      FROM ms_users
      WHERE id=${sourceUserId}
      LIMIT 1
    `);
    const targetRows = await this.rows<any>(sql`
      SELECT id, display_name AS "displayName", enabled
      FROM ms_users
      WHERE id=${cleanTargetUserId}
      LIMIT 1
    `);
    const source = sourceRows[0];
    const target = targetRows[0];
    if (!source) throw new NotFoundException('待转移用户不存在');
    if (!target) throw new NotFoundException('接收用户不存在');
    if (target.enabled === false) throw new BadRequestException('接收用户必须是在职启用状态');

    const summary: Record<string, number> = {};
    const updateCount = async (tx: any, key: string, statement: any) => {
      const result = await tx.execute(statement);
      summary[key] = Number(result?.rowCount || result?.count || 0);
    };

    await this.db.transaction(async (tx: any) => {
      await updateCount(tx, 'numberRequests', sql`UPDATE ms_number_requests SET user_id=${target.id} WHERE user_id=${source.id}`);
      await updateCount(tx, 'numberBatches', sql`UPDATE ms_number_batches SET created_by=${target.displayName} WHERE created_by=${source.displayName}`);
      await updateCount(tx, 'numberState', sql`UPDATE ms_number_state SET updated_by=${target.displayName} WHERE updated_by=${source.displayName}`);
      await updateCount(tx, 'uploadBatches', sql`UPDATE ms_upload_batches SET submitted_by_user_id=${target.id}, submitted_by_name=${target.displayName} WHERE submitted_by_user_id=${source.id} OR submitted_by_name=${source.displayName}`);
      await updateCount(tx, 'uploadFiles', sql`UPDATE ms_upload_files SET imported_by=${target.displayName} WHERE imported_by=${source.displayName}`);
      await updateCount(tx, 'modelVersions', sql`UPDATE ms_model_versions SET imported_by=${target.displayName} WHERE imported_by=${source.displayName}`);
      const duplicateMasters = await tx.execute(sql`
        SELECT source_master.id AS "sourceMasterId", target_master.id AS "targetMasterId"
        FROM ms_model_manage_masters source_master
        JOIN ms_model_manage_masters target_master ON target_master.owner_user_id=${target.id}
          AND target_master.model_number=source_master.model_number
        WHERE source_master.owner_user_id=${source.id}
      `) as any[];
      for (const item of duplicateMasters) {
        await tx.execute(sql`UPDATE ms_model_manage_nodes SET master_id=${item.targetMasterId} WHERE owner_user_id=${source.id} AND master_id=${item.sourceMasterId}`);
        await tx.execute(sql`DELETE FROM ms_model_manage_masters WHERE id=${item.sourceMasterId} AND owner_user_id=${source.id}`);
      }
      await updateCount(tx, 'modelManageComponents', sql`UPDATE ms_model_manage_components SET owner_user_id=${target.id}, updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=${source.id}`);
      await updateCount(tx, 'modelManageMasters', sql`UPDATE ms_model_manage_masters SET owner_user_id=${target.id}, updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=${source.id}`);
      await updateCount(tx, 'modelManageNodes', sql`UPDATE ms_model_manage_nodes SET owner_user_id=${target.id}, updated_at=CURRENT_TIMESTAMP WHERE owner_user_id=${source.id}`);
      await tx.execute(sql`
        INSERT INTO ms_project_members(project_id, user_id, created_by)
        SELECT project_id, ${target.id}, ${target.displayName}
        FROM ms_project_members
        WHERE user_id=${source.id}
        ON CONFLICT(project_id, user_id) DO NOTHING
      `);
      await tx.execute(sql`
        INSERT INTO ms_subsystem_uploaders(scope_key, system_id, subsystem_id, user_id, created_by)
        SELECT scope_key, system_id, subsystem_id, ${target.id}, ${target.displayName}
        FROM ms_subsystem_uploaders
        WHERE user_id=${source.id}
        ON CONFLICT(scope_key, user_id) DO NOTHING
      `);
      await updateCount(tx, 'subsystemUploaders', sql`DELETE FROM ms_subsystem_uploaders WHERE user_id=${source.id}`);
      await updateCount(tx, 'projectMembers', sql`DELETE FROM ms_project_members WHERE user_id=${source.id}`);
      await updateCount(tx, 'projectMemberCreators', sql`UPDATE ms_project_members SET created_by=${target.displayName} WHERE created_by=${source.displayName}`);
      await updateCount(tx, 'quarantineBatches', sql`UPDATE ms_quarantine_batches SET created_by=${target.displayName} WHERE created_by=${source.displayName}`);
      await updateCount(tx, 'auditLogs', sql`UPDATE ms_audit_logs SET user_id=${target.id}, user_name=${target.displayName} WHERE user_id=${source.id} OR user_name=${source.displayName}`);
    });

    await this.audit('user_data_transferred', 'warn', user, '转移离职员工数据', {
      sourceUserId: source.id,
      sourceName: source.displayName,
      targetUserId: target.id,
      targetName: target.displayName,
      summary,
    });
    return { ok: true, summary };
  }

  async setUserProjects(req: Request, id: string, projectIds: string[]) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    await this.setUserProjectsInternal(id, projectIds, user.displayName);
    await this.audit('user_projects_changed', 'info', user, '修改用户项目权限', { id, projectIds });
    return { ok: true };
  }

  private async setUserProjectsInternal(userId: string, projectIds: string[], updatedBy: string) {
    const cleanProjectIds = Array.from(new Set((projectIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
    await this.db.transaction(async (tx: any) => {
      await tx.execute(sql`DELETE FROM ms_project_members WHERE user_id=${userId}`);
      for (const projectId of cleanProjectIds) {
        await tx.execute(sql`
          INSERT INTO ms_project_members(project_id, user_id, created_by)
          VALUES(${projectId}, ${userId}, ${updatedBy})
          ON CONFLICT(project_id, user_id) DO NOTHING
        `);
      }
      for (const projectId of cleanProjectIds) {
        await tx.execute(sql`
          UPDATE ms_projects SET member_policy_initialized=true, updated_at=CURRENT_TIMESTAMP
          WHERE id=${projectId}
        `);
      }
      await tx.execute(sql`
        DELETE FROM ms_subsystem_uploaders su
        USING ms_systems s, ms_users u
        WHERE su.system_id=s.id AND su.user_id=${userId} AND u.id=su.user_id AND u.role<>'Superadmin'
          AND NOT EXISTS (
            SELECT 1 FROM ms_project_members pm WHERE pm.project_id=s.project_id AND pm.user_id=su.user_id
          )
      `);
    });
  }

  async setConfig(req: Request, key: string, value: string) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    await this.db.execute(sql`
      INSERT INTO ms_config(key, value, updated_by) VALUES(${key}, ${value}, ${user.displayName})
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=CURRENT_TIMESTAMP
    `);
    await this.audit('config_changed', 'info', user, '修改全局配置', { key });
    return { ok: true };
  }

  async saveProject(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    const code = normalizeCode(body.code);
    const name = String(body.name || '').trim();
    if (!name) throw new BadRequestException('项目名称不能为空');
    if (!body.name || !PROJECT_RE.test(code)) throw new BadRequestException('项目名称或代号不合法');
    const extensions = JSON.stringify((body.allowedExtensions || ['.prt']).map((v: string) => String(v).trim().toLowerCase()).filter(Boolean));
    const existing = await this.rows<any>(sql`SELECT id, name, code, is_active AS "isActive" FROM ms_projects WHERE code=${code} LIMIT 1`);
    if (existing[0] && String(existing[0].name || '') !== name && !body.confirmNameChange) {
      throw new BadRequestException(`项目代号 ${code} 已被项目「${existing[0].name}」占用，请确认是否更改项目名称；如是新建项目，需更换项目代号`);
    }
    const nextIsActive = user.role === 'Superadmin'
      ? (body.isActive ?? existing[0]?.isActive ?? true)
      : (existing[0]?.isActive ?? true);
    const rows = await this.rows(sql`
      INSERT INTO ms_projects(name, code, allowed_extensions_json, is_active)
      VALUES(${name}, ${code}, ${extensions}, ${nextIsActive})
      ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name, allowed_extensions_json=EXCLUDED.allowed_extensions_json, is_active=EXCLUDED.is_active, updated_at=CURRENT_TIMESTAMP
      RETURNING id, name, code, is_active AS "isActive", allowed_extensions_json AS "allowedExtensionsJson"
    `);
    await this.audit('config_changed', 'info', user, '保存项目配置', { code });
    return rows[0];
  }

  async setProjectActive(req: Request, id: string, isActive: boolean) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    const rows = await this.rows(sql`
      UPDATE ms_projects
      SET is_active=${Boolean(isActive)}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${id}
      RETURNING id, name, code, is_active AS "isActive", allowed_extensions_json AS "allowedExtensionsJson"
    `);
    if (!rows[0]) throw new NotFoundException('项目不存在');
    await this.audit('config_changed', 'info', user, '修改项目启用状态', { id, code: rows[0].code, isActive: Boolean(isActive) });
    return rows[0];
  }

  async deleteProject(req: Request, id: string) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    const projectRows = await this.rows<any>(sql`SELECT id, name, code FROM ms_projects WHERE id=${id} LIMIT 1`);
    const project = projectRows[0];
    if (!project) throw new NotFoundException('项目不存在');

    const allocationRows = await this.rows(sql`
      SELECT 1
      FROM ms_number_batches
      WHERE project_code=${project.code}
      LIMIT 1
    `);
    const requestRows = await this.rows(sql`
      SELECT 1
      FROM ms_number_requests
      WHERE project_id=${id} AND (status='success' OR numbers_json IS NOT NULL)
      LIMIT 1
    `);
    const stateRows = await this.rows(sql`
      SELECT 1
      FROM ms_number_state
      WHERE project_code=${project.code} AND last_seq > 0
      LIMIT 1
    `);
    if (allocationRows[0] || requestRows[0] || stateRows[0]) {
      throw new BadRequestException(`项目 ${project.code} 已产生模型号，不允许删除。如需停止使用，请将项目设置为停用。`);
    }

    await this.db.transaction(async (tx: any) => {
      const systemRows = await tx.execute(sql`SELECT id FROM ms_systems WHERE project_id=${id}`) as any[];
      if (systemRows.length) {
        await tx.execute(sql`
          DELETE FROM ms_subsystems
          WHERE system_id IN (${sql.join(systemRows.map((row) => sql`${row.id}`), sql`, `)})
        `);
      }
      await tx.execute(sql`DELETE FROM ms_project_members WHERE project_id=${id}`);
      await tx.execute(sql`DELETE FROM ms_systems WHERE project_id=${id}`);
      await tx.execute(sql`DELETE FROM ms_projects WHERE id=${id}`);
    });
    await this.audit('config_changed', 'warn', user, '删除项目配置', { id, code: project.code, name: project.name });
    return { ok: true };
  }

  async saveSystem(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    const code = normalizeCode(body.code);
    if (!body.projectId || !body.name || !SYSTEM_RE.test(code)) throw new BadRequestException('系统配置不合法');
    const conflicts = await this.rows(sql`
      SELECT code FROM ms_systems WHERE name=${body.name} AND project_id <> ${body.projectId} LIMIT 1
    `);
    if (conflicts[0] && conflicts[0].code !== code) throw new BadRequestException('同名系统跨项目代号必须保持一致');
    const rows = await this.rows(sql`
      INSERT INTO ms_systems(project_id, name, code, is_active)
      VALUES(${body.projectId}, ${body.name}, ${code}, ${body.isActive ?? true})
      ON CONFLICT(project_id, code) DO UPDATE SET name=EXCLUDED.name, is_active=EXCLUDED.is_active, updated_at=CURRENT_TIMESTAMP
      RETURNING id, project_id AS "projectId", name, code, is_active AS "isActive"
    `);
    await this.audit('config_changed', 'info', user, '保存系统配置', { code });
    return rows[0];
  }

  async saveSubsystem(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    const code = normalizeCode(body.code);
    if (!body.systemId || !body.name) throw new BadRequestException('子系统配置不合法');
    if (!SUBSYSTEM_CODE_RE.test(code)) throw new BadRequestException('二级子系统代号必须为3或4位大写字母或数字组合');
    const systemRows = await this.rows(sql`SELECT project_id AS "projectId", name FROM ms_systems WHERE id=${body.systemId}`);
    if (!systemRows[0]) throw new NotFoundException('系统不存在');
    await this.requireProjectAccess(user, systemRows[0].projectId, 'save_subsystem');

    if (body.id) {
      await this.ensureUploadRulesSchema();
      await this.ensureModelManageSchema();
      const targetRows = await this.rows<any>(sql`
        SELECT sub.id, sub.name, sub.code, sub.system_id AS "systemId", sys.code AS "systemCode",
               sys.project_id AS "projectId", p.code AS "projectCode"
        FROM ms_subsystems sub
        JOIN ms_systems sys ON sys.id=sub.system_id
        JOIN ms_projects p ON p.id=sys.project_id
        WHERE sub.id=${body.id}
        LIMIT 1
      `);
      const target = targetRows[0];
      if (!target) throw new NotFoundException('子系统不存在');
      if (target.systemId !== body.systemId) throw new BadRequestException('不支持跨系统修改子系统归属');
      const codeConflicts = await this.rows<any>(sql`
        SELECT id FROM ms_subsystems WHERE system_id=${body.systemId} AND code=${code} AND id <> ${target.id} LIMIT 1
      `);
      if (codeConflicts[0]) throw new BadRequestException(`子系统代号 ${code} 已被当前系统中的其他子系统占用`);
      if (target.code !== code) {
        const occupiedRows = await this.rows<any>(sql`
          SELECT
            EXISTS(SELECT 1 FROM ms_number_batches WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
            OR EXISTS(SELECT 1 FROM ms_number_requests WHERE subsystem_id=${target.id} AND (status='success' OR numbers_json IS NOT NULL))
            OR EXISTS(SELECT 1 FROM ms_upload_batches WHERE target_project_code=${target.projectCode} AND target_system_code=${target.systemCode} AND target_subsystem_code=${target.code})
            OR EXISTS(SELECT 1 FROM ms_model_manage_components WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
            OR EXISTS(SELECT 1 FROM ms_model_manage_masters WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
            OR EXISTS(SELECT 1 FROM ms_model_baselines WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
            OR EXISTS(SELECT 1 FROM ms_model_deployments WHERE target_project_code=${target.projectCode} AND target_system_code=${target.systemCode} AND target_subsystem_code=${target.code})
            AS occupied
        `);
        if (occupiedRows[0]?.occupied) {
          throw new BadRequestException(`子系统 ${target.systemCode}${target.code} 已产生模型号、上传记录或模型号管理数据，不允许修改代号；请新建子系统并停用原子系统`);
        }
      }
      const rows = await this.rows(sql`
        UPDATE ms_subsystems
        SET name=${body.name}, code=${code}, is_active=${body.isActive ?? true}, updated_at=CURRENT_TIMESTAMP
        WHERE id=${target.id}
        RETURNING id, system_id AS "systemId", name, code, is_active AS "isActive"
      `);
      await this.audit('config_changed', 'info', user, '更新子系统配置', {
        id: target.id,
        previousCode: target.code,
        code,
      });
      return rows[0];
    }
    const conflicts = await this.rows(sql`
      SELECT sub.code
      FROM ms_subsystems sub
      JOIN ms_systems sys ON sys.id=sub.system_id
      WHERE sub.name=${body.name} AND sub.system_id=${body.systemId} AND sub.code <> ${code}
      LIMIT 1
    `);
    if (conflicts[0]) throw new BadRequestException(`当前系统已存在名称为「${body.name}」的子系统，代号为 ${conflicts[0].code}；请在原记录上修改代号`);
    const rows = await this.rows(sql`
      INSERT INTO ms_subsystems(system_id, name, code, is_active)
      VALUES(${body.systemId}, ${body.name}, ${code}, ${body.isActive ?? true})
      ON CONFLICT(system_id, code) DO UPDATE SET name=EXCLUDED.name, is_active=EXCLUDED.is_active, updated_at=CURRENT_TIMESTAMP
      RETURNING id, system_id AS "systemId", name, code, is_active AS "isActive"
    `);
    await this.audit('config_changed', 'info', user, '保存子系统配置', { code });
    return rows[0];
  }

  async deleteSubsystem(req: Request, id: string) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    await this.ensureUploadRulesSchema();
    await this.ensureModelManageSchema();
    const targetRows = await this.rows<any>(sql`
      SELECT sub.id, sub.name, sub.code, sys.id AS "systemId", sys.code AS "systemCode",
             sys.project_id AS "projectId", p.code AS "projectCode"
      FROM ms_subsystems sub
      JOIN ms_systems sys ON sys.id=sub.system_id
      JOIN ms_projects p ON p.id=sys.project_id
      WHERE sub.id=${id}
      LIMIT 1
    `);
    const target = targetRows[0];
    if (!target) throw new NotFoundException('子系统不存在');
    await this.requireProjectAccess(user, target.projectId, 'delete_subsystem');

    const occupiedRows = await this.rows<any>(sql`
      SELECT
        EXISTS(SELECT 1 FROM ms_number_batches WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
        OR EXISTS(SELECT 1 FROM ms_number_requests WHERE subsystem_id=${id} AND (status='success' OR numbers_json IS NOT NULL))
        OR EXISTS(SELECT 1 FROM ms_upload_batches WHERE target_project_code=${target.projectCode} AND target_system_code=${target.systemCode} AND target_subsystem_code=${target.code})
        OR EXISTS(SELECT 1 FROM ms_model_manage_components WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
        OR EXISTS(SELECT 1 FROM ms_model_manage_masters WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.code})
        OR EXISTS(SELECT 1 FROM ms_model_deployments WHERE target_project_code=${target.projectCode} AND target_system_code=${target.systemCode} AND target_subsystem_code=${target.code})
        AS occupied
    `);
    if (occupiedRows[0]?.occupied) {
      throw new BadRequestException(`子系统 ${target.systemCode}${target.code} 已产生模型号、上传记录或模型号管理数据，不允许删除`);
    }

    await this.db.transaction(async (tx: any) => {
      await tx.execute(sql`DELETE FROM ms_subsystem_uploaders WHERE subsystem_id=${id} OR scope_key=${this.subsystemScopeKey(target.systemId, id)}`);
      await tx.execute(sql`DELETE FROM ms_subsystems WHERE id=${id}`);
    });
    await this.audit('config_changed', 'warn', user, '删除子系统配置', {
      id,
      projectCode: target.projectCode,
      systemCode: target.systemCode,
      subsystemCode: target.code,
      name: target.name,
    });
    return { ok: true };
  }

  private subsystemScopeKey(systemId: string, subsystemId?: string | null) {
    return subsystemId && subsystemId !== '__system__' ? `subsystem:${subsystemId}` : `system:${systemId}:000`;
  }

  async setSubsystemUploaders(req: Request, systemId: string, subsystemId: string | null | undefined, userIds: string[]) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    await this.ensureUploadRulesSchema();
    const normalizedSubsystemId = subsystemId && subsystemId !== '__system__' ? String(subsystemId) : null;
    const targetRows = await this.rows<any>(sql`
      SELECT s.id AS "systemId", s.project_id AS "projectId", sub.id AS "subsystemId"
      FROM ms_systems s
      LEFT JOIN ms_subsystems sub ON sub.system_id=s.id AND sub.id=${normalizedSubsystemId}
      WHERE s.id=${systemId}
      LIMIT 1
    `);
    const target = targetRows[0];
    if (!target || (normalizedSubsystemId && !target.subsystemId)) throw new NotFoundException('系统或子系统不存在');
    await this.requireProjectAccess(user, target.projectId, 'configure_subsystem_uploaders');
    const cleanUserIds = Array.from(new Set((userIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
    let candidates: any[] = [];
    if (cleanUserIds.length) {
      const inList = sql.join(cleanUserIds.map((id) => sql`${id}`), sql`, `);
      candidates = await this.rows<any>(sql`
        SELECT u.id, u.role
        FROM ms_users u
        WHERE u.id IN (${inList}) AND u.enabled=true
      `);
      if (candidates.length !== cleanUserIds.length) {
        throw new BadRequestException('负责人必须是用户管理中已启用的用户');
      }
    }
    const scopeKey = this.subsystemScopeKey(systemId, normalizedSubsystemId);
    await this.db.transaction(async (tx: any) => {
      for (const candidate of candidates) {
        if (candidate.role === 'Superadmin') continue;
        await tx.execute(sql`
          INSERT INTO ms_project_members(project_id, user_id, created_by)
          VALUES(${target.projectId}, ${candidate.id}, ${user.displayName})
          ON CONFLICT(project_id, user_id) DO NOTHING
        `);
      }
      await tx.execute(sql`DELETE FROM ms_subsystem_uploaders WHERE scope_key=${scopeKey}`);
      for (const userId of cleanUserIds) {
        await tx.execute(sql`
          INSERT INTO ms_subsystem_uploaders(scope_key, system_id, subsystem_id, user_id, created_by)
          VALUES(${scopeKey}, ${systemId}, ${normalizedSubsystemId}, ${userId}, ${user.displayName})
        `);
      }
    });
    await this.audit('subsystem_uploaders_changed', 'info', user, normalizedSubsystemId ? '修改二级系统负责人' : '修改一级系统负责人', {
      systemId,
      subsystemId: normalizedSubsystemId || '__system__',
      userIds: cleanUserIds,
      projectMembersEnsured: candidates.filter((item) => item.role !== 'Superadmin').map((item) => item.id),
    });
    return { ok: true, scopeKey, userIds: cleanUserIds };
  }

  private async requireSubsystemUploadAccess(user: CurrentUser, target: any) {
    await this.ensureUploadRulesSchema();
    const scopeKey = this.subsystemScopeKey(target.systemId, target.subsystemId);
    const rows = await this.rows<any>(sql`
      SELECT su.user_id AS "userId", u.display_name AS "displayName"
      FROM ms_subsystem_uploaders su
      JOIN ms_users u ON u.id=su.user_id AND u.enabled=true
      WHERE su.scope_key=${scopeKey}
      ORDER BY u.display_name
    `);
    if (!rows.length) {
      throw new ForbiddenException(`${target.subsystemCode === '000' ? '一级系统' : '二级系统'} ${target.systemCode}${target.subsystemCode} 尚未配置负责人，请先在项目配置中指定上传负责人`);
    }
    if (!rows.some((item) => item.userId === user.id)) {
      throw new ForbiddenException(`你不是${target.subsystemCode === '000' ? '一级系统' : '二级系统'} ${target.systemCode}${target.subsystemCode} 的负责人，无权向该范围上传模型`);
    }
    return rows;
  }

  async setProjectMembers(req: Request, projectId: string, userIds: string[]) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    await this.db.transaction(async (tx: any) => {
      await tx.execute(sql`DELETE FROM ms_project_members WHERE project_id=${projectId}`);
      for (const userId of userIds) {
        await tx.execute(sql`INSERT INTO ms_project_members(project_id, user_id, created_by) VALUES(${projectId}, ${userId}, ${user.displayName})`);
      }
      await tx.execute(sql`
        DELETE FROM ms_subsystem_uploaders su
        USING ms_systems s, ms_users u
        WHERE su.system_id=s.id AND s.project_id=${projectId} AND u.id=su.user_id AND u.role<>'Superadmin'
          AND NOT EXISTS (
            SELECT 1 FROM ms_project_members pm WHERE pm.project_id=${projectId} AND pm.user_id=su.user_id
          )
      `);
      await tx.execute(sql`UPDATE ms_projects SET member_policy_initialized=true, updated_at=CURRENT_TIMESTAMP WHERE id=${projectId}`);
    });
    await this.audit('config_changed', 'info', user, '保存项目成员', { projectId, count: userIds.length });
    return { ok: true };
  }

  private async loadTarget(projectId: string, systemId: string, subsystemId?: string | null) {
    if (!projectSystemTargetSchema.safeParse({ projectId, systemId }).success) {
      throw new BadRequestException('项目或系统选择无效，请重新选择后重试');
    }
    if (subsystemId && subsystemId !== '__system__'
      && !modelNumberTargetSchema.safeParse({ projectId, systemId, subsystemId }).success) {
      throw new BadRequestException('子系统选择无效，请重新选择后重试');
    }
    const rows = await this.rows<any>(sql`
      SELECT p.id AS "projectId", p.code AS "projectCode", p.name AS "projectName",
             p.allowed_extensions_json AS "allowedExtensionsJson", p.member_policy_initialized AS "memberPolicyInitialized",
             s.id AS "systemId", s.code AS "systemCode", s.name AS "systemName"
      FROM ms_projects p JOIN ms_systems s ON s.project_id=p.id
      WHERE p.id=${projectId} AND s.id=${systemId} AND p.is_active=true AND s.is_active=true
      LIMIT 1
    `);
    if (!rows[0]) throw new NotFoundException('项目或系统不存在');
    if (!subsystemId || subsystemId === '__system__') return { ...rows[0], subsystemId: null, subsystemCode: '000', subsystemName: '系统级' };
    const subRows = await this.rows(sql`SELECT id, code, name FROM ms_subsystems WHERE id=${subsystemId} AND system_id=${systemId} AND is_active=true LIMIT 1`);
    if (!subRows[0]) throw new NotFoundException('子系统不存在');
    return { ...rows[0], subsystemId: subRows[0].id, subsystemCode: subRows[0].code, subsystemName: subRows[0].name };
  }

  private async userCanAccessProject(user: CurrentUser, projectId: string): Promise<boolean> {
    if (user.role === 'Superadmin') return true;
    const rows = await this.rows<any>(sql`SELECT member_policy_initialized AS "memberPolicyInitialized" FROM ms_projects WHERE id=${projectId}`);
    if (!rows[0]) return false;
    if (!rows[0].memberPolicyInitialized) return true;
    const members = await this.rows(sql`SELECT 1 FROM ms_project_members WHERE project_id=${projectId} AND user_id=${user.id} LIMIT 1`);
    return Boolean(members[0]);
  }

  private async requireProjectAccess(user: CurrentUser, projectId: string, action: string) {
    if (!(await this.userCanAccessProject(user, projectId))) {
      await this.audit('auth_block', 'warn', user, '项目权限拦截', { projectId, action });
      throw new ForbiddenException('当前账号无权访问该项目');
    }
  }

  async allocateNumbers(req: Request, body: any) {
    if (!modelNumberTargetSchema.safeParse(body).success) {
      throw new BadRequestException('请完整选择有效的项目、系统和子系统后再生成模型号');
    }
    const user = await this.ensureCurrentUser(req);
    const count = Number(body.count || 0);
    const modelType = String(body.modelType || '') as ModelType;
    const requestKey = String(body.requestKey || crypto.randomUUID());
    if (!MODEL_TYPES.includes(modelType)) throw new BadRequestException('模型类型不合法');
    if (!Number.isInteger(count) || count < 1 || count > 99) throw new BadRequestException('数量必须在 1-99 之间');
    const target = await this.loadTarget(body.projectId, body.systemId, body.subsystemId);
    await this.requireProjectAccess(user, target.projectId, 'allocate');

    const result = await this.db.transaction(async (tx: any) => {
      const existing = await tx.execute(sql`SELECT status, numbers_json AS "numbersJson" FROM ms_number_requests WHERE request_key=${requestKey} LIMIT 1`) as any[];
      if (existing[0]?.status === 'success') {
        return { numbers: safeJsonParse<string[]>(existing[0].numbersJson, []), reused: true, requestKey };
      }
      await tx.execute(sql`
        INSERT INTO ms_number_requests(request_key, user_id, project_id, system_id, subsystem_id, model_type, requested_count, status)
        VALUES(${requestKey}, ${user.id}, ${target.projectId}, ${target.systemId}, ${target.subsystemId}, ${modelType}, ${count}, 'running')
        ON CONFLICT(request_key) DO NOTHING
      `);
      await tx.execute(sql`
        INSERT INTO ms_number_state(project_code, system_code, subsystem_code, model_type, last_seq, updated_by)
        VALUES(${target.projectCode}, ${target.systemCode}, ${target.subsystemCode}, ${modelType}, 0, ${user.displayName})
        ON CONFLICT(project_code, system_code, subsystem_code, model_type) DO NOTHING
      `);
      const seqRows = await tx.execute(sql`
        SELECT last_seq AS "lastSeq" FROM ms_number_state
        WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.subsystemCode} AND model_type=${modelType}
        FOR UPDATE
      `) as any[];
      const startSeq = Number(seqRows[0]?.lastSeq || 0) + 1;
      const endSeq = startSeq + count - 1;
      const numbers = Array.from({ length: count }, (_, idx) => {
        const serial = String(startSeq + idx).padStart(4, '0');
        return `${target.projectCode}-${target.systemCode}${target.subsystemCode}-${modelTypeToCode(modelType)}${serial}`;
      });
      await tx.execute(sql`
        UPDATE ms_number_state SET last_seq=${endSeq}, lock_version=lock_version+1, updated_at=CURRENT_TIMESTAMP, updated_by=${user.displayName}
        WHERE project_code=${target.projectCode} AND system_code=${target.systemCode} AND subsystem_code=${target.subsystemCode} AND model_type=${modelType}
      `);
      await tx.execute(sql`
        INSERT INTO ms_number_batches(request_key, project_code, project_name, system_code, system_name, subsystem_code, subsystem_name, model_type, start_seq, end_seq, count, numbers_json, created_by)
        VALUES(${requestKey}, ${target.projectCode}, ${target.projectName}, ${target.systemCode}, ${target.systemName}, ${target.subsystemCode}, ${target.subsystemName}, ${modelType}, ${startSeq}, ${endSeq}, ${count}, ${JSON.stringify(numbers)}, ${user.displayName})
      `);
      await tx.execute(sql`
        UPDATE ms_number_requests SET status='success', numbers_json=${JSON.stringify(numbers)}, finished_at=CURRENT_TIMESTAMP, error_message=NULL WHERE request_key=${requestKey}
      `);
      return { numbers, reused: false, requestKey };
    });
    await this.audit('number_allocated', 'info', user, '生成模型号', { requestKey, count, target: target.projectCode });
    return result;
  }

  async numberHistory(req: Request, query: any) {
    const user = await this.ensureCurrentUser(req);
    const limit = Math.min(Number(query?.limit || 100), 5000);
    const filters = await this.resolveNumberFilters(query);
    const requestedCreator = String(query?.createdBy || '').trim() || null;
    const creator = user.role === 'User' ? user.displayName : requestedCreator;
    return this.numberHistoryRows(user, limit, filters, creator);
  }

  private async latestNumberResult(user: CurrentUser): Promise<string[]> {
    const rows = await this.rows<{ numbersJson: string }>(sql`
      SELECT numbers_json AS "numbersJson"
      FROM ms_number_batches
      WHERE created_by=${user.displayName}
      ORDER BY created_at DESC
      LIMIT 1
    `);
    return safeJsonParse<string[]>(rows[0]?.numbersJson, []);
  }

  private async resolveNumberFilters(query: any) {
    const projectId = String(query?.projectId || '').trim();
    const systemId = String(query?.systemId || '').trim();
    const subsystemId = String(query?.subsystemId || '').trim();
    let projectCode: string | null = null;
    let systemCode: string | null = null;
    let subsystemCode: string | null = null;

    if (projectId) {
      const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_projects WHERE id=${projectId} LIMIT 1`);
      projectCode = rows[0]?.code || null;
    }
    if (systemId) {
      const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_systems WHERE id=${systemId} LIMIT 1`);
      systemCode = rows[0]?.code || null;
    }
    if (subsystemId) {
      if (subsystemId === '__system__') {
        subsystemCode = '000';
      } else {
        const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_subsystems WHERE id=${subsystemId} LIMIT 1`);
        subsystemCode = rows[0]?.code || null;
      }
    }

    return { projectCode, systemCode, subsystemCode };
  }

  private async numberHistoryRows(
    user: CurrentUser,
    limit: number,
    filters: { projectCode: string | null; systemCode: string | null; subsystemCode: string | null },
    creator: string | null = user.displayName,
  ) {
    const { projectCode, systemCode, subsystemCode } = filters;
    const batches = await this.rows<any>(sql`
      SELECT
        project_name AS "project",
        system_name AS "system",
        subsystem_name AS "subsystem",
        model_type AS "modelType",
        numbers_json AS "numbersJson",
        created_at AS "createdAt",
        created_by AS "createdBy"
      FROM ms_number_batches
      WHERE (${creator}::text IS NULL OR created_by=${creator})
        AND (${projectCode}::text IS NULL OR project_code=${projectCode})
        AND (${systemCode}::text IS NULL OR system_code=${systemCode})
        AND (${subsystemCode}::text IS NULL OR subsystem_code=${subsystemCode})
      ORDER BY created_at DESC
      LIMIT ${limit}
    `);
    const history = batches.flatMap((batch) => {
      const type = batch.modelType === 'assembly'
        ? '正式件-装配体'
        : batch.modelType === 'trial' ? '试制件' : '正式件-零件';
      return safeJsonParse<string[]>(batch.numbersJson, []).map((modelNumber) => ({
        project: batch.project,
        system: batch.system,
        subsystem: batch.subsystem,
        type,
        modelNumber,
        fileName: '未占用/未上传',
        createdAt: batch.createdAt,
        createdBy: batch.createdBy,
      }));
    }).slice(0, limit);
    if (!history.length) return history;

    try {
      const uploads = await this.rows<{ modelKey: string; fileName: string }>(sql`
        SELECT DISTINCT ON (model_key)
          model_key AS "modelKey",
          file_name AS "fileName"
        FROM ms_upload_files
        WHERE status IN ('success', 'pending_agent', 'running')
        ORDER BY model_key, imported_at DESC NULLS LAST, id DESC
      `);
      const fileNames = new Map(uploads.map((item) => [item.modelKey, item.fileName]));
      return history.map((item) => ({ ...item, fileName: fileNames.get(item.modelNumber) || item.fileName }));
    } catch (error) {
      console.warn('[model-sync] upload filename enrichment skipped:', (error as Error)?.message || error);
      return history;
    }
  }

  async exportNumberHistory(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    const filters = await this.resolveNumberFilters(body || {});
    const requestedCreator = String(body?.createdBy || '').trim() || null;
    const creator = user.role === 'User' ? user.displayName : requestedCreator;
    const rows = await this.numberHistoryRows(user, 5000, filters, creator);
    if (!rows.length) throw new BadRequestException('当前筛选条件下没有可导出的模型号记录');
    const title = `模型号生成记录_${user.displayName}_${new Date().toISOString().slice(0, 10)}`;
    const headers = ['序号', '项目', '系统', '子系统', '类型', '模型号', '文件名', '创建时间', '创建人'];
    const values = rows.map((row: any, idx) => [
      idx + 1,
      row.project || '',
      row.system || '',
      row.subsystem || '',
      row.type || '',
      row.modelNumber || '',
      row.fileName || '未占用/未上传',
      row.createdAt ? new Date(row.createdAt).toLocaleString('zh-CN', { hour12: false }) : '',
      row.createdBy || '',
    ]);
    const result = await this.createFeishuSheet(title, headers, values);
    await this.audit('number_history_exported', 'info', user, '导出模型号生成记录为飞书表格', { title, count: rows.length, url: result.url });
    return { ...result, count: rows.length };
  }

  private async allocatedModelNumbersForUser(user: CurrentUser, query: any = {}) {
    const filters = await this.resolveNumberFilters(query || {});
    const rows = await this.numberHistoryRows(user, 5000, filters, user.displayName);
    const candidates = rows.map((row: any) => ({
      modelNumber: row.modelNumber,
      project: row.project,
      system: row.system,
      subsystem: row.subsystem,
      type: row.type,
    }));
    return Array.from(
      new Map(candidates.map((item) => [String(item.modelNumber), item])).values(),
    );
  }

  private async allocatedModelNumberForUser(user: CurrentUser, modelNumber: string) {
    const parsed = parseDrawingNo(modelNumber);
    if (!parsed) return null;
    const rows = await this.rows<any>(sql`
      SELECT project_name AS "project", system_name AS "system", subsystem_name AS "subsystem", model_type AS "modelType"
      FROM ms_number_batches
      WHERE created_by=${user.displayName}
        AND project_code=${parsed.projectCode}
        AND system_code=${parsed.systemCode}
        AND subsystem_code=${parsed.subsystemCode}
        AND model_type=${parsed.modelType}
        AND start_seq <= ${parsed.serial}
        AND end_seq >= ${parsed.serial}
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    return {
      modelNumber,
      project: row.project,
      system: row.system,
      subsystem: row.subsystem,
      modelType: row.modelType,
      type: modelTypeLabel(row.modelType),
      parsed,
    };
  }

  private async componentOwned(user: CurrentUser, componentId: string) {
    const rows = await this.rows<any>(sql`
      SELECT * FROM ms_model_manage_components
      WHERE id=${componentId} AND owner_user_id=${user.id}
      LIMIT 1
    `);
    return rows[0] || null;
  }

  private async masterOwned(user: CurrentUser, masterId: string) {
    const rows = await this.rows<any>(sql`
      SELECT * FROM ms_model_manage_masters
      WHERE id=${masterId} AND owner_user_id=${user.id}
      LIMIT 1
    `);
    return rows[0] || null;
  }

  private async nodeOwned(user: CurrentUser, nodeId: string) {
    const rows = await this.rows<any>(sql`
      SELECT n.*, m.project_code, m.system_code, m.subsystem_code
      FROM ms_model_manage_nodes n
      JOIN ms_model_manage_masters m ON m.id=n.master_id
      WHERE n.id=${nodeId} AND n.owner_user_id=${user.id}
      LIMIT 1
    `);
    return rows[0] || null;
  }

  private serializeModelManageNode(node: any) {
    return {
      ...node,
      type: modelTypeLabel(node.modelType),
      systemStatus: this.systemStatusLabel(node.latestUploadStatus, node.latestVersion),
    };
  }

  private async modelManageNodeById(user: CurrentUser, nodeId: string) {
    const rows = await this.rows<any>(sql`
      SELECT n.id, n.component_id AS "componentId", n.parent_node_id AS "parentNodeId", n.master_id AS "masterId",
             n.is_master_node AS "isMasterNode", n.sort_order AS "sortOrder",
             m.model_number AS "modelNumber",
             m.project_code AS "projectCode", m.project_name AS "projectName",
             m.system_code AS "systemCode", m.system_name AS "systemName",
             m.subsystem_code AS "subsystemCode", m.subsystem_name AS "subsystemName",
             m.model_type AS "modelType", m.description, m.status,
             NULL::int AS "latestVersion", NULL::text AS "latestUploadStatus",
             n.created_at AS "createdAt"
      FROM ms_model_manage_nodes n
      JOIN ms_model_manage_masters m ON m.id=n.master_id
      WHERE n.id=${nodeId} AND n.owner_user_id=${user.id}
      LIMIT 1
    `);
    return rows[0] ? this.serializeModelManageNode(rows[0]) : null;
  }

  private async nodeNextSort(user: CurrentUser, componentId: string, parentNodeId: string | null) {
    const rows = parentNodeId
      ? await this.rows<any>(sql`
        SELECT COALESCE(MAX(sort_order), 0) + 10 AS "nextSort"
        FROM ms_model_manage_nodes
        WHERE owner_user_id=${user.id} AND component_id=${componentId} AND parent_node_id=${parentNodeId}
      `)
      : await this.rows<any>(sql`
        SELECT COALESCE(MAX(sort_order), 0) + 10 AS "nextSort"
        FROM ms_model_manage_nodes
        WHERE owner_user_id=${user.id} AND component_id=${componentId} AND parent_node_id IS NULL
      `);
    return Number(rows[0]?.nextSort || 10);
  }

  private async childComponentNextSort(user: CurrentUser, parentComponentId: string | null, target: any) {
    const rows = await this.rows<any>(sql`
      SELECT COALESCE(MAX(sort_order), 0) + 10 AS "nextSort"
      FROM ms_model_manage_components
      WHERE owner_user_id=${user.id}
        AND (${parentComponentId}::uuid IS NULL OR parent_component_id=${parentComponentId})
        AND (${parentComponentId}::uuid IS NOT NULL OR parent_component_id IS NULL)
        AND project_code=${target.projectCode}
        AND system_code=${target.systemCode}
        AND subsystem_code=${target.subsystemCode}
    `);
    return Number(rows[0]?.nextSort || 10);
  }

  private systemStatusLabel(uploadStatus: string | null, version: number | null) {
    if (version) return '已有版本';
    if (uploadStatus === 'success') return '已上传';
    if (['pending_agent', 'running'].includes(String(uploadStatus))) return '上传中';
    if (['failed', 'partial_failed', 'canceled'].includes(String(uploadStatus))) return '上传失败';
    return '未上传';
  }

  async modelManage(req: Request, query: any) {
    try {
      const user = await this.ensureCurrentUser(req);
      await this.ensureModelManageSchema();
      const filters = await this.resolveNumberFilters(query || {});
    const status = String(query?.status || '').trim() || null;
    const componentId = String(query?.componentId || '').trim() || null;

    const components = await this.rows<any>(sql`
      SELECT id, parent_component_id AS "parentComponentId",
             project_code AS "projectCode", project_name AS "projectName",
             system_code AS "systemCode", system_name AS "systemName",
             subsystem_code AS "subsystemCode", subsystem_name AS "subsystemName",
             name, sort_order AS "sortOrder", created_at AS "createdAt"
      FROM ms_model_manage_components
      WHERE owner_user_id=${user.id}
        AND (${filters.projectCode}::text IS NULL OR project_code=${filters.projectCode})
        AND (${filters.systemCode}::text IS NULL OR system_code=${filters.systemCode})
        AND (${filters.subsystemCode}::text IS NULL OR subsystem_code=${filters.subsystemCode})
      ORDER BY project_code, system_code, subsystem_code, parent_component_id NULLS FIRST, sort_order, created_at
    `);

    let nodes: any[] = [];
    try {
      nodes = await this.rows<any>(sql`
        SELECT n.id, n.component_id AS "componentId", n.parent_node_id AS "parentNodeId", n.master_id AS "masterId",
               n.is_master_node AS "isMasterNode", n.sort_order AS "sortOrder",
               m.model_number AS "modelNumber",
               m.project_code AS "projectCode", m.project_name AS "projectName",
               m.system_code AS "systemCode", m.system_name AS "systemName",
               m.subsystem_code AS "subsystemCode", m.subsystem_name AS "subsystemName",
               m.model_type AS "modelType", m.description, m.status,
               NULL::int AS "latestVersion", NULL::text AS "latestUploadStatus",
               n.created_at AS "createdAt"
        FROM ms_model_manage_nodes n
        JOIN ms_model_manage_masters m ON m.id=n.master_id
        WHERE n.owner_user_id=${user.id}
          AND (${filters.projectCode}::text IS NULL OR m.project_code=${filters.projectCode})
          AND (${filters.systemCode}::text IS NULL OR m.system_code=${filters.systemCode})
          AND (${filters.subsystemCode}::text IS NULL OR m.subsystem_code=${filters.subsystemCode})
          AND (${componentId}::uuid IS NULL OR n.component_id=${componentId})
          AND (${status}::text IS NULL OR m.status=${status})
        ORDER BY n.component_id, n.parent_node_id NULLS FIRST, n.sort_order, n.created_at
      `);
    } catch (err) {
      console.warn('[modelManage] node query skipped:', (err as Error)?.message || err);
    }

    const masters = await this.rows<any>(sql`
      SELECT id, model_number AS "modelNumber", project_name AS "project", system_name AS "system",
             subsystem_name AS "subsystem", model_type AS "modelType", description, status,
             project_code AS "projectCode", system_code AS "systemCode", subsystem_code AS "subsystemCode"
      FROM ms_model_manage_masters
      WHERE owner_user_id=${user.id}
      ORDER BY created_at DESC
    `);
    const masterNumbers = new Set(masters.map((item) => item.modelNumber));
    const allocated = await this.allocatedModelNumbersForUser(user, query);
    const newCandidates = allocated.filter((item) => !masterNumbers.has(item.modelNumber));
    return {
      components,
      nodes: nodes.map((node) => this.serializeModelManageNode(node)),
      newCandidates,
      existingMasters: masters.map((item) => ({ ...item, type: modelTypeLabel(item.modelType) })),
      statuses: MODEL_MANAGE_STATUSES,
    };
    } catch (err) {
      console.warn('[modelManage] table not ready:', (err as Error)?.message || err);
      return { components: [], nodes: [], newCandidates: [], existingMasters: [], statuses: MODEL_MANAGE_STATUSES };
    }
  }

  async createModelManageComponent(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const name = String(body.name || '').trim();
    if (!name) throw new BadRequestException('组件名称不能为空');
    let target: any;
    const parentComponentId = String(body.parentComponentId || '').trim() || null;
    if (parentComponentId) {
      const parent = await this.componentOwned(user, parentComponentId);
      if (!parent) throw new NotFoundException('父组件不存在');
      target = {
        projectCode: parent.project_code,
        projectName: parent.project_name,
        systemCode: parent.system_code,
        systemName: parent.system_name,
        subsystemCode: parent.subsystem_code,
        subsystemName: parent.subsystem_name,
      };
    } else {
      target = await this.loadTarget(body.projectId, body.systemId, body.subsystemId);
      await this.requireProjectAccess(user, target.projectId, 'model_manage_component');
    }
    const duplicate = await this.rows(sql`
      SELECT 1 FROM ms_model_manage_components
      WHERE owner_user_id=${user.id}
        AND project_code=${target.projectCode}
        AND system_code=${target.systemCode}
        AND subsystem_code=${target.subsystemCode}
        AND name=${name}
      LIMIT 1
    `);
    if (duplicate[0]) throw new BadRequestException('同一子系统下任务块名称不能重复');
    const sortOrder = await this.childComponentNextSort(user, parentComponentId, target);
    const rows = await this.rows<any>(sql`
      INSERT INTO ms_model_manage_components(owner_user_id, project_code, project_name, system_code, system_name,
        subsystem_code, subsystem_name, parent_component_id, name, sort_order)
      VALUES(${user.id}, ${target.projectCode}, ${target.projectName}, ${target.systemCode}, ${target.systemName},
        ${target.subsystemCode}, ${target.subsystemName}, ${parentComponentId}, ${name}, ${sortOrder})
      RETURNING id
    `);
    await this.audit('model_manage_component_created', 'info', user, '新增模型号管理组件', { name });
    return rows[0];
  }

  async updateModelManageComponent(req: Request, id: string, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const component = await this.componentOwned(user, id);
    if (!component) throw new NotFoundException('组件不存在');
    const name = String(body.name || '').trim();
    if (!name) throw new BadRequestException('组件名称不能为空');
    const duplicate = await this.rows(sql`
      SELECT 1 FROM ms_model_manage_components
      WHERE id<>${id}
        AND owner_user_id=${user.id}
        AND project_code=${component.project_code}
        AND system_code=${component.system_code}
        AND subsystem_code=${component.subsystem_code}
        AND name=${name}
      LIMIT 1
    `);
    if (duplicate[0]) throw new BadRequestException('同一子系统下任务块名称不能重复');
    await this.db.execute(sql`UPDATE ms_model_manage_components SET name=${name}, updated_at=CURRENT_TIMESTAMP WHERE id=${id} AND owner_user_id=${user.id}`);
    return { ok: true };
  }

  async deleteModelManageComponent(req: Request, id: string): Promise<DeleteModelManageTaskResult> {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const component = await this.componentOwned(user, id);
    if (!component) throw new NotFoundException('任务块不存在或无权删除');
    // One statement guards external references and removes the complete owned task tree atomically.
    const results = await this.rows<{
      blockedModels: string[]; deletedComponentIds: string[]; deletedNodes: number;
    }>(sql`
      WITH RECURSIVE scope AS (
        SELECT id FROM ms_model_manage_components WHERE id=${id} AND owner_user_id=${user.id}
        UNION
        SELECT c.id FROM ms_model_manage_components c JOIN scope s ON c.parent_component_id=s.id
        WHERE c.owner_user_id=${user.id}
      ), blocked AS (
        SELECT DISTINCT m.model_number
        FROM ms_model_manage_nodes n JOIN ms_model_manage_masters m ON m.id=n.master_id
        WHERE n.owner_user_id=${user.id} AND n.is_master_node=true
          AND n.component_id IN (SELECT id FROM scope)
          AND EXISTS (
            SELECT 1 FROM ms_model_manage_nodes r
            WHERE r.master_id=n.master_id AND r.component_id NOT IN (SELECT id FROM scope)
          )
      ), deleted_nodes AS (
        DELETE FROM ms_model_manage_nodes
        WHERE owner_user_id=${user.id} AND component_id IN (SELECT id FROM scope)
          AND NOT EXISTS (SELECT 1 FROM blocked)
        RETURNING master_id
      ), deleted_masters AS (
        DELETE FROM ms_model_manage_masters m
        WHERE m.owner_user_id=${user.id} AND m.id IN (SELECT master_id FROM deleted_nodes)
          AND NOT EXISTS (
            SELECT 1 FROM ms_model_manage_nodes n
            WHERE n.master_id=m.id AND n.component_id NOT IN (SELECT id FROM scope)
          )
        RETURNING id
      ), deleted_components AS (
        DELETE FROM ms_model_manage_components
        WHERE owner_user_id=${user.id} AND id IN (SELECT id FROM scope)
          AND NOT EXISTS (SELECT 1 FROM blocked)
          AND (SELECT COUNT(*) FROM deleted_nodes) >= 0
        RETURNING id
      )
      SELECT ARRAY(SELECT model_number FROM blocked) AS "blockedModels",
             ARRAY(SELECT id FROM deleted_components) AS "deletedComponentIds",
             (SELECT COUNT(*)::int FROM deleted_nodes) AS "deletedNodes"
    `);
    const result = results[0];
    if (result.blockedModels.length) {
      throw new BadRequestException(`任务块中的主记录仍被其他任务块引用：${result.blockedModels.slice(0, 5).join('、')}。请先移除外部引用或移动主记录，再删除任务块`);
    }
    return { ok: true, deletedComponentIds: result.deletedComponentIds, deletedNodes: result.deletedNodes };
  }

  async createModelManageRecord(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const componentId = String(body.componentId || '').trim();
    const parentNodeId = String(body.parentNodeId || '').trim() || null;
    const component = await this.componentOwned(user, componentId);
    if (parentNodeId) {
      const parent = await this.nodeOwned(user, parentNodeId);
      if (!parent || parent.component_id !== componentId) throw new BadRequestException('父模型号不存在于当前任务块');
    }
    if (!component) throw new NotFoundException('组件不存在');
    const modelNumber = String(body.modelNumber || '').trim();
    const description = String(body.description || '').trim();
    const status = String(body.status || 'Create');
    const isCustomPart = body.customPart === true;
    if (!modelNumber) throw new BadRequestException('模型号不能为空');
    if (!MODEL_MANAGE_STATUSES.includes(status)) throw new BadRequestException('状态不合法');
    const existing = await this.rows(sql`SELECT 1 FROM ms_model_manage_masters WHERE owner_user_id=${user.id} AND model_number=${modelNumber} LIMIT 1`);
    if (existing[0]) throw new BadRequestException('该模型号已存在主记录，请使用“复制添加已有记录”');
    const recordTarget = {
      projectCode: component.project_code,
      projectName: component.project_name,
      systemCode: component.system_code,
      systemName: component.system_name,
      subsystemCode: component.subsystem_code,
      subsystemName: component.subsystem_name,
      modelType: 'custom_part',
    };
    if (!isCustomPart) {
      const allocated = await this.allocatedModelNumberForUser(user, modelNumber);
      if (!allocated) throw new BadRequestException('只能添加自己已申请的模型号');
      const parsed = allocated.parsed;
      if (!parsed) throw new BadRequestException('模型号格式不合法');
      if (component.project_code !== parsed.projectCode || component.system_code !== parsed.systemCode || component.subsystem_code !== parsed.subsystemCode) {
        throw new BadRequestException('模型号归属与当前组件所在项目/系统/子系统不一致');
      }
      recordTarget.projectCode = parsed.projectCode;
      recordTarget.projectName = allocated.project;
      recordTarget.systemCode = parsed.systemCode;
      recordTarget.systemName = allocated.system;
      recordTarget.subsystemCode = parsed.subsystemCode;
      recordTarget.subsystemName = allocated.subsystem;
      recordTarget.modelType = parsed.modelType;
    }
    const sortOrder = await this.nodeNextSort(user, componentId, parentNodeId);
    const result = await this.db.transaction(async (tx: any) => {
      const masters = await tx.execute(sql`
        INSERT INTO ms_model_manage_masters(owner_user_id, model_number, project_code, project_name, system_code, system_name,
          subsystem_code, subsystem_name, model_type, description, status)
        VALUES(${user.id}, ${modelNumber}, ${recordTarget.projectCode}, ${recordTarget.projectName}, ${recordTarget.systemCode}, ${recordTarget.systemName},
          ${recordTarget.subsystemCode}, ${recordTarget.subsystemName}, ${recordTarget.modelType}, ${description}, ${status})
        RETURNING id
      `) as any[];
      const masterId = masters[0].id;
      const nodes = await tx.execute(sql`
        INSERT INTO ms_model_manage_nodes(owner_user_id, component_id, parent_node_id, master_id, is_master_node, sort_order)
        VALUES(${user.id}, ${componentId}, ${parentNodeId}, ${masterId}, true, ${sortOrder})
        RETURNING id
      `) as any[];
      return { masterId, nodeId: nodes[0].id };
    });
    await this.audit('model_manage_record_created', 'info', user, '新增模型号管理主记录', { modelNumber });
    return { ...result, node: await this.modelManageNodeById(user, result.nodeId) };
  }

  async createModelManageReference(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const componentId = String(body.componentId || '').trim();
    const parentNodeId = String(body.parentNodeId || '').trim() || null;
    const masterId = String(body.masterId || '').trim();
    const component = await this.componentOwned(user, componentId);
    const master = await this.masterOwned(user, masterId);
    if (parentNodeId) {
      const parent = await this.nodeOwned(user, parentNodeId);
      if (!parent || parent.component_id !== componentId) throw new BadRequestException('父模型号不存在于当前任务块');
    }
    if (!component || !master) throw new NotFoundException('组件或主记录不存在');
    if (component.project_code !== master.project_code || component.system_code !== master.system_code || component.subsystem_code !== master.subsystem_code) {
      throw new BadRequestException('引用记录必须放在同项目/系统/子系统的组件下');
    }
    const duplicate = await this.rows(sql`
      SELECT 1 FROM ms_model_manage_nodes
      WHERE owner_user_id=${user.id} AND component_id=${componentId} AND master_id=${masterId}
        AND (${parentNodeId}::uuid IS NOT DISTINCT FROM parent_node_id)
      LIMIT 1
    `);
    if (duplicate[0]) throw new BadRequestException('该模型号已存在于当前父项下，无需重复添加');
    const sortOrder = await this.nodeNextSort(user, componentId, parentNodeId);
    const rows = await this.rows<any>(sql`
      INSERT INTO ms_model_manage_nodes(owner_user_id, component_id, parent_node_id, master_id, is_master_node, sort_order)
      VALUES(${user.id}, ${componentId}, ${parentNodeId}, ${masterId}, false, ${sortOrder})
      RETURNING id
    `);
    return { ...rows[0], node: await this.modelManageNodeById(user, rows[0].id) };
  }

  async updateModelManageMaster(req: Request, id: string, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const master = await this.masterOwned(user, id);
    if (!master) throw new NotFoundException('主记录不存在');
    const status = String(body.status || master.status);
    if (!MODEL_MANAGE_STATUSES.includes(status)) throw new BadRequestException('状态不合法');
    await this.db.execute(sql`
      UPDATE ms_model_manage_masters
      SET description=${String(body.description || '').trim()}, status=${status}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${id} AND owner_user_id=${user.id}
    `);
    return { ok: true, masterId: id, description: String(body.description || '').trim(), status };
  }

  async moveModelManageNodes(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const rawNodeIds = Array.isArray(body.nodeIds) ? body.nodeIds : [];
    const nodeIds: string[] = Array.from(new Set(rawNodeIds.map((item) => String(item || '').trim()).filter(Boolean)));
    if (!nodeIds.length) throw new BadRequestException('请选择要移动的记录');
    const idList = sql.join(nodeIds.map((item) => sql`${item}`), sql`, `);
    const nodeRows = await this.rows<any>(sql`
      SELECT n.*, m.project_code, m.system_code, m.subsystem_code
      FROM ms_model_manage_nodes n
      JOIN ms_model_manage_masters m ON m.id=n.master_id
      WHERE n.id IN (${idList}) AND n.owner_user_id=${user.id}
      ORDER BY n.sort_order, n.created_at
    `);
    if (nodeRows.length !== nodeIds.length) throw new NotFoundException('节点不存在或无权移动');
    const firstNode = nodeRows[0];
    const component = await this.componentOwned(user, String(body.componentId || firstNode?.component_id || ''));
    if (!component) throw new NotFoundException('目标任务块不存在');
    for (const node of nodeRows) {
      if (component.project_code !== node.project_code || component.system_code !== node.system_code || component.subsystem_code !== node.subsystem_code) {
        throw new BadRequestException('只能移动到同项目/系统/子系统的任务块中');
      }
    }
    const position = ['before', 'after', 'child', 'end'].includes(String(body.position || '')) ? String(body.position) : 'end';
    const targetNodeId = String(body.targetNodeId || '').trim() || null;
    let parentNodeId = String(body.parentNodeId || '').trim() || null;
    if ((position === 'before' || position === 'after') && targetNodeId) {
      const target = await this.nodeOwned(user, targetNodeId);
      if (!target || target.component_id !== component.id) throw new BadRequestException('目标模型号不存在于当前任务块');
      parentNodeId = target.parent_node_id || null;
    }
    if (position === 'child' && targetNodeId && !parentNodeId) parentNodeId = targetNodeId;
    if (parentNodeId) {
      const parent = await this.nodeOwned(user, parentNodeId);
      if (!parent || parent.component_id !== component.id) throw new BadRequestException('父模型号不存在于目标任务块');
      if (parent.project_code !== firstNode.project_code || parent.system_code !== firstNode.system_code || parent.subsystem_code !== firstNode.subsystem_code) {
        throw new BadRequestException('父模型号必须属于同项目/系统/子系统');
      }
    }
    const parentRows = await this.rows<any>(sql`
      SELECT id, parent_node_id
      FROM ms_model_manage_nodes
      WHERE owner_user_id=${user.id} AND component_id=${component.id}
    `);
    const parentById = new Map(parentRows.map((item) => [String(item.id), item.parent_node_id ? String(item.parent_node_id) : null]));
    const movingIdSet = new Set(nodeIds);
    let cursor = parentNodeId;
    while (cursor) {
      if (movingIdSet.has(cursor)) throw new BadRequestException('不能移动到自身或自身子项下');
      cursor = parentById.get(cursor) || null;
    }
    const movedMasterIds = nodeRows.map((item) => String(item.master_id));
    if (new Set(movedMasterIds).size !== movedMasterIds.length) throw new BadRequestException('同一批移动记录中存在重复模型号，不能放到同一父项下');
    const masterList = sql.join(movedMasterIds.map((item) => sql`${item}`), sql`, `);
    const duplicate = await this.rows(sql`
      SELECT 1 FROM ms_model_manage_nodes
      WHERE id NOT IN (${idList}) AND owner_user_id=${user.id} AND component_id=${component.id} AND master_id IN (${masterList})
        AND (${parentNodeId}::uuid IS NOT DISTINCT FROM parent_node_id)
      LIMIT 1
    `);
    if (duplicate[0]) throw new BadRequestException('目标父项下已存在相同模型号');
    const siblingRows = await this.rows<any>(sql`
      SELECT id
      FROM ms_model_manage_nodes
      WHERE owner_user_id=${user.id} AND component_id=${component.id}
        AND (${parentNodeId}::uuid IS NOT DISTINCT FROM parent_node_id)
        AND id NOT IN (${idList})
      ORDER BY sort_order, created_at
    `);
    const siblingIds = siblingRows.map((item) => String(item.id));
    let insertIndex = siblingIds.length;
    if ((position === 'before' || position === 'after') && targetNodeId) {
      const targetIndex = siblingIds.indexOf(targetNodeId);
      if (targetIndex >= 0) insertIndex = position === 'before' ? targetIndex : targetIndex + 1;
    }
    const orderedMoveIds = nodeIds.filter((item) => movingIdSet.has(item));
    const expectedIds = [...siblingIds, ...orderedMoveIds];
    const requestedSiblingOrder = Array.isArray(body.siblingOrder)
      ? body.siblingOrder.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];
    let finalIds = [...siblingIds.slice(0, insertIndex), ...orderedMoveIds, ...siblingIds.slice(insertIndex)];
    if (requestedSiblingOrder.length) {
      const requestedSet = new Set(requestedSiblingOrder);
      const expectedSet = new Set(expectedIds);
      const isExactSiblingOrder = requestedSiblingOrder.length === expectedIds.length
        && requestedSet.size === expectedSet.size
        && expectedIds.every((id) => requestedSet.has(id));
      if (!isExactSiblingOrder) throw new BadRequestException('目标同级顺序与当前记录不一致，请刷新后重试');
      finalIds = requestedSiblingOrder;
    }
    await this.db.transaction(async (tx: any) => {
      await tx.execute(sql`
        UPDATE ms_model_manage_nodes
        SET component_id=${component.id}, parent_node_id=${parentNodeId}, updated_at=CURRENT_TIMESTAMP
        WHERE id IN (${idList}) AND owner_user_id=${user.id}
      `);
      for (let index = 0; index < finalIds.length; index += 1) {
        await tx.execute(sql`
          UPDATE ms_model_manage_nodes
          SET sort_order=${(index + 1) * 10}, updated_at=CURRENT_TIMESTAMP
          WHERE id=${finalIds[index]} AND owner_user_id=${user.id}
        `);
      }
    });
    const movedNodes = await Promise.all(nodeIds.map((item) => this.modelManageNodeById(user, item)));
    return { ok: true, nodes: movedNodes.filter(Boolean) };
  }

  async moveModelManageNode(req: Request, id: string, body: any) {
    const result = await this.moveModelManageNodes(req, { ...body, nodeIds: [id] });
    return { ok: true, node: result.nodes?.[0] || null };
  }

  async moveModelManageNodeLegacy(req: Request, id: string, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const nodeRows = await this.rows<any>(sql`
      SELECT n.*, m.project_code, m.system_code, m.subsystem_code
      FROM ms_model_manage_nodes n
      JOIN ms_model_manage_masters m ON m.id=n.master_id
      WHERE n.id=${id} AND n.owner_user_id=${user.id}
      LIMIT 1
    `);
    const node = nodeRows[0];
    const parentNodeId = String(body.parentNodeId || '').trim() || null;
    const component = await this.componentOwned(user, String(body.componentId || node?.component_id || ''));
    if (parentNodeId === id) throw new BadRequestException('不能移动到自身下');
    if (parentNodeId) {
      const parent = await this.nodeOwned(user, parentNodeId);
      if (!parent || parent.component_id !== component?.id) throw new BadRequestException('父模型号不存在于目标任务块');
      if (parent.project_code !== node?.project_code || parent.system_code !== node?.system_code || parent.subsystem_code !== node?.subsystem_code) {
        throw new BadRequestException('父模型号必须属于同项目/系统/子系统');
      }
    }
    if (!node || !component) throw new NotFoundException('节点或目标组件不存在');
    if (component.project_code !== node.project_code || component.system_code !== node.system_code || component.subsystem_code !== node.subsystem_code) {
      throw new BadRequestException('只能移动到同项目/系统/子系统的组件下');
    }
    const duplicate = await this.rows(sql`
      SELECT 1 FROM ms_model_manage_nodes
      WHERE id<>${id} AND owner_user_id=${user.id} AND component_id=${component.id} AND master_id=${node.master_id}
        AND (${parentNodeId}::uuid IS NOT DISTINCT FROM parent_node_id)
      LIMIT 1
    `);
    if (duplicate[0]) throw new BadRequestException('目标父项下已存在该模型号');
    const sortOrder = Number(body.sortOrder || 0) || await this.nodeNextSort(user, component.id, parentNodeId);
    await this.db.execute(sql`
      UPDATE ms_model_manage_nodes
      SET component_id=${component.id}, parent_node_id=${parentNodeId}, sort_order=${sortOrder}, updated_at=CURRENT_TIMESTAMP
      WHERE id=${id} AND owner_user_id=${user.id}
    `);
    return { ok: true, node: await this.modelManageNodeById(user, id) };
  }

  async deleteModelManageNode(req: Request, id: string) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureModelManageSchema();
    const rows = await this.rows<any>(sql`SELECT * FROM ms_model_manage_nodes WHERE id=${id} AND owner_user_id=${user.id} LIMIT 1`);
    const node = rows[0];
    if (!node) throw new NotFoundException('节点不存在');
    if (node.is_master_node) {
      const master = await this.masterOwned(user, String(node.master_id || ''));
      const releasedCandidate = master?.model_number
        ? await this.allocatedModelNumberForUser(user, String(master.model_number))
        : null;
      const refs = await this.rows(sql`SELECT 1 FROM ms_model_manage_nodes WHERE owner_user_id=${user.id} AND master_id=${node.master_id} AND is_master_node=false LIMIT 1`);
      if (refs[0]) throw new BadRequestException('该主记录仍存在引用，请先移除所有引用后再删除');
      await this.db.transaction(async (tx: any) => {
        await tx.execute(sql`DELETE FROM ms_model_manage_nodes WHERE id=${id} AND owner_user_id=${user.id}`);
        await tx.execute(sql`DELETE FROM ms_model_manage_masters WHERE id=${node.master_id} AND owner_user_id=${user.id}`);
      });
      return {
        ok: true,
        deletedNodeId: id,
        deletedMasterId: node.master_id,
        releasedCandidate: releasedCandidate
          ? {
            modelNumber: releasedCandidate.modelNumber,
            project: releasedCandidate.project,
            system: releasedCandidate.system,
            subsystem: releasedCandidate.subsystem,
            type: releasedCandidate.type,
          }
          : null,
      };
    }
    await this.db.execute(sql`DELETE FROM ms_model_manage_nodes WHERE id=${id} AND owner_user_id=${user.id}`);
    return { ok: true, deletedNodeId: id };
  }

  private async createFeishuSheet(title: string, headers: string[], values: unknown[][]) {
    if (process.env.MIAODA_LOCAL_DEV === '1' || process.env.NODE_ENV === 'development') {
      const dir = await mkdtemp(join(tmpdir(), 'model-sync-export-'));
      try {
        const headersPath = join(dir, 'headers.json');
        const valuesPath = join(dir, 'values.json');
        await writeFile(headersPath, JSON.stringify(headers), 'utf8');
        await writeFile(valuesPath, JSON.stringify(values), 'utf8');
        const created = await execFileJson('lark-cli.cmd', [
          'sheets',
          '+workbook-create',
          '--as',
          'user',
          '--title',
          title,
          '--headers',
          `@${headersPath}`,
          '--values',
          `@${valuesPath}`,
          '--json',
        ], process.cwd());
        const data = created?.data || created;
        return {
          url: data?.url || data?.spreadsheet?.url || data?.spreadsheet_url || '',
          spreadsheetToken: data?.spreadsheet_token || data?.spreadsheet?.spreadsheet_token || data?.token || '',
          title,
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }

    const token = await this.resolveFeishuSheetAccessToken();
    if (!token) {
      throw new BadRequestException('当前妙搭运行环境缺少飞书表格创建凭证。请在应用环境变量配置 FEISHU_USER_ACCESS_TOKEN / LARK_USER_ACCESS_TOKEN，或配置 FEISHU_APP_ID 与 FEISHU_APP_SECRET 后再导出。');
    }

    const createRes = await fetch('https://open.feishu.cn/open-apis/sheets/v3/spreadsheets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    const createJson: any = await createRes.json();
    if (!createRes.ok || createJson.code !== 0) throw new BadRequestException(createJson.msg || '飞书表格创建失败');
    const spreadsheet = createJson.data?.spreadsheet || {};
    const spreadsheetToken = spreadsheet.spreadsheet_token;
    const sheetId = spreadsheet.sheets?.[0]?.sheet_id || 'Sheet1';
    const range = `${sheetId}!A1:I${values.length + 1}`;
    const writeRes = await fetch(`https://open.feishu.cn/open-apis/sheets/v2/spreadsheets/${spreadsheetToken}/values`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueRange: { range, values: [headers, ...values] } }),
    });
    const writeJson: any = await writeRes.json();
    if (!writeRes.ok || writeJson.code !== 0) throw new BadRequestException(writeJson.msg || '飞书表格写入失败');
    return { url: spreadsheet.url || '', spreadsheetToken, title };
  }

  private envValue(...names: string[]) {
    for (const name of names) {
      const value = String(process.env[name] || '').trim();
      if (value) return value;
    }
    return '';
  }

  private async configValue(...keys: string[]) {
    if (!keys.length) return '';
    const inList = sql.join(keys.map((key) => sql`${key}`), sql`, `);
    const rows = await this.rows<{ value: string }>(sql`
      SELECT value FROM ms_config
      WHERE key IN (${inList}) AND COALESCE(value, '') <> ''
      ORDER BY CASE key
        ${sql.join(keys.map((key, idx) => sql`WHEN ${key} THEN ${idx}`), sql` `)}
        ELSE 999
      END
      LIMIT 1
    `);
    return String(rows[0]?.value || '').trim();
  }

  private async resolveFeishuSheetAccessToken() {
    const directToken = this.envValue(
      'FEISHU_USER_ACCESS_TOKEN',
      'LARK_USER_ACCESS_TOKEN',
      'FEISHU_TENANT_ACCESS_TOKEN',
      'LARK_TENANT_ACCESS_TOKEN',
      'FEISHU_ACCESS_TOKEN',
      'LARK_ACCESS_TOKEN',
    ) || await this.configValue(
      'feishu_user_access_token',
      'lark_user_access_token',
      'feishu_tenant_access_token',
      'lark_tenant_access_token',
      'feishu_access_token',
      'lark_access_token',
    );
    if (directToken) return directToken;

    if (this.feishuTenantTokenCache && this.feishuTenantTokenCache.expiresAt > Date.now() + 60_000) {
      return this.feishuTenantTokenCache.token;
    }

    const appId = this.envValue('FEISHU_APP_ID', 'LARK_APP_ID', 'MIAODA_FEISHU_APP_ID', 'MIAODA_LARK_APP_ID') ||
      await this.configValue('feishu_app_id', 'lark_app_id', 'miaoda_feishu_app_id', 'miaoda_lark_app_id');
    const appSecret = this.envValue('FEISHU_APP_SECRET', 'LARK_APP_SECRET', 'MIAODA_FEISHU_APP_SECRET', 'MIAODA_LARK_APP_SECRET') ||
      await this.configValue('feishu_app_secret', 'lark_app_secret', 'miaoda_feishu_app_secret', 'miaoda_lark_app_secret');
    if (!appId || !appSecret) return '';

    const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
      throw new BadRequestException(`飞书应用凭证换取 tenant_access_token 失败：${json.msg || res.statusText || '未知错误'}`);
    }
    const expiresIn = Number(json.expire) || 7200;
    this.feishuTenantTokenCache = {
      token: json.tenant_access_token,
      expiresAt: Date.now() + Math.max(60, expiresIn - 300) * 1000,
    };
    return this.feishuTenantTokenCache.token;
  }

  private async hasAllocated(parsed: ReturnType<typeof parseDrawingNo>): Promise<boolean> {
    if (!parsed) return false;
    const rows = await this.rows(sql`
      SELECT 1 FROM ms_number_batches
      WHERE project_code=${parsed.projectCode} AND system_code=${parsed.systemCode} AND subsystem_code=${parsed.subsystemCode}
        AND model_type=${parsed.modelType} AND start_seq <= ${parsed.serial} AND end_seq >= ${parsed.serial}
      LIMIT 1
    `);
    return Boolean(rows[0]);
  }

  private async allocatedDrawingNoSet(parsedItems: NonNullable<ReturnType<typeof parseDrawingNo>>[]) {
    const uniqueItems = Array.from(new Map(parsedItems.map((item) => [item.drawingNo, item])).values());
    if (!uniqueItems.length) return new Set<string>();
    const projects = Array.from(new Set(uniqueItems.map((item) => item.projectCode)));
    const systems = Array.from(new Set(uniqueItems.map((item) => item.systemCode)));
    const subsystems = Array.from(new Set(uniqueItems.map((item) => item.subsystemCode)));
    const modelTypes = Array.from(new Set(uniqueItems.map((item) => item.modelType)));
    const inList = (values: string[]) => sql.join(values.map((value) => sql`${value}`), sql`, `);
    const rows = await this.rows<any>(sql`
      SELECT project_code AS "projectCode",
             system_code AS "systemCode",
             subsystem_code AS "subsystemCode",
             model_type AS "modelType",
             start_seq AS "startSeq",
             end_seq AS "endSeq"
      FROM ms_number_batches
      WHERE project_code IN (${inList(projects)})
        AND system_code IN (${inList(systems)})
        AND subsystem_code IN (${inList(subsystems)})
        AND model_type IN (${inList(modelTypes)})
    `);
    const allocated = new Set<string>();
    for (const item of uniqueItems) {
      const hit = rows.some((row) => row.projectCode === item.projectCode
        && row.systemCode === item.systemCode
        && row.subsystemCode === item.subsystemCode
        && row.modelType === item.modelType
        && Number(row.startSeq) <= item.serial
        && Number(row.endSeq) >= item.serial);
      if (hit) allocated.add(item.drawingNo);
    }
    return allocated;
  }

  private async hasAllocationsInScope(projectCode: string, systemCode: string, subsystemCode: string) {
    const rows = await this.rows(sql`
      SELECT 1 FROM ms_number_batches
      WHERE project_code=${projectCode} AND system_code=${systemCode} AND subsystem_code=${subsystemCode}
      LIMIT 1
    `);
    if (rows[0]) return true;
    const projectRows = await this.rows(sql`SELECT 1 FROM ms_number_batches WHERE project_code=${projectCode} LIMIT 1`);
    return Boolean(projectRows[0]);
  }

  private async latestUploadedFile(modelKey: string) {
    try {
      const rows = await this.rows<any>(sql`
        SELECT file_name AS "fileName", dest_path AS "destPath", version
        FROM ms_model_versions
        WHERE model_key=${modelKey}
        ORDER BY version DESC
        LIMIT 1
      `);
      if (rows[0]) return rows[0];
    } catch (error) {
      console.warn('[model-sync] model version lookup skipped:', (error as Error)?.message || error);
    }
    try {
      const rows = await this.rows<any>(sql`
        SELECT file_name AS "fileName", expected_dest_path AS "destPath", version
        FROM ms_upload_files
        WHERE model_key=${modelKey} AND status='success'
        ORDER BY imported_at DESC NULLS LAST
        LIMIT 1
      `);
      return rows[0] || null;
    } catch (error) {
      console.warn('[model-sync] upload file lookup skipped:', (error as Error)?.message || error);
      return null;
    }
  }

  private async latestUploadedFileMap(modelKeys: string[]) {
    const keys = Array.from(new Set(modelKeys.map((key) => String(key || '').trim()).filter(Boolean)));
    const latest = new Map<string, any>();
    if (!keys.length) return latest;
    const inList = sql.join(keys.map((key) => sql`${key}`), sql`, `);
    try {
      const rows = await this.rows<any>(sql`
        SELECT DISTINCT ON (model_key)
               model_key AS "modelKey",
               file_name AS "fileName",
               dest_path AS "destPath",
               version
        FROM ms_model_versions
        WHERE model_key IN (${inList})
        ORDER BY model_key, version DESC
      `);
      for (const row of rows) latest.set(row.modelKey, row);
    } catch (error) {
      console.warn('[model-sync] model version batch lookup skipped:', (error as Error)?.message || error);
    }
    const missingKeys = keys.filter((key) => !latest.has(key));
    if (!missingKeys.length) return latest;
    const missingInList = sql.join(missingKeys.map((key) => sql`${key}`), sql`, `);
    try {
      const rows = await this.rows<any>(sql`
        SELECT DISTINCT ON (model_key)
               model_key AS "modelKey",
               file_name AS "fileName",
               expected_dest_path AS "destPath",
               version
        FROM ms_upload_files
        WHERE model_key IN (${missingInList}) AND status='success'
        ORDER BY model_key, imported_at DESC NULLS LAST
      `);
      for (const row of rows) latest.set(row.modelKey, row);
    } catch (error) {
      console.warn('[model-sync] upload file batch lookup skipped:', (error as Error)?.message || error);
    }
    return latest;
  }

  private async modelBaselineMap(modelKeys: string[]) {
    await this.ensureUploadRulesSchema();
    const keys = Array.from(new Set(modelKeys.map((key) => String(key || '').trim()).filter(Boolean)));
    const result = new Map<string, any>();
    if (!keys.length) return result;
    const inList = sql.join(keys.map((key) => sql`${key}`), sql`, `);
    const rows = await this.rows<any>(sql`
      SELECT model_key AS "modelKey", project_code AS "projectCode", system_code AS "systemCode",
             subsystem_code AS "subsystemCode", file_name AS "fileName", file_hash AS "fileHash",
             file_size AS "fileSize", dest_path AS "destPath", version, batch_uid AS "batchUid"
      FROM ms_model_baselines
      WHERE model_key IN (${inList})
    `);
    for (const row of rows) result.set(row.modelKey, row);
    return result;
  }

  private async targetDeploymentMap(modelKeys: string[], target: any) {
    await this.ensureUploadRulesSchema();
    const keys = Array.from(new Set(modelKeys.map((key) => String(key || '').trim()).filter(Boolean)));
    const result = new Map<string, any>();
    if (!keys.length) return result;
    const inList = sql.join(keys.map((key) => sql`${key}`), sql`, `);
    const rows = await this.rows<any>(sql`
      SELECT id, model_key AS "modelKey", file_name AS "fileName", file_hash AS "fileHash", file_size AS "fileSize",
             dest_path AS "destPath", baseline_model_key AS "baselineModelKey", is_provisional AS "isProvisional",
             version, batch_uid AS "batchUid"
      FROM ms_model_deployments
      WHERE target_project_code=${target.projectCode}
        AND target_system_code=${target.systemCode}
        AND target_subsystem_code=${target.subsystemCode}
        AND model_key IN (${inList})
    `);
    for (const row of rows) result.set(row.modelKey, row);
    return result;
  }

  private async provisionalDeploymentMap(modelKeys: string[], target: any) {
    await this.ensureUploadRulesSchema();
    const keys = Array.from(new Set(modelKeys.map((key) => String(key || '').trim()).filter(Boolean)));
    const result = new Map<string, any[]>();
    if (!keys.length) return result;
    const inList = sql.join(keys.map((key) => sql`${key}`), sql`, `);
    const rows = await this.rows<any>(sql`
      SELECT id, model_key AS "modelKey", target_project_code AS "targetProjectCode",
             target_system_code AS "targetSystemCode", target_subsystem_code AS "targetSubsystemCode",
             file_name AS "fileName", file_hash AS "fileHash", dest_path AS "destPath", updated_at AS "updatedAt"
      FROM ms_model_deployments
      WHERE model_key IN (${inList}) AND is_provisional=true
        AND NOT (target_project_code=${target.projectCode} AND target_system_code=${target.systemCode}
          AND target_subsystem_code=${target.subsystemCode})
      ORDER BY updated_at DESC
    `);
    for (const row of rows) result.set(row.modelKey, [...(result.get(row.modelKey) || []), row]);
    return result;
  }

  private isSameModelScope(parsed: NonNullable<ReturnType<typeof parseDrawingNo>>, target: any) {
    return parsed.projectCode === target.projectCode
      && parsed.systemCode === target.systemCode
      && parsed.subsystemCode === target.subsystemCode;
  }

  private async backupState(relPath: string) {
    const rows = await this.rows<any>(sql`
      SELECT status, COUNT(*)::int AS count
      FROM ms_backup_jobs
      WHERE rel_path=${relPath} AND status IN ('running', 'pending')
      GROUP BY status
    `);
    return {
      running: Number(rows.find((item) => item.status === 'running')?.count || 0),
      pending: Number(rows.find((item) => item.status === 'pending')?.count || 0),
    };
  }

  async precheckUpload(req: Request, body: UploadSubmitDto) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureUploadRulesSchema();
    const target = await this.loadTarget(body.projectId, body.systemId, body.subsystemId);
    await this.requireProjectAccess(user, target.projectId, 'upload');
    const uploaders = await this.requireSubsystemUploadAccess(user, target);
    const files = body.files || [];
    if (!files.length) throw new BadRequestException('请选择文件');
    const folderRoots = Array.from(new Set(files.map((file) => String(file.relativePath || '').split(/[\\/]/)[0]).filter(Boolean)));
    if (!files.every((file) => String(file.relativePath || '').includes('/') || String(file.relativePath || '').includes('\\'))) {
      throw new BadRequestException('只允许上传完整文件夹模型，请使用文件夹选择上传');
    }
    if (folderRoots.length !== 1) throw new BadRequestException('一次只能上传一个完整模型文件夹');
    const changeNote = String(body.changeNote || '').trim();
    if (!changeNote) throw new BadRequestException('版本描述必填');
    if (changeNote.length > 500) throw new BadRequestException('版本描述不能超过 500 字');

    const allowed = safeJsonParse<string[]>(target.allowedExtensionsJson, ['.prt'])
      .map((value) => String(value).trim().toLowerCase())
      .filter(Boolean);
    if (!allowed.length) allowed.push('.prt');
    const invalidExtensions: IncomingFile[] = [];
    const unallocated: any[] = [];
    const mismatches: any[] = [];
    const standards: any[] = [];
    const suspectedTypos: any[] = [];
    const renameWarnings: any[] = [];
    const missingHashes: any[] = [];
    const crossSubsystemMissing: any[] = [];
    const crossBaselineSame: any[] = [];
    const crossBaselineConflicts: any[] = [];
    const provisionalMatches: any[] = [];
    const provisionalConflicts: any[] = [];
    const details: any[] = [];
    const relPath = `${target.projectCode}\\${target.systemCode}${target.subsystemCode}`;
    const backups = await this.backupState(relPath);
    const allocationsInScope = await this.hasAllocationsInScope(target.projectCode, target.systemCode, target.subsystemCode);
    const parsedByFileName = new Map<string, NonNullable<ReturnType<typeof parseDrawingNo>>>();
    for (const file of files) {
      const fileName = String(file.fileName || '').trim();
      const ext = extOf(fileName);
      if (!allowed.includes(ext)) continue;
      const parsed = parseDrawingNo(fileName);
      if (parsed) parsedByFileName.set(fileName, parsed);
    }
    const allocatedSet = await this.allocatedDrawingNoSet(Array.from(parsedByFileName.values()));
    const managedKeys = Array.from(parsedByFileName.values()).map((item) => item.drawingNo);
    const latestMap = await this.latestUploadedFileMap(managedKeys);
    const baselineMap = await this.modelBaselineMap(managedKeys);
    const provisionalMap = await this.provisionalDeploymentMap(managedKeys, target);
    const deploymentMap = await this.targetDeploymentMap(
      files.map((file) => parseDrawingNo(String(file.fileName || ''))?.drawingNo || baseName(String(file.fileName || ''))),
      target,
    );
    const confirmedMissing = new Set(body.confirmedCrossSubsystemMissingKeys || []);
    const useBaseline = new Set(body.useBaselineKeys || []);
    const confirmedOwnerBaselines = new Set(body.confirmedOwnerBaselineKeys || []);

    for (const file of files) {
      const fileName = String(file.fileName || '').trim();
      const ext = extOf(fileName);
      const localHash = String(file.localHash || '').trim().toLowerCase();
      if (!allowed.includes(ext)) {
        invalidExtensions.push({ ...file, fileName });
        continue;
      }
      if (!/^[a-f0-9]{64}$/.test(localHash)) missingHashes.push({ fileName, reason: '未完成本地 SHA-256 校验' });
      const parsed = parsedByFileName.get(fileName) || parseDrawingNo(fileName);
      if (parsed) {
        if (!allocatedSet.has(parsed.drawingNo)) unallocated.push({ fileName, drawingNo: parsed.drawingNo });
        let mismatchReason = '';
        if (parsed.subsystemCode === '000') {
          if (parsed.projectCode !== target.projectCode || parsed.systemCode !== target.systemCode) {
            mismatchReason = '模型号的项目/系统代码与当前选择不一致';
          } else if (target.subsystemCode !== '000') {
            mismatchReason = '系统级模型号但目标为子系统';
          }
        } else if (parsed.projectCode !== target.projectCode || parsed.systemCode !== target.systemCode || parsed.subsystemCode !== target.subsystemCode) {
          mismatchReason = '模型号的项目/系统/子系统代码与当前选择不一致';
        }
        if (mismatchReason) {
          mismatches.push({
            fileName,
            drawingNo: parsed.drawingNo,
            parsed,
            target: {
              projectCode: target.projectCode,
              systemCode: target.systemCode,
              subsystemCode: target.subsystemCode,
            },
            reason: mismatchReason,
          });
        }
        const baseline = baselineMap.get(parsed.drawingNo);
        const deployment = deploymentMap.get(parsed.drawingNo);
        const latest = deployment || baseline || latestMap.get(parsed.drawingNo);
        const crossSubsystem = !this.isSameModelScope(parsed, target);
        const classification = classifyManagedUpload({
          crossSubsystem,
          localHash,
          baselineHash: baseline?.fileHash,
          useBaseline: useBaseline.has(parsed.drawingNo),
        });
        let transferAction = classification.transferAction;
        let effectiveFileName = fileName;
        let expectedSourceHash = localHash;
        let baselineSourcePath = '';
        if (classification.classification === 'cross_missing_baseline') {
          crossSubsystemMissing.push({
            fileName,
            modelKey: parsed.drawingNo,
            owner: `${parsed.projectCode}-${parsed.systemCode}${parsed.subsystemCode}`,
            target: `${target.projectCode}-${target.systemCode}${target.subsystemCode}`,
            confirmed: confirmedMissing.has(parsed.drawingNo),
          });
        } else if (classification.classification === 'cross_same_baseline' || classification.classification === 'cross_conflicting_baseline') {
          effectiveFileName = baseline.fileName;
          expectedSourceHash = String(baseline.fileHash || '').toLowerCase();
          baselineSourcePath = baseline.destPath;
          if (classification.classification === 'cross_same_baseline') {
            crossBaselineSame.push({
              fileName,
              modelKey: parsed.drawingNo,
              baselineFileName: baseline.fileName,
              baselinePath: baseline.destPath,
              message: '本地文件与所属子系统基线一致，将由 Agent 直接复用基线文件',
            });
          } else {
            const selected = useBaseline.has(parsed.drawingNo);
            crossBaselineConflicts.push({
              fileName,
              modelKey: parsed.drawingNo,
              owner: `${parsed.projectCode}-${parsed.systemCode}${parsed.subsystemCode}`,
              target: `${target.projectCode}-${target.systemCode}${target.subsystemCode}`,
              localHash,
              baselineHash: expectedSourceHash,
              baselineFileName: baseline.fileName,
              baselinePath: baseline.destPath,
              useBaseline: selected,
            });
          }
        } else if (!crossSubsystem && !baseline) {
          const provisionalDeployments = provisionalMap.get(parsed.drawingNo) || [];
          if (provisionalDeployments.length) {
            const allMatch = provisionalDeployments.every((item) => String(item.fileHash || '').toLowerCase() === localHash);
            const item = {
              fileName,
              modelKey: parsed.drawingNo,
              deployments: provisionalDeployments,
              confirmed: confirmedOwnerBaselines.has(parsed.drawingNo),
            };
            if (allMatch) provisionalMatches.push(item);
            else provisionalConflicts.push(item);
          }
        }
        if (!crossSubsystem && latest?.fileName && String(latest.fileName).trim().toLowerCase() !== fileName.toLowerCase()) {
          renameWarnings.push({
            modelKey: parsed.drawingNo,
            previousFileName: latest.fileName,
            currentFileName: fileName,
            oldDestPath: latest.destPath || '',
            previousVersion: latest.version || null,
          });
        }
        details.push({
          fileName,
          effectiveFileName,
          modelKey: parsed.drawingNo,
          fileKind: 'managed',
          fileExt: ext,
          localHash,
          crossSubsystem,
          transferAction,
          expectedSourceHash,
          expectedDestHash: deployment && String(deployment.fileName || '').toLowerCase() === effectiveFileName.toLowerCase()
            ? deployment.fileHash || '' : '',
          baselineSourcePath,
          baseline: baseline || null,
          targetDeployment: deployment || null,
          provisional: crossSubsystem && !baseline,
        });
      } else {
        const prefix = normalizeForFuzzy(baseName(fileName)).slice(0, 20);
        const suspected = allocationsInScope
          && approxContainsHamming1(prefix, normalizeForFuzzy(target.projectCode))
          && approxContainsHamming1(prefix, normalizeForFuzzy(`${target.systemCode}${target.subsystemCode}`));
        if (suspected) suspectedTypos.push({ fileName });
        const modelKey = baseName(fileName);
        const deployment = deploymentMap.get(modelKey);
        standards.push({ fileName, modelKey, fileExt: ext });
        details.push({ fileName, effectiveFileName: fileName, modelKey, fileKind: 'standard', fileExt: ext, localHash,
          crossSubsystem: false, transferAction: 'local_upload', expectedSourceHash: localHash,
          expectedDestHash: deployment && String(deployment.fileName || '').toLowerCase() === fileName.toLowerCase()
            ? deployment.fileHash || '' : '',
          baselineSourcePath: '', targetDeployment: deployment || null, provisional: false });
      }
    }

    const topModelName = String(body.topModelName || '').trim();
    const validNames = new Set(details.map((item) => String(item.fileName).toLowerCase()));
    const topModelInvalid = Boolean(topModelName) && !validNames.has(topModelName.toLowerCase());
    const unresolvedCrossMissing = crossSubsystemMissing.filter((item) => !item.confirmed);
    const unresolvedCrossConflicts = crossBaselineConflicts.filter((item) => !item.useBaseline);
    const unresolvedProvisionalConflicts = provisionalConflicts.filter((item) => !item.confirmed);
    const hardBlocked = invalidExtensions.length > 0 || unallocated.length > 0 || missingHashes.length > 0
      || backups.running > 0 || topModelInvalid;
    const confirmations = {
      pendingBackup: backups.pending > 0,
      targetMismatch: false,
      suspectedTypo: suspectedTypos.length > 0,
      rename: renameWarnings.length > 0,
      standard: standards.length > 0,
      crossSubsystemMissing: unresolvedCrossMissing.length > 0,
      crossBaselineConflict: unresolvedCrossConflicts.length > 0,
      ownerBaselineConflict: unresolvedProvisionalConflicts.length > 0,
    };
    const result = {
      ok: !hardBlocked,
      canSubmit: !hardBlocked,
      requiresConfirmation: Object.values(confirmations).some(Boolean),
      folderName: folderRoots[0],
      allowedExtensions: allowed,
      target,
      uploaders,
      relPath,
      backups,
      topModelInvalid,
      invalidExtensions,
      unallocated,
      missingHashes,
      mismatches,
      crossSubsystemMissing,
      crossBaselineSame,
      crossBaselineConflicts,
      provisionalMatches,
      provisionalConflicts,
      standards,
      suspectedTypos,
      renameWarnings,
      confirmations,
      details,
      summary: {
        totalFiles: files.length,
        validFiles: details.length,
        managedFiles: details.filter((item) => item.fileKind === 'managed').length,
        standardFiles: standards.length,
        crossSubsystemFiles: details.filter((item) => item.crossSubsystem).length,
        baselineCopies: details.filter((item) => item.transferAction === 'baseline_copy').length,
      },
    };
    await this.audit(
      hardBlocked ? 'upload_precheck_blocked' : 'upload_precheck_completed',
      hardBlocked ? 'warn' : 'info',
      user,
      hardBlocked ? '模型上传预检存在硬阻断项' : '模型上传预检完成',
      {
        folderName: folderRoots[0],
        target: `${target.projectCode}-${target.systemCode}${target.subsystemCode}`,
        invalidExtensions: invalidExtensions.length,
        unallocated: unallocated.length,
        runningBackups: backups.running,
        pendingBackups: backups.pending,
        mismatches: mismatches.length,
        suspectedTypos: suspectedTypos.length,
        renameWarnings: renameWarnings.length,
        standards: standards.length,
        topModelInvalid,
      },
    );
    return result;
  }

  async submitUpload(req: Request, body: UploadSubmitDto) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureUploadRoutingSchema();
    const precheck = await this.precheckUpload(req, body);
    if (!precheck.canSubmit) throw new BadRequestException({ message: '上传预检存在硬阻断项', precheck });
    const confirmedCrossMissing = new Set(body.confirmedCrossSubsystemMissingKeys || []);
    const missingCrossConfirmations = precheck.crossSubsystemMissing.filter((item: any) => !confirmedCrossMissing.has(item.modelKey));
    if (missingCrossConfirmations.length) {
      throw new BadRequestException({ message: '跨子系统首次上传尚未确认', precheck, missingCrossConfirmations });
    }
    const useBaselineKeys = new Set(body.useBaselineKeys || []);
    const unresolvedBaselineConflicts = precheck.crossBaselineConflicts.filter((item: any) => !useBaselineKeys.has(item.modelKey));
    if (unresolvedBaselineConflicts.length) {
      throw new BadRequestException({ message: '跨子系统模型与所属子系统基线不一致，必须选择使用现有基线或取消上传', precheck, unresolvedBaselineConflicts });
    }
    const confirmedOwnerBaselines = new Set(body.confirmedOwnerBaselineKeys || []);
    const unresolvedOwnerBaselines = precheck.provisionalConflicts.filter((item: any) => !confirmedOwnerBaselines.has(item.modelKey));
    if (unresolvedOwnerBaselines.length) {
      throw new BadRequestException({ message: '所属子系统首次建立正式基线时发现外部临时实例不一致，必须由负责人确认当前文件作为正式基线', precheck, unresolvedOwnerBaselines });
    }
    if (precheck.suspectedTypos.length && body.suspectedTypoAction !== 'accept_as_standard') {
      throw new BadRequestException({ message: '疑似模型号输入错误，必须结束上传或确认按标准件继续', precheck });
    }
    const confirmedStandards = new Set(body.confirmedStandardKeys || []);
    const missingStandards = precheck.standards.filter((item: any) => !confirmedStandards.has(item.modelKey));
    if (missingStandards.length) throw new BadRequestException({ message: '标准件清单尚未全部确认', precheck, missingStandards });
    const confirmedRenames = new Set(body.confirmedRenameKeys || []);
    const missingRenames = precheck.renameWarnings.filter((item: any) => !confirmedRenames.has(item.modelKey));
    if (missingRenames.length) throw new BadRequestException({ message: '命名变化清单尚未全部确认', precheck, missingRenames });
    if (precheck.backups.pending > 0 && body.cancelPendingBackups !== true) {
      throw new BadRequestException({ message: '存在待处理备份任务，必须确认取消后才能继续', precheck });
    }
    const target = precheck.target;
    const selectedTopModelName = String(body.topModelName || '').trim().slice(0, 512);
    const publicRoot = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='public_root' LIMIT 1`))[0]?.value || '\\\\10.10.24.200\\Model_Sync\\Models';
    const backupRoot = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='backup_root' LIMIT 1`))[0]?.value || '\\\\10.10.24.200\\Model_Sync\\Models_backups';
    const batchUid = `up_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const relPath = precheck.relPath;
    const targetDir = `${publicRoot}\\${relPath}`;
    const sourceScope = 'local';
    const requiredAgentId = this.currentUserAgentKey(user);
    const hasRoutingColumns = await this.hasUploadRoutingColumns();
    const decisionSnapshot = {
      ...precheck,
      batchUid,
      sourceScope,
      requiredAgentId,
      decisions: {
        forceUiTarget: body.forceUiTarget === true,
        suspectedTypoAction: body.suspectedTypoAction || null,
        confirmedStandardKeys: Array.from(confirmedStandards),
        confirmedRenameKeys: Array.from(confirmedRenames),
        cancelPendingBackups: body.cancelPendingBackups === true,
        redundantAction: body.redundantAction || 'keep',
        confirmedCrossSubsystemMissingKeys: Array.from(confirmedCrossMissing),
        useBaselineKeys: Array.from(useBaselineKeys),
        confirmedOwnerBaselineKeys: Array.from(confirmedOwnerBaselines),
      },
    };

    await this.db.transaction(async (tx: any) => {
      if (body.cancelPendingBackups === true) {
        await tx.execute(sql`
          UPDATE ms_backup_jobs
          SET status='canceled', finished_at=CURRENT_TIMESTAMP, error_message='superseded_by_new_upload'
          WHERE rel_path=${relPath} AND status='pending'
        `);
      }
      if (hasRoutingColumns) {
        await tx.execute(sql`
          INSERT INTO ms_upload_batches(batch_uid, target_project_code, target_project_name, target_system_code, target_system_name,
            target_subsystem_code, target_subsystem_name, submitted_by_user_id, submitted_by_name, status, top_model_name, change_note,
            source_scope, required_agent_id, total_files, precheck_snapshot_json)
          VALUES(${batchUid}, ${target.projectCode}, ${target.projectName}, ${target.systemCode}, ${target.systemName},
            ${target.subsystemCode}, ${target.subsystemName}, ${user.id}, ${user.displayName}, 'pending_agent', ${selectedTopModelName},
            ${body.changeNote.slice(0, 500)}, ${sourceScope}, ${requiredAgentId}, ${body.files.length}, ${JSON.stringify(decisionSnapshot)}::jsonb)
        `);
      } else {
        await tx.execute(sql`
          INSERT INTO ms_upload_batches(batch_uid, target_project_code, target_project_name, target_system_code, target_system_name,
            target_subsystem_code, target_subsystem_name, submitted_by_user_id, submitted_by_name, status, top_model_name, change_note,
            total_files, precheck_snapshot_json)
          VALUES(${batchUid}, ${target.projectCode}, ${target.projectName}, ${target.systemCode}, ${target.systemName},
            ${target.subsystemCode}, ${target.subsystemName}, ${user.id}, ${user.displayName}, 'pending_agent', ${selectedTopModelName},
            ${body.changeNote.slice(0, 500)}, ${body.files.length}, ${JSON.stringify(decisionSnapshot)}::jsonb)
        `);
      }
      for (const file of body.files) {
        const detail = precheck.details.find((item: any) => item.fileName === file.fileName);
        if (!detail) throw new BadRequestException(`文件 ${file.fileName} 缺少预检明细`);
        const effectiveFileName = detail.effectiveFileName || file.fileName;
        const sourceFileRef = detail.transferAction === 'baseline_copy'
          ? JSON.stringify({ type: 'baseline_copy', path: detail.baselineSourcePath, modelKey: detail.modelKey })
          : (file.sourceFileRef || JSON.stringify({ type: 'agent_local_folder', fileName: file.fileName, relativePath: file.relativePath || file.fileName, sourceScope }));
        await tx.execute(sql`
          INSERT INTO ms_upload_files(batch_uid, model_key, file_name, file_ext, file_kind, source_file_ref, expected_dest_path,
            file_size, source_mtime, precheck_status, status, expected_source_hash, expected_dest_hash, transfer_action, origin_path)
          VALUES(${batchUid}, ${detail.modelKey}, ${effectiveFileName}, ${detail.fileExt}, ${detail.fileKind},
            ${sourceFileRef},
            ${targetDir + '\\' + effectiveFileName}, ${detail.transferAction === 'baseline_copy' ? (detail.baseline?.fileSize || null) : (file.fileSize || null)},
            ${detail.transferAction === 'baseline_copy' ? null : (file.sourceMtime || null)},
            ${precheck.requiresConfirmation ? 'confirmed' : 'passed'}, 'pending', ${detail.expectedSourceHash || null},
            ${detail.expectedDestHash || null}, ${detail.transferAction || 'local_upload'}, ${detail.baselineSourcePath || null})
        `);
      }
      await tx.execute(sql`
        INSERT INTO ms_backup_jobs(batch_uid, rel_path, src_path, dst_root, status)
        VALUES(${batchUid}, ${relPath}, ${targetDir}, ${backupRoot}, 'pending')
      `);
    });
    await this.audit('upload_submitted', 'info', user, '提交上传任务，等待 Agent 执行', {
      batchUid,
      total: body.files.length,
      sourceScope,
      requiredAgentId,
      decisions: decisionSnapshot.decisions,
    });
    const executionBatch = (await this.rows<any>(sql`SELECT * FROM ms_upload_batches WHERE batch_uid=${batchUid} LIMIT 1`))[0];
    const executionFiles = await this.rows<any>(sql`SELECT * FROM ms_upload_files WHERE batch_uid=${batchUid} ORDER BY id`);
    const executionFilesWithVersions = executionFiles.map((file: any) => {
      const detail = precheck.details.find((item: any) => item.modelKey === file.model_key && item.effectiveFileName === file.file_name);
      const baselineVersion = Number(detail?.baseline?.version || 0);
      const deployedVersion = Number(detail?.targetDeployment?.version || 0);
      return {
        ...file,
        success_version: detail?.transferAction === 'baseline_copy'
          ? Math.max(baselineVersion, 1)
          : deployedVersion + 1,
        skipped_version: detail?.transferAction === 'baseline_copy'
          ? Math.max(baselineVersion, 1)
          : Math.max(deployedVersion, 1),
      };
    });
    const sourceRoots = await this.rows<any>(sql`
      SELECT key, value FROM ms_config
      WHERE key IN ('source_public_root', 'source_home_root', 'home_root', 'quarantine_root')
    `);
    const sourceConfig = Object.fromEntries(sourceRoots.map((item) => [item.key, item.value]));
    return {
      batchUid,
      status: 'pending_agent',
      precheck,
      ownerUserId: requiredAgentId,
      localTask: {
        taskType: 'upload',
        batch: executionBatch,
        files: executionFilesWithVersions,
        config: {
          publicRoot,
          sourcePublicRoot: sourceConfig.source_public_root || publicRoot,
          sourceHomeRoot: sourceConfig.source_home_root || sourceConfig.home_root || '',
          backupRoot,
          quarantineRoot: sourceConfig.quarantine_root || '\\\\10.10.24.200\\Model_Sync\\quarantine',
          relPath,
        },
      },
    };
  }

  async agentStatus(req: Request) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureUploadRoutingSchema();
    const ownerKey = this.currentUserAgentKey(user);
    let agents: any[] = [];
    try {
      agents = await this.rows(sql`
        SELECT agent_id AS "agentId", owner_user_id AS "ownerUserId", owner_name AS "ownerName",
               last_seen_at AS "lastSeenAt", last_action AS "lastAction", last_error AS "lastError"
        FROM ms_agent_heartbeats
        WHERE owner_user_id=${ownerKey}
        ORDER BY last_seen_at DESC
        LIMIT 5
      `);
    } catch (error) {
      console.warn('[agentStatus] owner columns unavailable, using legacy heartbeat schema:', (error as Error)?.message || error);
      agents = await this.rows(sql`
        SELECT agent_id AS "agentId", NULL::text AS "ownerUserId", NULL::text AS "ownerName",
               last_seen_at AS "lastSeenAt", last_action AS "lastAction", last_error AS "lastError"
        FROM ms_agent_heartbeats
        WHERE agent_id=${ownerKey}
        ORDER BY last_seen_at DESC
        LIMIT 5
      `);
    }
    const primary = agents[0] as any;
    const configuredDownloadUrl = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='agent_download_url' LIMIT 1`))[0]?.value;
    const appBasePath = String((req as any).__platform_data__?.basename || process.env.CLIENT_BASE_PATH || '').replace(/\/$/, '');
    const downloadUrl = configuredDownloadUrl || `${appBasePath}/api/model-sync/agent/download`;
    const bindUrl = `ensmodelsyncagent://bind?ownerUserId=${encodeURIComponent(ownerKey)}&ownerName=${encodeURIComponent(user.displayName || '')}`;
    const wakeUrl = `ensmodelsyncagent://wake?ownerUserId=${encodeURIComponent(ownerKey)}`;
    const capabilityText = agents.map((agent) => String(agent?.lastAction || '')).join(',');
    const capabilities = ['model_folder_export', 'project_config_export', 'upload_rules_v2', OWNER_BOUND_UPLOAD_CAPABILITY]
      .filter((capability) => capabilityText.includes(capability));
    const supportsUploadRulesV2 = capabilities.includes('upload_rules_v2');
    const supportsOwnerBoundUploads = capabilities.includes(OWNER_BOUND_UPLOAD_CAPABILITY);
    return {
      ownerKey,
      deployed: agents.length > 0,
      online: this.isAgentOnlineAt(primary?.lastSeenAt),
      agent: primary || null,
      capabilities,
      supportsUploadRulesV2,
      supportsOwnerBoundUploads,
      downloadUrl,
      bindUrl,
      wakeUrl,
    };
  }

  private async projectCodeFromId(projectId?: string | null) {
    const id = String(projectId || '').trim();
    if (!id) return null;
    const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_projects WHERE id=${id} LIMIT 1`);
    return rows[0]?.code || null;
  }

  private async systemCodeFromId(systemId?: string | null) {
    const id = String(systemId || '').trim();
    if (!id) return null;
    const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_systems WHERE id=${id} LIMIT 1`);
    return rows[0]?.code || null;
  }

  private async subsystemCodeFromId(subsystemId?: string | null) {
    const id = String(subsystemId || '').trim();
    if (!id) return null;
    if (id === '__system__') return '000';
    const rows = await this.rows<{ code: string }>(sql`SELECT code FROM ms_subsystems WHERE id=${id} LIMIT 1`);
    return rows[0]?.code || null;
  }

  async uploadHistory(req: Request, query: any) {
    const user = await this.ensureCurrentUser(req);
    const limit = Math.min(Number(query?.limit || 100), 1000);
    const projectCode = await this.projectCodeFromId(query?.projectId);
    const systemCode = await this.systemCodeFromId(query?.systemId);
    const subsystemCode = await this.subsystemCodeFromId(query?.subsystemId);
    const latestOnly = String(query?.latest || query?.latestOnly || '') === '1' || query?.latest === true || query?.latestOnly === true;
    const requestedUploader = String(query?.uploadedBy || '').trim() || null;
    const uploaderId = user.role === 'User' ? user.id : null;
    const uploaderName = user.role === 'User' ? null : requestedUploader;
    const baseWhere = sql`
      WHERE (${uploaderId}::uuid IS NULL OR submitted_by_user_id=${uploaderId})
        AND (${uploaderName}::text IS NULL OR submitted_by_name=${uploaderName})
        AND (${projectCode || null}::text IS NULL OR target_project_code=${projectCode || null})
        AND (${systemCode || null}::text IS NULL OR target_system_code=${systemCode || null})
        AND (${subsystemCode || null}::text IS NULL OR target_subsystem_code=${subsystemCode || null})
    `;
    const selectColumns = sql`
      SELECT batch_uid AS "batchUid",
             submitted_at AS "uploadedAt",
             target_project_code || ' - ' || target_project_name AS "project",
             target_system_code || ' - ' || target_system_name AS "system",
             target_subsystem_code || ' - ' || target_subsystem_name AS "subsystem",
             top_model_name AS "topModelName",
             submitted_by_name AS "uploadedBy",
             status,
             change_note AS "changeNote",
             total_files AS "totalFiles",
             success_files AS "successFiles",
             failed_files AS "failedFiles"
    `;
    if (latestOnly) {
      return this.rows(sql`
        SELECT * FROM (
          SELECT DISTINCT ON (target_project_code, target_system_code, target_subsystem_code)
                 batch_uid AS "batchUid",
                 submitted_at AS "uploadedAt",
                 target_project_code || ' - ' || target_project_name AS "project",
                 target_system_code || ' - ' || target_system_name AS "system",
                 target_subsystem_code || ' - ' || target_subsystem_name AS "subsystem",
                 top_model_name AS "topModelName",
                 submitted_by_name AS "uploadedBy",
                 status,
                 change_note AS "changeNote",
                 total_files AS "totalFiles",
                 success_files AS "successFiles",
                 failed_files AS "failedFiles",
                 target_project_code,
                 target_system_code,
                 target_subsystem_code
          FROM ms_upload_batches
          ${baseWhere}
          ORDER BY target_project_code, target_system_code, target_subsystem_code, submitted_at DESC
        ) latest_uploads
        ORDER BY "uploadedAt" DESC
        LIMIT ${limit}
      `);
    }
    return this.rows(sql`
      ${selectColumns}
      FROM ms_upload_batches
      ${baseWhere}
      ORDER BY submitted_at DESC
      LIMIT ${limit}
    `);
  }

  async submitModelFolderExport(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureExportJobsSchema();
    const projectId = String(body?.projectId || '').trim();
    const systemId = String(body?.systemId || '').trim();
    const subsystemId = String(body?.subsystemId || '').trim();
    if (!projectId || !systemId || !subsystemId) throw new BadRequestException('请先在筛选框中选择项目、系统和子系统，再导出文件');
    const rows = subsystemId === '__system__'
      ? await this.rows<any>(sql`
        SELECT p.code AS "projectCode", p.name AS "projectName",
               s.code AS "systemCode", s.name AS "systemName",
               '000'::text AS "subsystemCode", '系统级'::text AS "subsystemName"
        FROM ms_projects p
        JOIN ms_systems s ON s.project_id=p.id
        WHERE p.id=${projectId} AND s.id=${systemId}
        LIMIT 1
      `)
      : await this.rows<any>(sql`
        SELECT p.code AS "projectCode", p.name AS "projectName",
               s.code AS "systemCode", s.name AS "systemName",
               sub.code AS "subsystemCode", sub.name AS "subsystemName"
        FROM ms_projects p
        JOIN ms_systems s ON s.project_id=p.id
        JOIN ms_subsystems sub ON sub.system_id=s.id
        WHERE p.id=${projectId} AND s.id=${systemId} AND sub.id=${subsystemId}
        LIMIT 1
      `);
    const target = rows[0];
    if (!target) throw new NotFoundException('项目、系统或子系统不存在');
    const publicRoot = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='public_root' LIMIT 1`))[0]?.value || '\\\\10.10.24.200\\Model_Sync\\Models';
    const relPath = `${target.projectCode}\\${target.systemCode}${target.subsystemCode}`;
    const sourcePath = `${publicRoot}\\${relPath}`;
    const ownerAgent = this.currentUserAgentKey(user);
    const jobUid = randomUUID();
    const exportMeta = JSON.stringify({
      type: 'model_folder_export',
      requestedByUserId: user.id,
      requestedByName: user.displayName,
      projectCode: target.projectCode,
      projectName: target.projectName,
      systemCode: target.systemCode,
      systemName: target.systemName,
      subsystemCode: target.subsystemCode,
      subsystemName: target.subsystemName,
    });
    await this.db.execute(sql`
      INSERT INTO ms_backup_jobs(job_id, batch_uid, rel_path, src_path, dst_root, snapshot_name, status, worker_id, error_message)
      VALUES(${jobUid}, ${`export:${user.id}`}, ${relPath}, ${sourcePath}, '', ${exportMeta}, 'export_waiting_target', ${ownerAgent}, NULL)
    `);
    await this.audit('model_folder_export_requested', 'info', user, '提交模型文件夹导出任务，等待本机 Agent 选择目标位置', { jobUid, relPath });
    const appBasePath = String((req as any).__platform_data__?.basename || process.env.CLIENT_BASE_PATH || '').replace(/\/$/, '');
    const wakeUrl = `ensmodelsyncagent://export?jobUid=${encodeURIComponent(jobUid)}&ownerUserId=${encodeURIComponent(ownerAgent)}&ownerName=${encodeURIComponent(user.displayName || '')}`;
    const downloadUrl = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='agent_download_url' LIMIT 1`))[0]?.value || `${appBasePath}/api/model-sync/agent/download`;
    return { ok: true, jobUid, wakeUrl, downloadUrl, relPath, sourcePath };
  }

  async modelFolderExportStatus(req: Request, jobUid: string) {
    const user = await this.ensureCurrentUser(req);
    const rows = await this.rows<any>(sql`
      SELECT job_id AS "jobUid",
             batch_uid AS "batchUid",
             rel_path AS "relPath",
             src_path AS "sourcePath",
             dst_root AS "targetPath",
             status,
             total_files AS "totalFiles",
             copied_files AS "copiedFiles",
             error_message AS "errorMessage",
             created_at AS "createdAt",
             started_at AS "startedAt",
             finished_at AS "finishedAt",
             worker_id AS "workerId"
      FROM ms_backup_jobs
      WHERE job_id=${jobUid}
        AND (${user.role === 'Superadmin' || user.role === 'Admin'}::boolean OR batch_uid=${`export:${user.id}`})
      LIMIT 1
    `);
    const job = rows[0];
    if (!job) throw new NotFoundException('导出任务不存在');
    return {
      ...job,
      waitingForTarget: job.status === 'export_waiting_target',
      targetSelected: Boolean(String(job.targetPath || '').trim()) && job.status !== 'export_waiting_target',
      finished: ['export_success', 'export_failed'].includes(job.status),
    };
  }

  async setLocalModelFolderExportTarget(req: Request, jobUid: string, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureExportJobsSchema();
    const targetPath = String(body?.targetPath || '').trim();
    const status = targetPath ? 'export_running' : 'export_failed';
    const errorMessage = targetPath ? null : '用户未选择下载目标位置';
    const rows = await this.rows<any>(sql`
      UPDATE ms_backup_jobs
      SET dst_root=${targetPath},
          status=${status},
          error_message=${errorMessage},
          started_at=CASE WHEN ${Boolean(targetPath)} THEN CURRENT_TIMESTAMP ELSE started_at END,
          finished_at=CASE WHEN ${Boolean(targetPath)} THEN NULL ELSE CURRENT_TIMESTAMP END,
          heartbeat_at=CURRENT_TIMESTAMP
      WHERE job_id=${jobUid}
        AND batch_uid=${`export:${user.id}`}
        AND status='export_waiting_target'
      RETURNING job_id AS "jobUid"
    `);
    if (!rows[0]) throw new NotFoundException('下载任务不存在或已被处理');
    return { ok: Boolean(targetPath), canceled: !targetPath, jobUid };
  }

  async completeLocalModelFolderExport(req: Request, jobUid: string, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureExportJobsSchema();
    const status = body?.status === 'success' ? 'export_success' : 'export_failed';
    const rows = await this.rows<any>(sql`
      UPDATE ms_backup_jobs
      SET status=${status},
          total_files=${Number(body?.totalFiles || 0)},
          copied_files=${Number(body?.copiedFiles || 0)},
          error_message=${body?.errorMessage || null},
          finished_at=CURRENT_TIMESTAMP,
          heartbeat_at=CURRENT_TIMESTAMP
      WHERE job_id=${jobUid}
        AND batch_uid=${`export:${user.id}`}
        AND status='export_running'
      RETURNING job_id AS "jobUid"
    `);
    if (!rows[0]) throw new NotFoundException('下载任务不存在或已结束');
    await this.audit(
      'model_folder_export_finished',
      status === 'export_success' ? 'info' : 'warn',
      user,
      '本机 Agent 回写模型文件夹下载结果',
      { jobUid, status, copiedFiles: body?.copiedFiles || 0 },
    );
    return { ok: true };
  }

  async localAgentHeartbeat(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    await this.ensureUploadRoutingSchema();
    const ownerKey = this.currentUserAgentKey(user);
    const requestedOwner = String(body?.ownerUserId || '').trim();
    if (!requestedOwner || requestedOwner !== ownerKey) {
      throw new BadRequestException('本机 Agent 绑定用户与当前飞书用户不一致');
    }
    const capabilities = Array.isArray(body?.capabilities)
      ? body.capabilities.map((item: unknown) => String(item || '').trim()).filter(Boolean).slice(0, 12)
      : [];
    const version = String(body?.version || '').trim().slice(0, 32);
    const lastAction = normalizeAgentLastAction(`browser_ready;v=${version};caps=${capabilities.join(',')}`);
    await this.db.execute(sql`
      INSERT INTO ms_agent_heartbeats(agent_id, owner_user_id, owner_name, last_action, last_error)
      VALUES(${ownerKey}, ${ownerKey}, ${user.displayName}, ${lastAction}, NULL)
      ON CONFLICT(agent_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,
        owner_user_id=EXCLUDED.owner_user_id,
        owner_name=EXCLUDED.owner_name,
        last_action=EXCLUDED.last_action,
        last_error=NULL
    `);
    return { ok: true, ownerKey };
  }

  async submitProjectConfigToNxExport(req: Request, body: any) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Admin', 'Superadmin']);
    await this.ensureExportJobsSchema();
    const targetPath = String(body?.targetPath || '').trim();
    if (!targetPath) throw new BadRequestException('请填写导出地址');
    const rawFiles = Array.isArray(body?.files) ? body.files : [];
    const files = rawFiles.map((item: any) => ({
      fileName: String(item?.fileName || '').trim(),
      contentBase64: String(item?.contentBase64 || '').trim(),
    })).filter((item: any) => item.fileName && item.contentBase64);
    if (!files.length) throw new BadRequestException('请选择需要导出的项目配置');
    if (files.length > 50) throw new BadRequestException('单次最多导出 50 个项目配置文件');
    for (const file of files) {
      if (file.fileName.includes('/') || file.fileName.includes('\\') || !/\.xlsx$/i.test(file.fileName)) {
        throw new BadRequestException('项目配置文件名不合法');
      }
      if (!/^[A-Za-z0-9+/=]+$/.test(file.contentBase64)) {
        throw new BadRequestException(`项目配置文件 ${file.fileName} 内容不合法`);
      }
    }
    const ownerAgent = this.currentUserAgentKey(user);
    const jobUid = randomUUID();
    const exportMeta = JSON.stringify({
      type: 'project_config_export',
      requestedByUserId: user.id,
      requestedByName: user.displayName,
      files,
    });
    await this.db.execute(sql`
      INSERT INTO ms_backup_jobs(job_id, batch_uid, rel_path, src_path, dst_root, snapshot_name, status, worker_id, error_message)
      VALUES(${jobUid}, ${`project-config:${user.id}`}, 'project_configs', '', ${targetPath}, ${exportMeta}, 'export_pending_agent', ${ownerAgent}, NULL)
    `);
    await this.audit('project_config_export_requested', 'info', user, '提交项目配置导入 NX 任务', { jobUid, targetPath, count: files.length });
    const appBasePath = String((req as any).__platform_data__?.basename || process.env.CLIENT_BASE_PATH || '').replace(/\/$/, '');
    const wakeUrl = `ensmodelsyncagent://wake?ownerUserId=${encodeURIComponent(ownerAgent)}&ownerName=${encodeURIComponent(user.displayName || '')}`;
    const downloadUrl = (await this.rows<any>(sql`SELECT value FROM ms_config WHERE key='agent_download_url' LIMIT 1`))[0]?.value || `${appBasePath}/api/model-sync/agent/download`;
    return { ok: true, jobUid, wakeUrl, downloadUrl, targetPath, count: files.length };
  }

  async uploadFileHistory(req: Request, query: any) {
    const user = await this.ensureCurrentUser(req);
    const limit = Math.min(Number(query?.limit || 1000), 5000);
    const batchUid = String(query?.batchUid || '').trim() || null;
    const projectCode = await this.projectCodeFromId(query?.projectId);
    const systemCode = await this.systemCodeFromId(query?.systemId);
    const subsystemCode = await this.subsystemCodeFromId(query?.subsystemId);
    const requestedUploader = String(query?.uploadedBy || '').trim() || null;
    const uploaderId = user.role === 'User' ? user.id : null;
    const uploaderName = user.role === 'User' ? null : requestedUploader;
    return this.rows(sql`
      SELECT ub.batch_uid AS "batchUid",
             ub.submitted_at AS "uploadedAt",
             ub.target_project_code || ' - ' || ub.target_project_name AS "project",
             ub.target_system_code || ' - ' || ub.target_system_name AS "system",
             ub.target_subsystem_code || ' - ' || ub.target_subsystem_name AS "subsystem",
             ub.top_model_name AS "topModelName",
             ub.submitted_by_name AS "uploadedBy",
             uf.status,
             ub.change_note AS "changeNote",
             uf.model_key AS "modelKey",
             uf.file_kind AS "fileKind",
             uf.file_name AS "fileName",
             uf.version,
             uf.message
      FROM ms_upload_batches ub
      JOIN ms_upload_files uf ON uf.batch_uid=ub.batch_uid
      WHERE (${uploaderId}::uuid IS NULL OR ub.submitted_by_user_id=${uploaderId})
        AND (${uploaderName}::text IS NULL OR ub.submitted_by_name=${uploaderName})
        AND (${batchUid}::text IS NULL OR ub.batch_uid=${batchUid})
        AND (${projectCode || null}::text IS NULL OR ub.target_project_code=${projectCode || null})
        AND (${systemCode || null}::text IS NULL OR ub.target_system_code=${systemCode || null})
        AND (${subsystemCode || null}::text IS NULL OR ub.target_subsystem_code=${subsystemCode || null})
      ORDER BY ub.submitted_at DESC, uf.file_name ASC
      LIMIT ${limit}
    `);
  }

  private async latestUploadRecords(user: CurrentUser) {
    return this.rows(sql`
      WITH latest_batch AS (
        SELECT batch_uid, target_project_code, target_project_name, target_system_code, target_system_name,
               target_subsystem_code, target_subsystem_name, submitted_at, submitted_by_name
        FROM ms_upload_batches
        WHERE submitted_by_user_id=${user.id}
        ORDER BY submitted_at DESC
        LIMIT 1
      )
      SELECT uf.model_key AS "modelKey",
             CASE WHEN uf.file_kind='standard' THEN '标准件' ELSE '模型号' END AS "type",
             lb.target_project_code || ' - ' || lb.target_project_name AS "project",
             lb.target_system_code || ' - ' || lb.target_system_name AS "system",
              lb.target_subsystem_code || ' - ' || lb.target_subsystem_name AS "subsystem",
              uf.file_name AS "fileName",
              uf.version,
              lb.submitted_at AS "uploadedAt",
             lb.submitted_by_name AS "uploadedBy",
             uf.status AS "status"
      FROM latest_batch lb
      JOIN ms_upload_files uf ON uf.batch_uid=lb.batch_uid
      ORDER BY uf.file_name ASC
    `);
  }

  async versions(req: Request, query: any) {
    const user = await this.ensureCurrentUser(req);
    const limit = Math.min(Number(query?.limit || 100), 500);
    if (user.role === 'User') {
      return this.rows(sql`
        SELECT mv.* FROM ms_model_versions mv
        JOIN ms_upload_batches ub ON ub.batch_uid=mv.batch_uid
        WHERE ub.submitted_by_user_id=${user.id}
        ORDER BY mv.imported_at DESC LIMIT ${limit}
      `);
    }
    return this.rows(sql`SELECT * FROM ms_model_versions ORDER BY imported_at DESC LIMIT ${limit}`);
  }

  async operations(req: Request) {
    const user = await this.ensureCurrentUser(req);
    this.requireRole(user, ['Superadmin']);
    const logs = await this.rows(sql`SELECT * FROM ms_audit_logs ORDER BY created_at DESC LIMIT 200`);
    const rawAgents = await this.rows<any>(sql`SELECT * FROM ms_agent_heartbeats ORDER BY last_seen_at DESC`);
    const users = await this.rows<any>(sql`SELECT display_name, feishu_user_id, feishu_open_id FROM ms_users WHERE enabled=true`);
    const userByAgentKey = new Map<string, any>();
    for (const item of users) {
      for (const key of [item.feishu_user_id, item.feishu_open_id]) {
        const text = String(key || '').trim();
        if (text) userByAgentKey.set(text, item);
      }
    }
    const seenOwners = new Set<string>();
    const agents = rawAgents
      .map((agent) => {
        const agentId = String(agent.agent_id || agent.agentId || '').trim();
        const ownerKey = String(agent.owner_user_id || agent.ownerUserId || agentId).trim();
        const owner = userByAgentKey.get(ownerKey) || userByAgentKey.get(agentId);
        if (!owner) return null;
        const canonicalOwnerKey = String(owner.feishu_user_id || owner.feishu_open_id || ownerKey).trim();
        if (seenOwners.has(canonicalOwnerKey)) return null;
        seenOwners.add(canonicalOwnerKey);
        return {
          ...agent,
          agentId,
          ownerName: owner.display_name,
          ownerUserId: owner.feishu_user_id || owner.feishu_open_id,
        };
      })
      .filter(Boolean);
    const backups = await this.rows(sql`SELECT * FROM ms_backup_jobs ORDER BY created_at DESC LIMIT 100`);
    return { logs, agents, backups };
  }

  async agentHeartbeat(req: Request, body: { agentId: string; ownerUserId?: string | null; ownerName?: string | null; lastAction: string; lastError?: string | null }) {
    await this.requireAgentToken(req);
    await this.ensureUploadRoutingSchema();
    if (!body.agentId) throw new BadRequestException('agentId required');
    const lastAction = normalizeAgentLastAction(body.lastAction);
    try {
      await this.db.execute(sql`
        INSERT INTO ms_agent_heartbeats(agent_id, owner_user_id, owner_name, last_action, last_error)
        VALUES(${body.agentId}, ${body.ownerUserId || null}, ${body.ownerName || null}, ${lastAction}, ${body.lastError || null})
        ON CONFLICT(agent_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,
          owner_user_id=COALESCE(EXCLUDED.owner_user_id, ms_agent_heartbeats.owner_user_id),
          owner_name=COALESCE(EXCLUDED.owner_name, ms_agent_heartbeats.owner_name),
          last_action=EXCLUDED.last_action,
          last_error=EXCLUDED.last_error
      `);
    } catch (error) {
      console.warn('[agentHeartbeat] owner columns unavailable, using legacy heartbeat schema:', (error as Error)?.message || error);
      const legacyAgentId = String(body.ownerUserId || body.agentId || '').trim();
      await this.db.execute(sql`
        INSERT INTO ms_agent_heartbeats(agent_id, last_action, last_error)
        VALUES(${legacyAgentId}, ${lastAction}, ${body.lastError || null})
        ON CONFLICT(agent_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,
          last_action=EXCLUDED.last_action,
          last_error=EXCLUDED.last_error
      `);
    }
    return { ok: true };
  }

  async agentClaim(req: Request, agentId: string, ownerUserId?: string | null, capabilities: string[] = []) {
    await this.requireAgentToken(req);
    await this.ensureUploadRoutingSchema();
    await this.ensureExportJobsSchema();
    if (!agentId) throw new BadRequestException('agentId required');
    const ownerKey = String(ownerUserId || '').trim() || null;
    const effectiveAgentId = ownerKey || String(agentId || '').trim();
    const supportsModelFolderExport = Array.isArray(capabilities) && capabilities.includes('model_folder_export');
    const supportsProjectConfigExport = Array.isArray(capabilities) && capabilities.includes('project_config_export');
    const supportsUploadRulesV2 = Array.isArray(capabilities) && capabilities.includes('upload_rules_v2');
    const supportsOwnerBoundUploads = Array.isArray(capabilities) && capabilities.includes(OWNER_BOUND_UPLOAD_CAPABILITY);
    const supportsExport = supportsModelFolderExport || supportsProjectConfigExport;
    const hasRoutingColumns = await this.hasUploadRoutingColumns();
    const claimed = await this.db.transaction(async (tx: any) => {
      if (!supportsUploadRulesV2 || !supportsOwnerBoundUploads || !ownerKey) return null;
      let selectedBatchUid: string | null = null;
      if (hasRoutingColumns) {
        const rows = await tx.execute(sql`
          SELECT batch_uid AS "batchUid" FROM ms_upload_batches
          WHERE status='pending_agent'
            AND required_agent_id=${ownerKey}
          ORDER BY submitted_at ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `) as any[];
        selectedBatchUid = rows[0]?.batchUid || null;
      } else {
        const rows = await tx.execute(sql`
          SELECT batch_uid AS "batchUid", precheck_snapshot_json AS "snapshot" FROM ms_upload_batches
          WHERE status='pending_agent'
          ORDER BY submitted_at ASC
          LIMIT 50
          FOR UPDATE SKIP LOCKED
        `) as any[];
        const selected = rows.find((row: any) => {
          const snapshot = safeJsonParse<any>(row.snapshot, {});
          const required = String(snapshot.requiredAgentId || snapshot.required_agent_id || '').trim();
          return Boolean(required) && required === ownerKey;
        });
        selectedBatchUid = selected?.batchUid || null;
      }
      if (!selectedBatchUid) return null;
      await tx.execute(sql`
        UPDATE ms_upload_batches SET status='running', agent_id=${effectiveAgentId}, started_at=CURRENT_TIMESTAMP WHERE batch_uid=${selectedBatchUid}
      `);
      const batch = await tx.execute(sql`SELECT * FROM ms_upload_batches WHERE batch_uid=${selectedBatchUid}`) as any[];
      const files = await tx.execute(sql`SELECT * FROM ms_upload_files WHERE batch_uid=${selectedBatchUid}`) as any[];
      const configs = await tx.execute(sql`
        SELECT key, value FROM ms_config
        WHERE key IN ('backup_root', 'quarantine_root', 'public_root', 'source_public_root', 'source_home_root', 'home_root')
      `) as any[];
      const configMap = Object.fromEntries(configs.map((item) => [item.key, item.value]));
      return {
        batch: batch[0],
        files,
        config: {
          publicRoot: configMap.public_root || '\\\\10.10.24.200\\Model_Sync\\Models',
          sourcePublicRoot: configMap.source_public_root || configMap.public_root || '\\\\10.10.24.200\\Model_Sync\\Models',
          sourceHomeRoot: configMap.source_home_root || configMap.home_root || '',
          backupRoot: configMap.backup_root || '\\\\10.10.24.200\\Model_Sync\\Models_backups',
          quarantineRoot: configMap.quarantine_root || '\\\\10.10.24.200\\Model_Sync\\quarantine',
          relPath: `${batch[0].target_project_code}\\${batch[0].target_system_code}${batch[0].target_subsystem_code}`,
        },
      };
    });
    await this.agentHeartbeat(req, { agentId: effectiveAgentId, ownerUserId: ownerKey, lastAction: claimed ? 'claimed_upload' : 'idle' });
    if (claimed) return { taskType: 'upload', ...claimed };
    if (!supportsExport) return { batch: null, files: [] };

    const exportClaim = await this.db.transaction(async (tx: any) => {
      const rows = await tx.execute(sql`
        SELECT job_id AS "jobUid"
        FROM ms_backup_jobs
        WHERE status='export_pending_agent'
          AND COALESCE(dst_root, '') <> ''
          AND (worker_id IS NULL OR worker_id=${effectiveAgentId} OR worker_id=${agentId} OR worker_id=${ownerKey})
          AND (
            (${supportsProjectConfigExport} AND COALESCE(snapshot_name, '') LIKE '%project_config_export%')
            OR (${supportsModelFolderExport} AND COALESCE(snapshot_name, '') NOT LIKE '%project_config_export%')
          )
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      `) as any[];
      const jobUid = rows[0]?.jobUid;
      if (!jobUid) return null;
      await tx.execute(sql`
        UPDATE ms_backup_jobs
        SET status='export_running', worker_id=${effectiveAgentId}, started_at=CURRENT_TIMESTAMP, heartbeat_at=CURRENT_TIMESTAMP
        WHERE job_id=${jobUid}
      `);
      const jobs = await tx.execute(sql`
        SELECT job_id AS "job_uid",
               rel_path,
               src_path AS "source_path",
               dst_root AS "target_path",
               worker_id AS "required_agent_id",
               snapshot_name,
               status
        FROM ms_backup_jobs
        WHERE job_id=${jobUid}
      `) as any[];
      return { taskType: 'model_folder_export', exportJob: jobs[0], batch: null, files: [] };
    });
    await this.agentHeartbeat(req, { agentId: effectiveAgentId, ownerUserId: ownerKey, lastAction: exportClaim ? 'claimed_export' : 'idle' });
    return exportClaim || { batch: null, files: [] };
  }

  async agentSetExportTarget(req: Request, jobUid: string, body: any) {
    await this.requireAgentToken(req);
    await this.ensureExportJobsSchema();
    const targetPath = String(body?.targetPath || '').trim();
    if (!targetPath) {
      await this.db.execute(sql`
        UPDATE ms_backup_jobs
        SET status='export_failed', error_message='用户未选择导出目标位置', finished_at=CURRENT_TIMESTAMP
        WHERE job_id=${jobUid} AND status='export_waiting_target'
      `);
      return { ok: false, canceled: true };
    }
    const agentId = String(body?.ownerUserId || body?.agentId || '').trim();
    const rows = await this.rows<any>(sql`
      UPDATE ms_backup_jobs
      SET dst_root=${targetPath}, status='export_pending_agent', worker_id=COALESCE(${agentId || null}, worker_id), heartbeat_at=CURRENT_TIMESTAMP
      WHERE job_id=${jobUid} AND status='export_waiting_target'
      RETURNING job_id AS "jobUid"
    `);
    if (!rows[0]) throw new NotFoundException('导出任务不存在或已被处理');
    return { ok: true, jobUid };
  }

  async agentCompleteExport(req: Request, jobUid: string, body: any) {
    await this.requireAgentToken(req);
    await this.ensureExportJobsSchema();
    const status = body?.status === 'success' ? 'export_success' : 'export_failed';
    await this.db.execute(sql`
      UPDATE ms_backup_jobs
      SET status=${status},
          total_files=${Number(body?.totalFiles || 0)},
          copied_files=${Number(body?.copiedFiles || 0)},
          error_message=${body?.errorMessage || null},
          finished_at=CURRENT_TIMESTAMP
      WHERE job_id=${jobUid}
    `);
    await this.audit('model_folder_export_finished', status === 'export_success' ? 'info' : 'warn', null, 'Agent 回写模型文件夹导出结果', { jobUid, status, copiedFiles: body?.copiedFiles || 0 });
    return { ok: true };
  }

  async completeLocalUpload(req: Request, batchUid: string, body: AgentCompleteDto) {
    const user = await this.ensureCurrentUser(req);
    return this.agentComplete(req, batchUid, body, user.id);
  }

  async agentComplete(req: Request, batchUid: string, body: AgentCompleteDto, trustedSubmitterId?: string) {
    if (!trustedSubmitterId) await this.requireAgentToken(req);
    await this.ensureUploadRoutingSchema();
    await this.db.transaction(async (tx: any) => {
      const batchRows = await tx.execute(sql`
        SELECT ub.*, u.feishu_user_id, u.feishu_open_id
        FROM ms_upload_batches ub
        JOIN ms_users u ON u.id=ub.submitted_by_user_id
        WHERE ub.batch_uid=${batchUid}
        FOR UPDATE
      `) as any[];
      const batch = batchRows[0];
      if (!batch) throw new BadRequestException('上传任务不存在');
      if (trustedSubmitterId && String(batch.submitted_by_user_id) !== trustedSubmitterId) {
        throw new ForbiddenException('只能回写当前用户提交的上传任务');
      }
      if (body.status === 'failed' && !(body.files || []).length) {
        await tx.execute(sql`
          UPDATE ms_upload_files
          SET status='failed', message=${body.errorMessage || '本机 Agent 执行失败'}, imported_at=CURRENT_TIMESTAMP, imported_by='Agent'
          WHERE batch_uid=${batchUid} AND status='pending'
        `);
      }
      const requiredAgentId = String(batch?.required_agent_id || '').trim();
      const completingAgentId = String(body.agentId || '').trim();
      if (requiredAgentId && completingAgentId !== requiredAgentId) {
        throw new ForbiddenException('该上传任务只能由提交用户绑定的本机 Agent 回写结果');
      }
      if (batch && this.shouldFallbackToOwnerAgent(batch, body)) {
        const ownerAgent = String(batch.feishu_user_id || batch.feishu_open_id || batch.submitted_by_user_id || '').trim();
        await tx.execute(sql`
          UPDATE ms_upload_files
          SET status='pending', message=NULL, imported_at=NULL, imported_by=NULL
          WHERE batch_uid=${batchUid}
        `);
        await tx.execute(sql`
          UPDATE ms_upload_batches
          SET status='pending_agent', required_agent_id=${ownerAgent}, fallback_to_owner_agent=true,
              agent_id=NULL, started_at=NULL, finished_at=NULL,
              success_files=0, skipped_files=0, failed_files=0,
              error_message='Public 区 Agent 无法访问源文件，已自动改派给上传用户的本机 Agent'
          WHERE batch_uid=${batchUid}
        `);
        await this.audit('upload_reassigned_to_owner_agent', 'warn', null, 'Public 区上传任务已自动改派给上传用户 Agent', { batchUid, previousAgentId: body.agentId || batch.agent_id });
        return;
      }
      for (const file of body.files || []) {
        const uploadRows = await tx.execute(sql`
          SELECT id, transfer_action AS "transferAction"
          FROM ms_upload_files
          WHERE batch_uid=${batchUid} AND model_key=${file.modelKey} AND file_name=${file.fileName}
          ORDER BY id
          LIMIT 1
        `) as any[];
        const uploadRow = uploadRows[0];
        const parsed = parseDrawingNo(String(file.modelKey || file.fileName || ''));
        const isOwnerScope = Boolean(parsed
          && parsed.projectCode === batch.target_project_code
          && parsed.systemCode === batch.target_system_code
          && parsed.subsystemCode === batch.target_subsystem_code);
        const deploymentRows = await tx.execute(sql`
          SELECT version FROM ms_model_deployments
          WHERE target_project_code=${batch.target_project_code} AND target_system_code=${batch.target_system_code}
            AND target_subsystem_code=${batch.target_subsystem_code} AND model_key=${file.modelKey}
          LIMIT 1
        `) as any[];
        const baselineRows = await tx.execute(sql`SELECT version FROM ms_model_baselines WHERE model_key=${file.modelKey} LIMIT 1`) as any[];
        let resolvedVersion = file.version || null;
        if (!resolvedVersion && file.status === 'success') {
          resolvedVersion = uploadRow?.transferAction === 'baseline_copy'
            ? Number(baselineRows[0]?.version || 1)
            : Number(deploymentRows[0]?.version || 0) + 1;
        } else if (!resolvedVersion && file.status === 'skipped') {
          resolvedVersion = Number(deploymentRows[0]?.version || baselineRows[0]?.version || 1);
        }
        if (file.uploadFileId) {
          await tx.execute(sql`
            UPDATE ms_upload_files
            SET status=${file.status}, version=${resolvedVersion}, file_hash=${file.fileHash || null}, file_size=${file.size || null},
                source_mtime=${file.mtime || null}, expected_dest_path=COALESCE(${file.destPath || null}, expected_dest_path), message=${file.message || null},
                imported_at=CURRENT_TIMESTAMP, imported_by='Agent'
            WHERE id=${file.uploadFileId} AND batch_uid=${batchUid}
          `);
        } else {
          await tx.execute(sql`
            UPDATE ms_upload_files
            SET status=${file.status}, version=${resolvedVersion}, file_hash=${file.fileHash || null}, file_size=${file.size || null},
                source_mtime=${file.mtime || null}, expected_dest_path=COALESCE(${file.destPath || null}, expected_dest_path), message=${file.message || null},
                imported_at=CURRENT_TIMESTAMP, imported_by='Agent'
            WHERE batch_uid=${batchUid} AND model_key=${file.modelKey} AND file_name=${file.fileName}
          `);
        }
        if (['success', 'skipped'].includes(file.status) && file.fileHash && file.destPath) {
          await tx.execute(sql`
            INSERT INTO ms_model_deployments(target_project_code, target_system_code, target_subsystem_code, model_key, file_name,
              file_hash, file_size, dest_path, baseline_model_key, is_provisional, version, batch_uid, deployed_by)
            VALUES(${batch.target_project_code}, ${batch.target_system_code}, ${batch.target_subsystem_code}, ${file.modelKey},
              ${file.fileName}, ${file.fileHash}, ${file.size || null}, ${file.destPath}, ${parsed?.drawingNo || null},
              ${Boolean(parsed && !isOwnerScope && uploadRow?.transferAction !== 'baseline_copy')}, ${Number(resolvedVersion || 1)},
              ${batchUid}, ${batch.submitted_by_name || 'Agent'})
            ON CONFLICT(target_project_code, target_system_code, target_subsystem_code, model_key) DO UPDATE SET
              file_name=EXCLUDED.file_name, file_hash=EXCLUDED.file_hash, file_size=EXCLUDED.file_size,
              dest_path=EXCLUDED.dest_path, baseline_model_key=EXCLUDED.baseline_model_key,
              is_provisional=EXCLUDED.is_provisional, version=EXCLUDED.version, batch_uid=EXCLUDED.batch_uid,
              deployed_by=EXCLUDED.deployed_by, updated_at=CURRENT_TIMESTAMP
          `);
        }
        if (file.status === 'success' && isOwnerScope && resolvedVersion && file.destPath && file.fileHash) {
          await tx.execute(sql`
            INSERT INTO ms_model_versions(model_key, version, file_hash, size, mtime, dest_path, imported_by, batch_uid, file_name)
            VALUES(${file.modelKey}, ${resolvedVersion}, ${file.fileHash || null}, ${file.size || null}, ${file.mtime || null}, ${file.destPath}, 'Agent', ${batchUid}, ${file.fileName})
            ON CONFLICT(model_key, version) DO UPDATE SET file_hash=EXCLUDED.file_hash, size=EXCLUDED.size, mtime=EXCLUDED.mtime, dest_path=EXCLUDED.dest_path, batch_uid=EXCLUDED.batch_uid, file_name=EXCLUDED.file_name
          `);
          await tx.execute(sql`
            INSERT INTO ms_model_baselines(model_key, project_code, system_code, subsystem_code, file_name, file_hash, file_size,
              dest_path, version, batch_uid, established_by)
            VALUES(${file.modelKey}, ${batch.target_project_code}, ${batch.target_system_code}, ${batch.target_subsystem_code},
              ${file.fileName}, ${file.fileHash}, ${file.size || null}, ${file.destPath}, ${resolvedVersion}, ${batchUid}, ${batch.submitted_by_name || 'Agent'})
            ON CONFLICT(model_key) DO UPDATE SET file_name=EXCLUDED.file_name, file_hash=EXCLUDED.file_hash,
              file_size=EXCLUDED.file_size, dest_path=EXCLUDED.dest_path, version=EXCLUDED.version,
              batch_uid=EXCLUDED.batch_uid, established_by=EXCLUDED.established_by, updated_at=CURRENT_TIMESTAMP
          `);
        }
      }
      await tx.execute(sql`
        UPDATE ms_upload_batches
        SET status=${body.status}, success_files=${body.successFiles}, skipped_files=${body.skippedFiles}, failed_files=${body.failedFiles},
            redundant_candidates=${body.redundantCandidates || 0}, quarantined_files=${body.quarantinedFiles || 0}, deleted_files=${body.deletedFiles || 0},
            error_message=${body.errorMessage || null}, finished_at=CURRENT_TIMESTAMP
        WHERE batch_uid=${batchUid}
      `);
      if (body.backupStatus) {
        await tx.execute(sql`
          UPDATE ms_backup_jobs
          SET status=${body.backupStatus}, snapshot_name=${body.backupSnapshotName || null},
              error_message=${body.backupError || null}, finished_at=CURRENT_TIMESTAMP, heartbeat_at=CURRENT_TIMESTAMP
          WHERE batch_uid=${batchUid}
        `);
      }
    });
    await this.audit('upload_finished', body.status === 'success' ? 'info' : 'warn', null, 'Agent 回写上传结果', {
      batchUid,
      status: body.status,
      uploadLogStatus: body.uploadLogStatus || null,
      uploadLogPath: body.uploadLogPath || null,
      uploadLogError: body.uploadLogError || null,
    });
    return { ok: true };
  }
}
