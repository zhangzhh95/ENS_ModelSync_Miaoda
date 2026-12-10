/* 前后端共享的类型写在这里 */
export interface ModelNumberTarget {
  projectId: string;
  systemId: string;
  subsystemId: string;
}

export interface AllocateModelNumbersRequest extends ModelNumberTarget {
  modelType: 'part' | 'assembly' | 'trial';
  count: number;
  requestKey: string;
}

export interface DeleteModelManageTaskResult {
  ok: true;
  deletedComponentIds: string[];
  deletedNodes: number;
}
