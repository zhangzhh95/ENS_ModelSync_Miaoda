export type Role = 'User' | 'Admin' | 'Superadmin';
export type ModelType = 'part' | 'assembly' | 'trial';
export type UploadStatus = 'draft' | 'prechecking' | 'pending_agent' | 'running' | 'success' | 'partial_failed' | 'failed' | 'canceled';
export type FileKind = 'managed' | 'standard';
export type FileStatus = 'pending' | 'success' | 'skipped' | 'failed';
export type UploadSourceScope = 'local' | 'home' | 'public';

export interface CurrentUser {
  id: string;
  feishuOpenId: string;
  feishuUserId?: string | null;
  email?: string | null;
  displayName: string;
  role: Role;
  enabled: boolean;
}

export interface IncomingFile {
  fileName: string;
  relativePath?: string;
  fileSize?: number;
  sourceMtime?: number;
  sourceFileRef?: string;
  localHash?: string;
}

export interface UploadSubmitDto {
  projectId: string;
  systemId: string;
  subsystemId?: string | null;
  sourceScope?: UploadSourceScope;
  topModelName?: string;
  changeNote: string;
  files: IncomingFile[];
  confirmedStandardKeys?: string[];
  confirmedRenameKeys?: string[];
  forceUiTarget?: boolean;
  suspectedTypoAction?: 'abort' | 'accept_as_standard';
  cancelPendingBackups?: boolean;
  redundantAction?: 'keep' | 'quarantine' | 'delete';
  confirmedCrossSubsystemMissingKeys?: string[];
  useBaselineKeys?: string[];
  confirmedOwnerBaselineKeys?: string[];
}

export interface AgentFileResult {
  uploadFileId?: string;
  modelKey: string;
  fileName: string;
  status: FileStatus;
  version?: number;
  fileHash?: string;
  size?: number;
  mtime?: number;
  destPath?: string;
  message?: string | null;
}

export interface AgentCompleteDto {
  agentId?: string;
  machineAgentId?: string;
  status: UploadStatus;
  successFiles: number;
  skippedFiles: number;
  failedFiles: number;
  redundantCandidates?: number;
  quarantinedFiles?: number;
  deletedFiles?: number;
  backupStatus?: 'success' | 'failed' | 'skipped';
  backupSnapshotName?: string | null;
  backupError?: string | null;
  uploadLogStatus?: 'success' | 'failed' | 'skipped';
  uploadLogPath?: string | null;
  uploadLogError?: string | null;
  errorMessage?: string | null;
  files: AgentFileResult[];
}
