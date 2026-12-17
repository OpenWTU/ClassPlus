import { z } from 'zod';

/**
 * 前端本地校验 schema
 * ---------------------------------------------------------------------------
 * `@classplus/shared` 目前以 CommonJS 产物发布，浏览器端 **只适合 `import type`**
 * （类型），运行时的 zod schema 请在这里维护一份前端副本，规则与
 * `packages/shared/src/index.ts` 保持一致。
 * 业务 agent 新增校验时，往这个文件追加即可，不要 import shared 的运行时值。
 */

/** 学号：2–32 位字母数字（与 shared 的 SNO_RE 一致） */
export const SNO_RE = /^[A-Za-z0-9]{2,32}$/;

export const loginFormSchema = z.object({
  sno: z
    .string()
    .trim()
    .min(1, '请输入学号')
    .regex(SNO_RE, '学号格式不正确（2–32 位字母或数字）'),
  password: z.string().min(6, '密码至少 6 位').max(128, '密码过长'),
});
export type LoginFormValues = z.infer<typeof loginFormSchema>;

export const changePasswordFormSchema = z
  .object({
    oldPassword: z.string().min(6, '原密码至少 6 位').max(128),
    newPassword: z.string().min(8, '新密码至少 8 位').max(128),
    confirmPassword: z.string().min(8, '请再次输入新密码').max(128),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    path: ['confirmPassword'],
    message: '两次输入的新密码不一致',
  })
  .refine((v) => v.newPassword !== v.oldPassword, {
    path: ['newPassword'],
    message: '新密码不能与原密码相同',
  });
export type ChangePasswordFormValues = z.infer<typeof changePasswordFormSchema>;

/** 把 zod 的 issue 列表摊平成 { 字段名: 首条错误 } */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_';
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}
