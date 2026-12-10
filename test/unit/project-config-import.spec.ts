import { enabledUploaderCandidates, filterSubsystemsBySystem, parseProjectConfigRows, splitUploaderNames } from '../../client/src/pages/ModelSync/projectConfigImport';

describe('project configuration import', () => {
  it('parses first-level and second-level uploader columns', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'prj01', '设计系统', 'dv', '结构子系统', '001', '张三、李四', '王五;赵六'],
    ]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.systems[0]).toEqual(expect.objectContaining({
      projectCode: 'PRJ01',
      code: 'DV',
      uploaderNames: ['张三', '李四'],
    }));
    expect(parsed.subsystems[0]).toEqual(expect.objectContaining({
      code: '001',
      uploaderNames: ['王五', '赵六'],
    }));
  });

  it('accepts a three-character mixed letter and number subsystem code', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '混合代号子系统', 'a01', '张三', '王五'],
    ]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.subsystems[0].code).toBe('A01');
  });

  it('accepts a four-character subsystem code', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '四位代号子系统', 'abcd', '张三', '王五'],
    ]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.subsystems[0].code).toBe('ABCD');
  });

  it('rejects subsystem codes that are not three or four letters or numbers', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '非法子系统', 'A-1', '张三', '王五'],
    ]);

    expect(parsed.errors).toContain('第2行：子系统代号必须为3或4位大写字母或数字组合');
  });

  it('keeps a repeated system uploader when following subsystem rows leave it blank', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构一', '001', '张三', '王五'],
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构二', '002', '', '李四'],
    ]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.systems[0].uploaderNames).toEqual(['张三']);
    expect(parsed.subsystems).toHaveLength(2);
  });

  it('rejects conflicting owner definitions for the same scope', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构一', '001', '张三', '王五'],
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构二', '002', '李四', '赵六'],
    ]);

    expect(parsed.errors).toContain('第3行：系统 PRJ01-DV 对应了不同的一级系统负责人');
  });

  it('rejects two codes for the same subsystem name in one import', () => {
    const parsed = parseProjectConfigRows([
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构一', '001', '', '王五'],
      ['示例项目', 'PRJ01', '设计系统', 'DV', '结构一', 'ABCD', '', '王五'],
    ]);

    expect(parsed.errors).toContain('第3行：同一系统内子系统名称「结构一」对应了不同代号「001」和「ABCD」');
  });

  it('supports all documented multi-user separators and removes duplicates', () => {
    expect(splitUploaderNames('张三，李四;王五；张三')).toEqual(['张三', '李四', '王五']);
  });

  it('shows only subsystems that belong to the selected first-level system', () => {
    const subsystems = [
      { id: 'sub-1', systemId: 'sys-1' },
      { id: 'sub-2', systemId: 'sys-2' },
      { id: 'sub-3', systemId: 'sys-1' },
    ];

    expect(filterSubsystemsBySystem(subsystems, 'sys-1').map((item) => item.id)).toEqual(['sub-1', 'sub-3']);
    expect(filterSubsystemsBySystem(subsystems, '')).toEqual([]);
  });

  it('offers every enabled application user as an uploader candidate', () => {
    const users = [
      { id: 'self', enabled: true, projectMember: true },
      { id: 'other', enabled: true, projectMember: false },
      { id: 'disabled', enabled: false, projectMember: true },
    ];

    expect(enabledUploaderCandidates(users).map((user) => user.id)).toEqual(['self', 'other']);
  });
});
