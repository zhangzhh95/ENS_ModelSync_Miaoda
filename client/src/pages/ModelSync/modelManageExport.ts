import * as XLSX from 'xlsx';

export interface ExportTask {
  id: string;
  name: string;
  projectCode: string;
  projectName?: string;
  systemCode: string;
  subsystemCode: string;
}

export interface ExportModelNode {
  id: string;
  parentNodeId?: string | null;
  componentId: string;
  sortOrder?: number;
  modelNumber: string;
  description?: string;
  type?: string;
  status?: string;
  notes?: string;
  projectName?: string;
  systemName?: string;
  subsystemName?: string;
  systemStatus?: string;
  isMasterNode?: boolean;
}

export function orderedTaskNodes(
  nodes: ExportModelNode[],
  componentId: string,
  snapshot: Record<string, string[]> = {},
): Array<{ node: ExportModelNode; depth: number; outline: string }> {
  const source = nodes.filter((node) => node.componentId === componentId);
  const ids = new Set(source.map((node) => node.id));
  const groups = new Map<string, ExportModelNode[]>();
  source.forEach((node) => {
    const key = node.parentNodeId && ids.has(node.parentNodeId) ? node.parentNodeId : '__root__';
    const group = groups.get(key) || [];
    group.push(node);
    groups.set(key, group);
  });
  groups.forEach((group, key) => {
    const order = new Map((snapshot[key] || []).map((id, index) => [id, index]));
    group.sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER)
      - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
      || (a.sortOrder || 0) - (b.sortOrder || 0));
  });
  const result: Array<{ node: ExportModelNode; depth: number; outline: string }> = [];
  const visited = new Set<string>();
  const walk = (parent: string, depth: number, prefix: string) => {
    (groups.get(parent) || []).forEach((node, index) => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      const outline = prefix ? `${prefix}.${index + 1}` : String(index + 1);
      result.push({ node, depth, outline });
      walk(node.id, depth + 1, outline);
    });
  };
  walk('__root__', 0, '');
  if (visited.size !== source.length) throw new Error('任务块层级关系异常，请刷新后重试');
  return result;
}

export function taskExportFilename(task: ExportTask, date = new Date()): string {
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date).replace(/-/g, '');
  const base = `${task.projectName || task.projectCode}-${task.systemCode}${task.subsystemCode}-${task.name}_${stamp}`;
  return `${base.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/g, '')}.xlsx`;
}

export function createTaskWorkbook(task: ExportTask, nodes: ExportModelNode[], snapshot: Record<string, string[]>) {
  const ordered = orderedTaskNodes(nodes, task.id, snapshot);
  const headers = ['层级', '模型号', '描述（部件名称）', '类型', '状态', '备注', '项目', '系统', '子系统', '系统状态', '来源'];
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...ordered.map(({ node, outline }) => [
    outline, node.modelNumber, node.description || '', node.type || '', node.status || '', node.notes || '',
    node.projectName || '', node.systemName || '', node.subsystemName || '', node.systemStatus || '',
    node.isMasterNode ? '主记录' : '引用记录',
  ])]);
  sheet['!cols'] = [12, 32, 28, 18, 16, 24, 18, 18, 18, 14, 12].map((wch) => ({ wch }));
  sheet['!rows'] = [{}, ...ordered.map(({ depth }) => ({ level: Math.min(depth, 7) }))];
  sheet['!outline'] = { above: true, left: true };
  sheet['!autofilter'] = { ref: sheet['!ref'] || 'A1:K1' };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '模型号管理');
  return workbook;
}
