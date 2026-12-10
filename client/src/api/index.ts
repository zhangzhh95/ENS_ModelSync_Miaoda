import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';
import type { AllocateModelNumbersRequest, DeleteModelManageTaskResult } from '../../../shared/api.interface';
import { uploadFile } from '../components/business-ui/api/files/service';

declare global {
  interface Window {
    __platform__?: {
      appId?: string;
      userId?: string;
      loginUrl?: string;
      [key: string]: unknown;
    };
    MIAODA_APP_ID?: string;
    appId?: string;
  }
}

function getRuntimeAppId() {
  if (typeof window === 'undefined') return '';
  const platformAppId = String(window.__platform__?.appId || '').trim();
  if (platformAppId) return platformAppId;
  const injectedAppId = String(window.MIAODA_APP_ID || window.appId || '').trim();
  if (injectedAppId) return injectedAppId;
  const match = window.location.pathname.match(/\/app\/(app_[^/]+)/);
  return String(match?.[1] || '').trim();
}

function getCookie(name: string) {
  if (typeof document === 'undefined') return '';
  return document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.split('=')
    .slice(1)
    .join('=') || '';
}

function buildRuntimeLoginUrl() {
  const appId = getRuntimeAppId();
  if (!appId) return '';
  const returnUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const encodedRedirectUrl = encodeURIComponent(decodeURIComponent(returnUrl));
  return `/app/${appId}/runtime/page/login?biz_source=miaoda&redirect_uri=${encodedRedirectUrl}`;
}

function redirectToRuntimeLogin() {
  if (typeof window === 'undefined') return false;
  if (window.location.pathname.includes('/runtime/page/login')) return false;

  const storageKey = 'model-sync-runtime-login-redirect-at-v2';
  const countKey = 'model-sync-runtime-login-redirect-count-v2';
  const lastRedirectAt = Number(window.sessionStorage.getItem(storageKey) || 0);
  const redirectCount = Number(window.sessionStorage.getItem(countKey) || 0);
  const now = Date.now();
  if (now - lastRedirectAt < 5000 || (redirectCount >= 3 && now - lastRedirectAt < 5 * 60 * 1000)) return false;

  window.sessionStorage.setItem(storageKey, String(now));
  window.sessionStorage.setItem(countKey, String(now - lastRedirectAt > 5 * 60 * 1000 ? 1 : redirectCount + 1));
  const loginUrl = buildRuntimeLoginUrl();
  if (!loginUrl) return false;
  window.location.href = loginUrl;
  return true;
}

export function ensureRuntimeLogin() {
  return false;
}

function getNameFromI18n(rawName: unknown) {
  if (!rawName) return '';
  if (Array.isArray(rawName)) {
    const zh = rawName.find((item) => Number(item?.language_code) === 2052);
    return String(zh?.text || rawName[0]?.text || '');
  }
  if (typeof rawName === 'object') {
    const obj = rawName as Record<string, any>;
    return String(obj.zh_cn || obj.en_us || obj.name || '');
  }
  return String(rawName);
}

let runtimeIdentityPromise: Promise<Record<string, string> | null> | null = null;

