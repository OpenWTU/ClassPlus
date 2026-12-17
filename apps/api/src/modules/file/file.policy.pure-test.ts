/**
 * 文件权限算法的纯单测。
 *
 * 重点覆盖「降权预览（X-View-As）只能碰目标班」：
 * file 的多个写接口把 classCode 放在 body 里，守卫收不到，
 * 必须由 resolveAccess/accessRank 这一层兜住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthContext } from '@classplus/shared';
import { accessRank, normalizeRelPath, resolveAccess } from './file.policy';

/**
 * `buildContext` 会给平台/跨班授权用户的工作区写入 `platform_admin` 等角色，
 * 但 `WorkspaceItem.role` 的类型只声明了成员角色。这里忠实还原真实会话形状；
 * 不改共享类型，避免把本模块审查扩大成跨模块类型变更。
 */
const grantedRole = 'platform_admin' as unknown as AuthContext['workspaces'][number]['role'];

const ctx: AuthContext = {
  user: { id: '1', sno: 's1', name: '测试', status: 'active', mustChangePassword: false },
  workspaces: [
    {
      slug: 'A',
      code: 'A',
      name: 'A 班',
      role: 'student', // 平台管理员降权成同学后的目标班
      duty: null,
      canManage: false,
      canOfficer: false,
      realRole: grantedRole,
    },
    {
      slug: 'B',
      code: 'B',
      name: 'B 班',
      role: grantedRole,
      duty: null,
      canManage: true,
      canOfficer: true,
      realRole: grantedRole,
    },
  ],
  platform: false,
  grants: [],
  viewAsApplied: { slug: 'A', role: 'student' },
};

test('降权预览期间访问其他班直接拒绝', () => {
  assert.throws(
    () => resolveAccess(ctx, 'B', 'public', 'x.txt'),
    (err: unknown) => {
      const res = (err as { getResponse?: () => unknown }).getResponse?.() as { code?: string };
      return res?.code === 'view_as_scope';
    },
  );
});

test('accessRank 在降权预览下不认其他班的高角色', () => {
  assert.equal(accessRank(ctx, 'B'), 0);
  assert.equal(accessRank(ctx, 'A'), 1);
});

test('目标班的降权角色生效：同学不能写班务区', () => {
  const access = resolveAccess(ctx, 'A', 'admin', 'a.txt');
  assert.equal(access.canRead, true);
  assert.equal(access.canReadContent, false);
  assert.equal(access.canWrite, false);
});

test('路径归一化拒绝 .. 但允许普通中文路径', () => {
  assert.equal(normalizeRelPath('/班务/资料/a.txt'), '班务/资料/a.txt');
  assert.throws(
    () => normalizeRelPath('a/../b'),
    (err: unknown) => {
      const res = (err as { getResponse?: () => unknown }).getResponse?.() as { code?: string };
      return res?.code === 'bad_path';
    },
  );
});
