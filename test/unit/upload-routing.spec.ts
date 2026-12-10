import {
  canClaimOwnerUpload,
  OWNER_BOUND_UPLOAD_CAPABILITY,
  ownerUploadAgentKey,
} from '../../server/modules/model-sync/upload-routing';

describe('owner-bound upload routing', () => {
  test('always resolves the submitting user identity as the required Agent key', () => {
    expect(ownerUploadAgentKey({
      id: 'database-id',
      feishuOpenId: 'open-id',
      feishuUserId: 'user-id',
      displayName: '张三',
      role: 'User',
      enabled: true,
    })).toBe('user-id');
  });

  test('does not allow an unbound upload task to be claimed', () => {
    expect(canClaimOwnerUpload('', 'machine-a', 'user-a')).toBe(false);
  });

  test('only the submitting user Agent can claim an upload task', () => {
    expect(canClaimOwnerUpload('user-a', 'machine-a', 'user-a')).toBe(true);
    expect(canClaimOwnerUpload('user-a', 'machine-b', 'user-b')).toBe(false);
  });

  test('declares the capability required by the new upload route', () => {
    expect(OWNER_BOUND_UPLOAD_CAPABILITY).toBe('owner_bound_upload_v1');
  });
});
