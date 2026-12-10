import { readFileSync } from 'fs';
import { join } from 'path';

describe('browser-to-local-Agent upload bridge', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

  it('dispatches the upload to localhost and returns completion through the logged-in API', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(client).toContain("localAgentRequest('/upload-task'");
    expect(client).toContain('modelSyncApi.completeLocalUpload(result.batchUid, completion)');
  });

  it('returns a local execution task without requiring a cloud heartbeat', () => {
    const service = read('server/modules/model-sync/model-sync.service.ts');
    const submitBody = service.slice(
      service.indexOf('async submitUpload'),
      service.indexOf('async agentStatus'),
    );
    expect(submitBody).toContain('localTask:');
    expect(submitBody).not.toContain('ownerAgentStatus');
  });

  it('keeps cloud polling disabled for installed Agents', () => {
    const agent = read('agent/unified_agent.py');
    expect(agent).toContain('"cloud_poll_enabled": False');
    expect(agent).toContain('if path == "/upload-task":');
    expect(agent).toContain('"browser_bridge_export_v1"');
    expect(agent).toContain('"/select-export-target"');
    expect(agent).toContain('"/export-model-folder"');
  });

  it('uses one readiness gate for both upload and download capabilities', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    const readiness = client.slice(
      client.indexOf('const hasRequiredAgentCapabilities'),
      client.indexOf('const loadCurrentAgentStatus'),
    );
    expect(readiness).toContain('status?.supportsBrowserBridgeUploads');
    expect(readiness).toContain('status?.supportsBrowserBridgeExport');
    expect(readiness).toContain('const isAgentReady');
    expect(client).not.toContain('if (!status.supportsBrowserBridgeExport)');
  });
});
