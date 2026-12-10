import { AGENT_LAST_ACTION_MAX_LENGTH, normalizeAgentLastAction } from '../../server/modules/model-sync/agent-heartbeat';

describe('Agent heartbeat metadata', () => {
  it('compacts the legacy verbose format without losing capabilities', () => {
    const value = normalizeAgentLastAction(
      'local_e2e_ready;version=2026.07.23-owner-bound.1;capabilities=model_folder_export,project_config_export,upload_rules_v2,owner_bound_upload_v1',
    );

    expect(value.length).toBeLessThanOrEqual(AGENT_LAST_ACTION_MAX_LENGTH);
    expect(value).toContain('upload_rules_v2');
    expect(value).toContain('owner_bound_upload_v1');
    expect(value).toContain('model_folder_export');
    expect(value).toContain('project_config_export');
  });

  it('leaves already compatible values unchanged', () => {
    expect(normalizeAgentLastAction('idle')).toBe('idle');
  });
});
