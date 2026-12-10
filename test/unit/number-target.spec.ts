import { modelNumberTargetSchema, projectSystemTargetSchema } from '../../shared/model-target';
import { readNumberTarget } from '../../client/src/pages/ModelSync/numberTarget';

const projectId = '11111111-1111-4111-8111-111111111111';
const systemId = '22222222-2222-4222-8222-222222222222';
const subsystemId = '33333333-3333-4333-8333-333333333333';
const projects = [{ id: projectId }];
const systems = [{ id: systemId, projectId }];
const subsystems = [{ id: subsystemId, systemId }];

function formValues(values: Record<string, string>): Pick<FormData, 'get'> {
  return { get: (name: string) => values[name] ?? null };
}

describe('number allocation target', () => {
  it('uses the visible form values even when React selection state was not restored', () => {
    const visible = formValues({ projectId, systemId, subsystemId });
    expect(readNumberTarget(visible, projects, systems, subsystems)).toEqual({
      projectId, systemId, subsystemId,
    });
  });

  it('rejects the exact incomplete allocation payload observed in production', () => {
    expect(modelNumberTargetSchema.safeParse({
      modelType: 'assembly', count: 10, requestKey: 'repro-missing-target',
    }).success).toBe(false);
    expect(() => readNumberTarget(formValues({}), projects, systems, subsystems))
      .toThrow('请完整选择');
  });

  it('accepts an explicitly selected system-level allocation', () => {
    expect(readNumberTarget(formValues({ projectId, systemId, subsystemId: '__system__' }),
      projects, systems, [])).toEqual({ projectId, systemId, subsystemId: '__system__' });
  });

  it('does not silently turn a missing subsystem into system level', () => {
    expect(() => readNumberTarget(formValues({ projectId, systemId }), projects, systems, []))
      .toThrow('请完整选择');
  });

  it('rejects a selected system belonging to a different project', () => {
    expect(() => readNumberTarget(formValues({ projectId, systemId, subsystemId }),
      projects, [{ id: systemId, projectId: subsystemId }], subsystems)).toThrow('配置已变化');
  });

  it('rejects a selected subsystem belonging to a different system', () => {
    expect(() => readNumberTarget(formValues({ projectId, systemId, subsystemId }),
      projects, systems, [{ id: subsystemId, systemId: projectId }])).toThrow('配置已变化');
  });

  it('rejects stale selections after configuration is disabled', () => {
    expect(() => readNumberTarget(formValues({ projectId, systemId, subsystemId }),
      [{ id: projectId, isActive: false }], systems, subsystems)).toThrow('配置已变化');
  });

  it('rejects invalid database IDs before any target lookup', () => {
    expect(projectSystemTargetSchema.safeParse({ projectId: undefined, systemId }).success).toBe(false);
    expect(projectSystemTargetSchema.safeParse({ projectId: '', systemId }).success).toBe(false);
    expect(projectSystemTargetSchema.safeParse({ projectId: 'broken', systemId }).success).toBe(false);
  });
});
