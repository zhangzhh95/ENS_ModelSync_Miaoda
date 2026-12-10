import { readFileSync } from 'fs';
import { resolve } from 'path';

const readSource = (relativePath: string) => readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('Agent authentication boundary', () => {
  it('requires Feishu login for the application UI and human APIs', () => {
    const view = readSource('server/modules/view/view.controller.ts');
    const humanApi = readSource('server/modules/model-sync/model-sync.controller.ts');
    expect(view).toMatch(/@Controller\(\)[\s\S]*?@NeedLogin\(\)[\s\S]*?export class ViewController/);
    expect(humanApi).toMatch(/@Controller\('api\/model-sync'\)[\s\S]*?@NeedLogin\(\)[\s\S]*?export class ModelSyncController/);
  });

  it('leaves only the Agent controller outside Feishu interactive login', () => {
    const agentApi = readSource('server/modules/model-sync/model-sync-agent.controller.ts');
    expect(agentApi).toContain("@Controller('api/model-sync/agent')");
    expect(agentApi).not.toContain('@NeedLogin');
    expect(agentApi).toContain('this.service.agentHeartbeat');
    expect(agentApi).toContain('this.service.agentClaim');
    expect(agentApi).toContain('this.service.agentComplete');
  });

  it('keeps Agent routes outside CSRF middleware coverage', () => {
    const appModule = readSource('server/app.module.ts');
    expect(appModule).toContain('csrfRoutes');
    expect(appModule).not.toContain('/api/model-sync/agent');
    expect(appModule).toContain('/api/model-sync/uploads/submit');
  });

  it('does not clear destination paths when Agent reports failed files', () => {
    const service = readSource('server/modules/model-sync/model-sync.service.ts');
    expect(service).toContain('expected_dest_path=COALESCE');
  });
});
