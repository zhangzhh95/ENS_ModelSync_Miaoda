import { classifyManagedUpload } from '../../server/modules/model-sync/upload-rules';

describe('classifyManagedUpload', () => {
  const localHash = 'a'.repeat(64);
  const baselineHash = 'b'.repeat(64);

  it('keeps owner-scope uploads on the local source path', () => {
    expect(classifyManagedUpload({ crossSubsystem: false, localHash, baselineHash })).toEqual(expect.objectContaining({
      classification: 'owner_local',
      transferAction: 'local_upload',
      requiresBaselineChoice: false,
    }));
  });

  it('requires confirmation for a cross-subsystem model without a baseline', () => {
    expect(classifyManagedUpload({ crossSubsystem: true, localHash })).toEqual(expect.objectContaining({
      classification: 'cross_missing_baseline',
      transferAction: 'local_upload',
      requiresMissingBaselineConfirmation: true,
    }));
  });

  it('reuses the baseline when hashes match', () => {
    expect(classifyManagedUpload({ crossSubsystem: true, localHash, baselineHash: localHash })).toEqual(expect.objectContaining({
      classification: 'cross_same_baseline',
      transferAction: 'baseline_copy',
      requiresBaselineChoice: false,
    }));
  });

  it('does not accept a conflicting local file without selecting the baseline', () => {
    expect(classifyManagedUpload({ crossSubsystem: true, localHash, baselineHash })).toEqual(expect.objectContaining({
      classification: 'cross_conflicting_baseline',
      transferAction: 'local_upload',
      requiresBaselineChoice: true,
    }));
  });

  it('uses the existing baseline after an explicit conflict decision', () => {
    expect(classifyManagedUpload({ crossSubsystem: true, localHash, baselineHash, useBaseline: true })).toEqual(expect.objectContaining({
      classification: 'cross_conflicting_baseline',
      transferAction: 'baseline_copy',
      requiresBaselineChoice: false,
    }));
  });
});
