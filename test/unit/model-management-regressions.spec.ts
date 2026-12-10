import { readFileSync } from 'fs';
import { join } from 'path';

describe('model management regressions', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

  it('releases a deleted allocated model number back to the candidate pool', () => {
    const service = read('server/modules/model-sync/model-sync.service.ts');
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(service).toContain('releasedCandidate: releasedCandidate');
    expect(client).toContain('result?.releasedCandidate');
    expect(client).toContain('newCandidates: [result.releasedCandidate, ...withoutReleased]');
  });

  it('deduplicates candidate values and uses functional checkbox updates', () => {
    const service = read('server/modules/model-sync/model-sync.service.ts');
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(service).toContain('new Map(candidates.map((item) => [String(item.modelNumber), item]))');
    expect(client).toContain('const rawAddOptions');
    expect(client).toContain('rawAddOptions.map((item: any) => [String(addMode ===');
    expect(client).toContain('setSelectedNewNumbers(update)');
    expect(client).toContain('setSelectedMasterIds(update)');
  });

  it('sorts add candidates by model number and filters references by project and subsystem', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(client).toContain("String(left.modelNumber).localeCompare(String(right.modelNumber)");
    expect(client).toContain("const [referenceProject, setReferenceProject] = useState('')");
    expect(client).toContain("const [referenceSubsystem, setReferenceSubsystem] = useState('')");
    expect(client).toContain("String(item.projectCode || item.project) === referenceProject");
    expect(client).toContain("String(item.subsystemCode || item.subsystem) === referenceSubsystem");
  });

  it('defaults reference filters to the selected task scope', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(client).toContain("setReferenceProject(String(selectedTask?.projectCode || selectedTask?.projectName || ''))");
    expect(client).toContain("setReferenceSubsystem(String(selectedTask?.subsystemCode || selectedTask?.subsystemName || ''))");
    expect(client).toContain('projectCode: selectedTask.projectCode');
    expect(client).toContain('subsystemCode: selectedTask.subsystemCode');
  });

  it('preserves visible sibling order when moving model management nodes', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    const service = read('server/modules/model-sync/model-sync.service.ts');
    expect(client).not.toContain('setSortSnapshot({});');
    expect(client).toContain('moveSortSnapshot(sortSnapshot, nodeIds, movePlan.targetGroupKey, movePlan.siblingOrder)');
    expect(client).toContain('siblingOrder: movePlan.siblingOrder');
    expect(service).toContain('const requestedSiblingOrder = Array.isArray(body.siblingOrder)');
    expect(service).toContain("throw new BadRequestException('目标同级顺序与当前记录不一致，请刷新后重试')");
  });

  it('closes every application dialog through the shared Escape handler', () => {
    const client = read('client/src/pages/ModelSync/ModelSyncApp.tsx');
    expect(client).toContain('function useEscapeClose');
    expect(client).toContain("if (event.key !== 'Escape') return");
    expect(client).toContain('event.stopImmediatePropagation()');
    expect((client.match(/useEscapeClose\(/g) || []).length).toBe(6);
  });
});
