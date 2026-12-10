import type { ModelNumberTarget } from '../../../../shared/api.interface';
import { modelNumberTargetSchema } from '../../../../shared/model-target';

interface ConfigProject { id: string; isActive?: boolean }
interface ConfigSystem { id: string; projectId: string; isActive?: boolean }
interface ConfigSubsystem { id: string; systemId: string; isActive?: boolean }

export function readNumberTarget(
  values: Pick<FormData, 'get'>,
  projects: ConfigProject[],
  systems: ConfigSystem[],
  subsystems: ConfigSubsystem[],
): ModelNumberTarget {
  const result = modelNumberTargetSchema.safeParse({
    projectId: values.get('projectId'),
    systemId: values.get('systemId'),
    subsystemId: values.get('subsystemId'),
  });
  if (!result.success) throw new Error('请完整选择项目、系统和子系统后再生成模型号');
  const target: ModelNumberTarget = {
    projectId: String(result.data.projectId),
    systemId: String(result.data.systemId),
    subsystemId: String(result.data.subsystemId),
  };
  const project = projects.find((item) => item.id === target.projectId && item.isActive !== false);
  const system = systems.find((item) => item.id === target.systemId
    && item.projectId === target.projectId && item.isActive !== false);
  const subsystem = target.subsystemId === '__system__' || subsystems.some((item) =>
    item.id === target.subsystemId && item.systemId === target.systemId && item.isActive !== false);
  if (!project || !system || !subsystem) {
    throw new Error('所选项目、系统或子系统配置已变化，请刷新页面后重新选择');
  }
  return target;
}