async function getRuntimeIdentity() {
  if (typeof window === 'undefined') return null;
  if (!runtimeIdentityPromise) {
    runtimeIdentityPromise = (async () => {
      const appId = getRuntimeAppId();
      if (!appId) return null;
      const tenantDomainName = window.location.hostname.split('.')[0] || '';
      const csrf = getCookie('suda-csrf-token');
      let response: Response;
      try {
        response = await fetch(`/app/${appId}/__runtime__/api/v1/account/login/user`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            ...(csrf ? { 'x-suda-csrf-token': csrf } : {}),
          },
          body: JSON.stringify({ appID: appId, tenantDomainName }),
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;
      const payload = await response.json().catch(() => null) as any;
      const userInfo = payload?.data?.userInfo || payload?.data?.user_info || {};
      const apaasUserId = String(userInfo?.userID || userInfo?.user_id || '').trim();
      if (!apaasUserId) return null;

      return {
        apaasUserId,
        larkUserId: String(userInfo?.larkUserID || userInfo?.lark_user_id || '').trim(),
        email: String(userInfo?.email || '').trim(),
        name: getNameFromI18n(userInfo?.name),
      };
    })().finally(() => {
      runtimeIdentityPromise = null;
    });
  }
  return runtimeIdentityPromise;
}

async function runtimeIdentityHeaders() {
  const identity = await getRuntimeIdentity();
  if (!identity?.apaasUserId && !identity?.larkUserId) {
    return {};
  }
  window.sessionStorage.removeItem('model-sync-runtime-login-redirect-count-v2');
  return {
    'x-runtime-apaas-user-id': identity.apaasUserId || '',
    'x-runtime-lark-user-id': identity.larkUserId || '',
    'x-runtime-user-email': identity.email || '',
    'x-runtime-user-name': encodeURIComponent(identity.name || ''),
  };
}

function isRuntimeAuthError(error: any) {
  const status = error?.response?.status;
  const code = error?.response?.data?.error?.code || error?.response?.data?.code;
  const message = [
    error?.response?.data?.error?.message,
    error?.response?.data?.error?.details,
    error?.response?.data?.message,
    error?.message,
  ].filter(Boolean).join(' ');
  return status === 401
    || code === 'UNAUTHORIZED'
    || /Unauthorized/i.test(message)
    || message.includes('\u672a\u767b\u5f55')
    || message.includes('\u672a\u8bc6\u522b\u5230\u98de\u4e66\u4f01\u4e1a\u7528\u6237\u8eab\u4efd');
}

function throwIfBackendEnvelopeError(response: any) {
  const payload = response?.data;
  if (!payload?.error) return;

  const message = payload.error.message || payload.error.details || payload.message || '请求失败';
  const error = new Error(message);
  (error as any).response = {
    status: response?.status,
    data: payload,
  };
  throw error;
}

async function request<T>(url: string, method = 'GET', data?: unknown): Promise<T> {
  try {
    const headers = await runtimeIdentityHeaders();
    if (headers === null) return new Promise<T>(() => undefined);
    const response = await axiosForBackend({ url, method, data, headers });
    throwIfBackendEnvelopeError(response);
    return response.data as T;
  } catch (error) {
    if (isRuntimeAuthError(error) && redirectToRuntimeLogin()) {
      return new Promise<T>(() => undefined);
    }
    throw error;
  }
}

function queryString(params: Record<string, unknown>) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  });
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const modelSyncApi = {
  bootstrap: () => request<any>('/api/model-sync/bootstrap'),
  dashboard: () => request<any>('/api/model-sync/dashboard'),
  setUserRole: (id: string, body: { role: string; enabled?: boolean }) => request(`/api/model-sync/users/${id}/role`, 'PUT', body),
  saveUser: (body: any) => request<any>('/api/model-sync/users', 'POST', body),
  saveUsers: (body: { users: any[]; role: string; projectIds: string[] }) => request<any>('/api/model-sync/users/batch', 'POST', body),
  deleteUser: (id: string) => request<any>(`/api/model-sync/users/${id}/delete`, 'POST'),
  transferUserData: (id: string, targetUserId: string) => request<any>(`/api/model-sync/users/${id}/transfer`, 'POST', { targetUserId }),
  setUserProjects: (id: string, projectIds: string[]) => request(`/api/model-sync/users/${id}/projects`, 'PUT', { projectIds }),
  setConfig: (key: string, value: string) => request('/api/model-sync/config', 'POST', { key, value }),
  saveProject: (body: any) => request('/api/model-sync/projects', 'POST', body),
  setProjectActive: (id: string, isActive: boolean) => request(`/api/model-sync/projects/${id}/active`, 'PUT', { isActive }),
  deleteProject: (id: string) => request(`/api/model-sync/projects/${id}/delete`, 'POST'),
  saveSystem: (body: any) => request('/api/model-sync/systems', 'POST', body),
  saveSubsystem: (body: any) => request('/api/model-sync/subsystems', 'POST', body),
  deleteSubsystem: (id: string) => request(`/api/model-sync/subsystems/${id}/delete`, 'POST'),
  setSubsystemUploaders: (body: { systemId: string; subsystemId?: string | null; userIds: string[] }) => request('/api/model-sync/subsystem-uploaders', 'PUT', body),
  setProjectMembers: (projectId: string, userIds: string[]) => request('/api/model-sync/project-members', 'POST', { projectId, userIds }),
  allocateNumbers: (body: AllocateModelNumbersRequest) => request<any>('/api/model-sync/numbers/allocate', 'POST', body),
  numberHistory: (params: any = {}) => request<any[]>(`/api/model-sync/numbers/history${queryString(params)}`),
  exportNumberHistory: (body: any) => request<any>('/api/model-sync/numbers/export', 'POST', body),
  modelManagement: (params: any = {}) => request<any>(`/api/model-sync/model-management${queryString({ ...params, _t: Date.now() })}`),
  createModelManageComponent: (body: any) => request<any>('/api/model-sync/model-management/components', 'POST', body),
  updateModelManageComponent: (id: string, body: any) => request<any>(`/api/model-sync/model-management/components/${id}`, 'PUT', body),
  deleteModelManageComponent: (id: string) => request<DeleteModelManageTaskResult>(`/api/model-sync/model-management/components/${id}/delete`, 'POST'),
  createModelManageRecord: (body: any) => request<any>('/api/model-sync/model-management/records', 'POST', body),
  createModelManageReference: (body: any) => request<any>('/api/model-sync/model-management/references', 'POST', body),
  updateModelManageMaster: (id: string, body: any) => request<any>(`/api/model-sync/model-management/masters/${id}`, 'PUT', body),
  moveModelManageNodes: (body: any) => request<any>('/api/model-sync/model-management/nodes/move', 'PUT', body),
  moveModelManageNode: (id: string, body: any) => request<any>(`/api/model-sync/model-management/nodes/${id}/move`, 'PUT', body),
  deleteModelManageNode: (id: string) => request<any>(`/api/model-sync/model-management/nodes/${id}/delete`, 'POST'),
  precheckUpload: (body: any) => request<any>('/api/model-sync/uploads/precheck', 'POST', body),
  submitUpload: (body: any) => request<any>('/api/model-sync/uploads/submit', 'POST', body),
  completeLocalUpload: (batchUid: string, body: any) => request<any>(`/api/model-sync/uploads/${batchUid}/complete-local`, 'POST', body),
  agentStatus: () => request<any>('/api/model-sync/agent/status'),
  localAgentHeartbeat: (body: any) => request<any>('/api/model-sync/agent/local-heartbeat', 'POST', body),
  uploadHistory: (params: any = {}) => request<any[]>(`/api/model-sync/uploads${queryString(params)}`),
  uploadFileHistory: (params: any = {}) => request<any[]>(`/api/model-sync/uploads/files${queryString(params)}`),
  exportModelFolder: (body: any) => request<any>('/api/model-sync/exports/model-folder', 'POST', body),
  exportModelFolderStatus: (jobUid: string) => request<any>(`/api/model-sync/exports/model-folder/${encodeURIComponent(jobUid)}`),
  setLocalModelFolderExportTarget: (jobUid: string, body: any) => request<any>(`/api/model-sync/exports/model-folder/${encodeURIComponent(jobUid)}/target-local`, 'POST', body),
  completeLocalModelFolderExport: (jobUid: string, body: any) => request<any>(`/api/model-sync/exports/model-folder/${encodeURIComponent(jobUid)}/complete-local`, 'POST', body),
  exportProjectConfigToNx: (body: any) => request<any>('/api/model-sync/exports/project-config-to-nx', 'POST', body),
  versions: () => request<any[]>('/api/model-sync/versions'),
  operations: () => request<any>('/api/model-sync/operations'),
  uploadTempFile: uploadFile,
};
