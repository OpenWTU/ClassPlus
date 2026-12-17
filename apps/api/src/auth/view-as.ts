import type { AuthContext, ExternalMemberRole, WorkspaceItem } from '@classplus/shared';
import { MANAGE_ROLES, VIEW_AS_ROLES, roleRank } from '@classplus/shared';

/**
 * 身份切换（降权预览）。
 *
 * 班委/班长需要一个「以同学身份看一遍」的能力：检查学生端到底看到了什么、
 * 按钮是不是该亮的亮、不该看到的有没有漏。没有这个，每次都得借别人账号。
 *
 * 安全边界：**只能降不能升**。
 *   · 目标角色的秩必须 ≤ 该工作区的真实角色秩
 *   · 越权请求直接忽略（不报错，避免探测）
 *   · `platform` 与 `grants` 一并按目标角色收敛，否则降成 guest 还能用平台权限
 *
 * 请求头：`X-View-As: <slug>:<role>`，例 `X-View-As: 20260001:student`
 * 不传或解析失败 = 用真实身份。
 */
export function applyViewAs(ctx: AuthContext, raw: string | undefined | null): AuthContext {
  if (!raw || typeof raw !== 'string') return ctx;

  const sep = raw.lastIndexOf(':');
  if (sep <= 0) return ctx;
  const slug = raw.slice(0, sep).trim();
  const rawRole = raw.slice(sep + 1).trim();
  if (!slug || !rawRole) return ctx;
  /**
   * 角色必须在白名单里。
   *
   * 原来只是 `as ExternalMemberRole` 的纯类型断言 —— 传 `foobar` 也能通过，
   * 结果一个非法值被塞进 `ctx.workspaces[i].role`，任何按原始值比较的判定
   * （`w.role === 'class_officer'`）都会得到意外结果。`VIEW_AS_ROLES`
   * 早就定义了却从没被引用过。
   */
  if (!(VIEW_AS_ROLES as readonly string[]).includes(rawRole)) return ctx;
  const role = rawRole as ExternalMemberRole;

  const target = ctx.workspaces.find((w) => w.slug === slug || w.code === slug);
  if (!target) return ctx;

  const realRole = (target.realRole ?? target.role) as ExternalMemberRole;
  // 只能降不能升；同级也不做无意义的替换
  if (roleRank(role) >= roleRank(realRole)) return ctx;

  const downgraded: WorkspaceItem = {
    ...target,
    role,
    canManage: MANAGE_ROLES.includes(role),
    canOfficer: roleRank(role) >= roleRank('class_officer'),
    realRole,
  };

  return {
    ...ctx,
    /**
     * 降权预览是**全局姿态**：只保留目标班。
     *
     * 其余工作区即使不参与 `@RequireRole` 判权，仍会被 service 层的
     * `ctx.workspaces` 遍历读取（如花名册、通知、签到范围、默认落点班级）。
     * 保留它们相当于在服务层留下一个真实的 platform_admin/cross_class_admin
     * 身份，使「以目标班学生视角查看」的请求仍能读到别的班。
     */
    workspaces: [downgraded],
    /**
     * 降权期间一律关掉平台标志。
     *
     * 各 service 的权限判断开头都是 `if (ctx.platform) return true` ——
     * 只要 platform 还在，降成「同学」照样能建活动、删活动、结算。
     * 平台管理员降权就是为了看真实的学生视角，这时候不该有后门。
     * 换工作区时前端会清掉 viewAs，所以不会影响其他班。
     */
    platform: false,
    // 跨域授权不属于「目标班目标角色」的预览身份，降权时一律不带
    grants: [],
    /**
     * 标记「这次请求处于降权态」。
     *
     * 守卫要靠它把角色判定**严格收敛到目标班**。少了这个标记，平台管理员
     * 降成访客时，`ctx.workspaces` 里其余班仍是 `platform_admin`(5)，
     * 全局取最大值照样通过所有 `@RequireRole('class_admin')` ——
     * 「降权预览」就成了纯摆设。
     */
    viewAsApplied: { slug: target.slug, role },
  } as AuthContext;
}
