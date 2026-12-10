import type { CurrentUser } from './model-sync.types';

export const OWNER_BOUND_UPLOAD_CAPABILITY = 'owner_bound_upload_v1';

export function ownerUploadAgentKey(user: CurrentUser): string {
  return String(user.feishuUserId || user.feishuOpenId || user.id).trim();
}

export function canClaimOwnerUpload(requiredAgentId: unknown, agentId: unknown, ownerUserId: unknown): boolean {
  const required = String(requiredAgentId || '').trim();
  if (!required) return false;
  const candidates = new Set([agentId, ownerUserId].map((value) => String(value || '').trim()).filter(Boolean));
  return candidates.has(required);
}
