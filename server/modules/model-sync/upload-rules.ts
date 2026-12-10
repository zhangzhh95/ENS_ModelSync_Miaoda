export type ManagedTransferAction = 'local_upload' | 'baseline_copy';
export type ManagedUploadClassification =
  | 'owner_local'
  | 'cross_missing_baseline'
  | 'cross_same_baseline'
  | 'cross_conflicting_baseline';

export function classifyManagedUpload(input: {
  crossSubsystem: boolean;
  localHash: string;
  baselineHash?: string | null;
  useBaseline?: boolean;
}): {
  classification: ManagedUploadClassification;
  transferAction: ManagedTransferAction;
  requiresMissingBaselineConfirmation: boolean;
  requiresBaselineChoice: boolean;
} {
  if (!input.crossSubsystem) {
    return {
      classification: 'owner_local',
      transferAction: 'local_upload',
      requiresMissingBaselineConfirmation: false,
      requiresBaselineChoice: false,
    };
  }
  const baselineHash = String(input.baselineHash || '').toLowerCase();
  if (!baselineHash) {
    return {
      classification: 'cross_missing_baseline',
      transferAction: 'local_upload',
      requiresMissingBaselineConfirmation: true,
      requiresBaselineChoice: false,
    };
  }
  if (String(input.localHash || '').toLowerCase() === baselineHash) {
    return {
      classification: 'cross_same_baseline',
      transferAction: 'baseline_copy',
      requiresMissingBaselineConfirmation: false,
      requiresBaselineChoice: false,
    };
  }
  return {
    classification: 'cross_conflicting_baseline',
    transferAction: input.useBaseline ? 'baseline_copy' : 'local_upload',
    requiresMissingBaselineConfirmation: false,
    requiresBaselineChoice: !input.useBaseline,
  };
}
