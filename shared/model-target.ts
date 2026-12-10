import { z } from 'zod';

export const projectSystemTargetSchema = z.object({
  projectId: z.string().uuid('项目选择无效，请重新选择项目'),
  systemId: z.string().uuid('系统选择无效，请重新选择系统'),
});

export const modelNumberTargetSchema = projectSystemTargetSchema.extend({
  subsystemId: z.union([z.literal('__system__'), z.string().uuid()], {
    errorMap: () => ({ message: '请选择有效的子系统或系统级（000）' }),
  }),
});
