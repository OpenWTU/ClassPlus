/**
 * 鉴权/身份纯函数回归（无数据库）：
 *  - bigId 的 BIGINT 上界与 0 拒绝
 *  - View-As 降权后只保留目标班、关闭平台标志、清空授权
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bigId } from '../common/access';
import { applyViewAs } from './view-as';
import { REUSE_GRACE_MS, isRecentRotationGrace, shouldRevokeFamilyOnReplay } from './token.policy';
import type { AuthContext, WorkspaceItem } from '@classplus/shared';

test('bigId 接受合法 int64 上界并拒绝 0 / 越界 / 非数字', () => {
  assert.equal(bigId('9223372036854775807'), 9223372036854775807n);
  assert.equal(bigId('1'), 1n);
  assert.throws(() => bigId('0'), /不合法/);
  assert.throws(() => bigId('9223372036854775808'), /不合法/);
  assert.throws(() => bigId('9999999999999999999'), /不合法/);
  assert.throws(() => bigId('abc'), /不合法/);
  assert.throws(() => bigId(''), /不合法/);
});

function workspace(slug: string, role: string, realRole?: string): WorkspaceItem {
  return {
    slug,
    name: slug,
    code: slug,
    role,
    duty: null,
    canManage: role === 'class_admin',
    canOfficer: role === 'class_admin' || role === 'class_officer',
    ...(realRole ? { realRole } : {}),
  } as WorkspaceItem;
}

test('View-As 降权：只保留目标班、platform=false、grants 清空', () => {
  const ctx = {
    user: { id: '1', sno: 's', name: 'n', status: 'active', mustChangePassword: false },
    workspaces: [
      workspace('A', 'class_admin'),
      workspace('B', 'platform_admin'),
    ],
    platform: true,
    grants: [{ role: 'platform_admin', scopeType: 'global', scopeId: '*' }],
  } as AuthContext;
  const out = applyViewAs(ctx, 'A:student');
  assert.equal(out.viewAsApplied?.slug, 'A');
  assert.deepEqual(out.workspaces.map((w) => w.slug), ['A']);
  assert.equal(out.workspaces[0].role, 'student');
  assert.equal(out.platform, false);
  assert.equal(out.grants.length, 0);
});

test('View-As 不能提权、非法角色/未知班直接忽略', () => {
  const ctx = {
    user: { id: '1', sno: 's', name: 'n', status: 'active', mustChangePassword: false },
    workspaces: [workspace('A', 'class_officer')],
    platform: false,
    grants: [],
  } as AuthContext;
  assert.equal(applyViewAs(ctx, 'A:class_admin'), ctx);
  assert.equal(applyViewAs(ctx, 'A:foobar'), ctx);
  assert.equal(applyViewAs(ctx, 'NOPE:student'), ctx);
  assert.equal(applyViewAs(ctx, undefined), ctx);
});


test('refresh 重放宽限期：刚轮换 10s 内只拒绝，不吊销家族', () => {
  const now = 1_800_000_000_000;
  const recent = new Date(now - 2_000);
  const old = new Date(now - REUSE_GRACE_MS - 1);
  assert.equal(isRecentRotationGrace(recent, 'rotated', now), true);
  assert.equal(isRecentRotationGrace(recent, 'logout', now), false);
  assert.equal(isRecentRotationGrace(old, 'rotated', now), false);
  assert.equal(isRecentRotationGrace(null, 'rotated', now), false);
  // 仅超过宽限期的 rotated 重放才触发家族吊销；logout/revoke_all 不牵连
  assert.equal(shouldRevokeFamilyOnReplay(old, 'rotated', now), true);
  assert.equal(shouldRevokeFamilyOnReplay(recent, 'rotated', now), false);
  assert.equal(shouldRevokeFamilyOnReplay(old, 'logout', now), false);
  assert.equal(shouldRevokeFamilyOnReplay(old, 'revoke_all', now), false);
});
