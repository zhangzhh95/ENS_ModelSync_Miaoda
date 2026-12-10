import { SUBSYSTEM_CODE_RE } from '../../../../shared/model-number';

export type BatchProject = {
  name: string;
  code: string;
  allowedExtensions: string[];
  row: number;
};

export type BatchSystem = {
  projectCode: string;
  name: string;
  code: string;
  row: number;
  uploaderNames?: string[];
};

export type BatchSubsystem = {
  projectCode: string;
  systemCode: string;
  name: string;
  code: string;
  row: number;
  uploaderNames?: string[];
};

export type ParsedProjectConfig = {
  projects: BatchProject[];
  systems: BatchSystem[];
  subsystems: BatchSubsystem[];
  errors: string[];
};

export function splitUploaderNames(value: unknown): string[] {
  return Array.from(new Set(
    String(value || '')
      .split(/[、,，;；\n]+/)
      .map((item) => item.trim())
      .filter(Boolean),
  ));
}

export function filterSubsystemsBySystem<T extends { systemId: string }>(subsystems: T[], systemId: string): T[] {
  if (!systemId) return [];
  return subsystems.filter((item) => item.systemId === systemId);
}

export function enabledUploaderCandidates<T extends { enabled?: boolean }>(users: T[]): T[] {
  return users.filter((user) => user.enabled !== false);
}

function sameNames(left?: string[], right?: string[]) {
  if (!left || !right) return true;
  return [...left].sort().join('\u0000') === [...right].sort().join('\u0000');
}

export function parseProjectConfigRows(rows: unknown[][]): ParsedProjectConfig {
  const projects = new Map<string, BatchProject>();
  const systems = new Map<string, BatchSystem>();
  const subsystems = new Map<string, BatchSubsystem>();
  const subsystemsByName = new Map<string, BatchSubsystem>();
  const errors: string[] = [];

  rows.forEach((rawRow, index) => {
    const row = Array.isArray(rawRow) ? rawRow : [];
    if (!row.some((cell) => String(cell || '').trim())) return;
    const rowNo = index + 2;
    const projectName = String(row[0] || '').trim();
    const projectCode = String(row[1] || '').trim().toUpperCase();
    const systemName = String(row[2] || '').trim();
    const systemCode = String(row[3] || '').trim().toUpperCase();
    const subsystemName = String(row[4] || '').trim();
    const subsystemCode = String(row[5] || '').trim().toUpperCase();
    const systemUploaders = splitUploaderNames(row[6]);
    const subsystemUploaders = splitUploaderNames(row[7]);

    if (projectName && projectCode) {
      if (!/^[A-Z0-9]+$/.test(projectCode)) {
        errors.push(`第${rowNo}行：项目代号只能包含大写字母和数字`);
      } else if (!projects.has(projectCode)) {
        projects.set(projectCode, { name: projectName, code: projectCode, allowedExtensions: ['.prt'], row: rowNo });
      } else if (projects.get(projectCode)?.name !== projectName) {
        errors.push(`第${rowNo}行：项目代号 ${projectCode} 在导入内容中对应了不同项目名称「${projects.get(projectCode)?.name}」和「${projectName}」`);
      }
    }

    if (systemUploaders.length && (!projectCode || !systemCode)) {
      errors.push(`第${rowNo}行：填写一级系统负责人时必须填写项目代号和系统代号`);
    }
    if (subsystemUploaders.length && (!projectCode || !systemCode || !subsystemCode)) {
      errors.push(`第${rowNo}行：填写二级系统负责人时必须填写项目、系统和子系统代号`);
    }

    if (projectCode && systemName && systemCode) {
      if (!/^[A-Z]{2}$/.test(systemCode)) {
        errors.push(`第${rowNo}行：系统代号必须为2位大写英文字母`);
      } else {
        const key = `${projectCode}-${systemCode}`;
        const existing = systems.get(key);
        const uploaderNames = systemUploaders.length ? systemUploaders : undefined;
        if (!existing) {
          systems.set(key, { projectCode, name: systemName, code: systemCode, row: rowNo, uploaderNames });
        } else {
          if (existing.name !== systemName) errors.push(`第${rowNo}行：系统 ${key} 对应了不同名称`);
          if (!sameNames(existing.uploaderNames, uploaderNames)) errors.push(`第${rowNo}行：系统 ${key} 对应了不同的一级系统负责人`);
          if (!existing.uploaderNames && uploaderNames) existing.uploaderNames = uploaderNames;
        }
      }
    }

    if (projectCode && systemCode && subsystemName && subsystemCode) {
      if (!SUBSYSTEM_CODE_RE.test(subsystemCode)) {
        errors.push(`第${rowNo}行：子系统代号必须为3或4位大写字母或数字组合`);
      } else {
        const key = `${projectCode}-${systemCode}-${subsystemCode}`;
        const nameKey = `${projectCode}-${systemCode}-${subsystemName}`;
        const existing = subsystems.get(key);
        const existingByName = subsystemsByName.get(nameKey);
        const uploaderNames = subsystemUploaders.length ? subsystemUploaders : undefined;
        if (existingByName && existingByName.code !== subsystemCode) {
          errors.push(`第${rowNo}行：同一系统内子系统名称「${subsystemName}」对应了不同代号「${existingByName.code}」和「${subsystemCode}」`);
        }
        if (!existing) {
          const item = { projectCode, systemCode, name: subsystemName, code: subsystemCode, row: rowNo, uploaderNames };
          subsystems.set(key, item);
          if (!existingByName) subsystemsByName.set(nameKey, item);
        } else {
          if (existing.name !== subsystemName) errors.push(`第${rowNo}行：子系统 ${key} 对应了不同名称`);
          if (!sameNames(existing.uploaderNames, uploaderNames)) errors.push(`第${rowNo}行：子系统 ${key} 对应了不同的二级系统负责人`);
          if (!existing.uploaderNames && uploaderNames) existing.uploaderNames = uploaderNames;
        }
      }
    }
  });

  return {
    projects: Array.from(projects.values()),
    systems: Array.from(systems.values()),
    subsystems: Array.from(subsystems.values()),
    errors,
  };
}
