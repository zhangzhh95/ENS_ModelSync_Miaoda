import * as XLSX from 'xlsx';
import { createTaskWorkbook, orderedTaskNodes, taskExportFilename } from '../../client/src/pages/ModelSync/modelManageExport';
import { dragScrollSpeed } from '../../client/src/pages/ModelSync/useDragAutoScroll';

describe('task block spreadsheet export', () => {
  const task = { id: 'task', name: '机架', projectCode: 'HB', projectName: 'HH170', systemCode: 'HM', subsystemCode: 'PFC' };
  const nodes = [
    { id: 'child', componentId: 'task', parentNodeId: 'parent', modelNumber: 'P0002', sortOrder: 10, isMasterNode: false },
    { id: 'other', componentId: 'task', parentNodeId: null, modelNumber: 'P0003', sortOrder: 20, isMasterNode: true },
    { id: 'parent', componentId: 'task', parentNodeId: null, modelNumber: 'P0001', sortOrder: 10, isMasterNode: true },
    { id: 'external', componentId: 'another-task', modelNumber: 'P9999' },
  ];

  it('exports every descendant in hierarchy order without depending on expansion state', () => {
    const rows = orderedTaskNodes(nodes, task.id);
    expect(rows.map((item) => [item.node.id, item.outline, item.depth])).toEqual([
      ['parent', '1', 0], ['child', '1.1', 1], ['other', '2', 0],
    ]);
  });

  it('honors sibling snapshots without mixing levels', () => {
    expect(orderedTaskNodes(nodes, task.id, { __root__: ['other', 'parent'] })
      .map((item) => item.node.id)).toEqual(['other', 'parent', 'child']);
  });

  it('writes a readable xlsx with complete values and Excel outline levels', () => {
    const workbook = createTaskWorkbook(task, nodes, {});
    const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const reread = XLSX.read(bytes, { type: 'buffer', cellStyles: true });
    const sheet = reread.Sheets['模型号管理'];
    const rows: string[][] = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    expect(rows).toHaveLength(4);
    expect(rows[2][0]).toBe('1.1');
    expect(rows[2][1]).toBe('P0002');
    expect(rows[2][10]).toBe('引用记录');
    expect(sheet['!rows']?.[2]?.level).toBe(1);
  });

  it('uses the requested filename and the Shanghai calendar date', () => {
    expect(taskExportFilename(task, new Date('2026-10-20T17:00:00Z')))
      .toBe('HH170-HMPFC-机架_20261021.xlsx');
    expect(taskExportFilename({ ...task, name: 'A/B:*?' }, new Date('2026-10-21T01:00:00Z')))
      .toBe('HH170-HMPFC-A_B____20261021.xlsx');
  });

  it('exports headers for an empty task and rejects cyclic node data', () => {
    const empty = createTaskWorkbook(task, [], {});
    expect(XLSX.utils.sheet_to_json(empty.Sheets['模型号管理'], { header: 1 })).toHaveLength(1);
    expect(() => orderedTaskNodes([
      { id: 'a', componentId: 'task', parentNodeId: 'b', modelNumber: 'A' },
      { id: 'b', componentId: 'task', parentNodeId: 'a', modelNumber: 'B' },
    ], task.id)).toThrow('层级关系异常');
  });
});

describe('tree drag edge scrolling', () => {
  it('scrolls toward off-screen rows and stops scrolling in the center', () => {
    expect(dragScrollSpeed(200, 200, 800)).toBe(-24);
    expect(dragScrollSpeed(800, 200, 800)).toBe(24);
    expect(dragScrollSpeed(500, 200, 800)).toBe(0);
    expect(dragScrollSpeed(0, 200, 800)).toBe(-24);
    expect(dragScrollSpeed(900, 200, 800)).toBe(24);
  });

  it('slows smoothly away from edges and handles a short viewport', () => {
    expect(dragScrollSpeed(232, 200, 800)).toBe(-12);
    expect(dragScrollSpeed(768, 200, 800)).toBe(12);
    expect(dragScrollSpeed(25, 0, 60)).toBe(0);
    expect(dragScrollSpeed(10, 20, 20)).toBe(0);
  });
});
