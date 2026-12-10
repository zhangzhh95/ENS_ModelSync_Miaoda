import { readFileSync } from 'fs';
import { join } from 'path';

describe('upload versions and record details', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

  it('keeps top model empty when the user does not select one', () => {
    const service = read('server/modules/model-sync/model-sync.service.ts');
    expect(service).toContain("const selectedTopModelName = String(body.topModelName || '').trim().slice(0, 512)");
    expect(service).not.toContain('const inferredTopModelName');
  });

  it('maps upload sequence versions to the requested display format', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(client).toContain('Math.floor((sequence - 1) / 10) + 1');
    expect(client).toContain('(sequence - 1) % 10');
    expect(client).toContain('<th>版本号</th>');
  });

  it('filters upload details by batch and keeps the export entry in upload panel', () => {
    const service = read('server/modules/model-sync/model-sync.service.ts');
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(service).toContain('ub.batch_uid=${batchUid}');
    expect(client).toContain('modelSyncApi.uploadFileHistory({ batchUid: row.batchUid, limit: 5000 })');
    expect(client).toContain('<Download size={16} />模型下载');
    expect(client).toContain("label: '模型上传/下载'");
    expect(client).toContain("localAgentRequest('/select-export-target'");
    expect(client).toContain("localAgentRequest('/export-model-folder'");
    expect(client).not.toContain('openAgentProtocol(result.wakeUrl)');
  });
});
