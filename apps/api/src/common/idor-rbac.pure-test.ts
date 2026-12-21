import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AuthContext } from '@classplus/shared';
import {
  assertAdmin,
  assertMember,
  assertOfficer,
  bigId,
  rankInClass,
  requireRank,
  resolveClassCode,
  visibleClassCodes,
} from './access';

function makeCtx(overrides?: Partial<AuthContext>): AuthContext {
  return {
    user: { id: '1', sno: '20260001', name: '测试同学' },
    platform: false,
    workspaces: [
      { id: '10', code: 'CLASS_A', slug: 'CLASS_A', name: '计科A班', role: 'class_officer' },
      { id: '11', code: 'CLASS_B', slug: 'CLASS_B', name: '计科B班', role: 'student' },
    ],
    ...overrides,
  } as AuthContext;
}

describe('cross-class IDOR & RBAC access guards', () => {
  it('prevents an officer in CLASS_A from escalating into CLASS_B or CLASS_C', () => {
    const ctx = makeCtx();

    // CLASS_A: officer allowed, admin denied
    assert.equal(rankInClass(ctx, 'CLASS_A'), 2);
    assert.doesNotThrow(() => assertOfficer('CLASS_A', ctx));
    assert.doesNotThrow(() => assertMember('CLASS_A', ctx));
    assert.throws(() => assertAdmin('CLASS_A', ctx));

    // CLASS_B: member allowed, officer denied (no cross-class privilege bleed!)
    assert.equal(rankInClass(ctx, 'CLASS_B'), 1);
    assert.doesNotThrow(() => assertMember('CLASS_B', ctx));
    assert.throws(() => assertOfficer('CLASS_B', ctx));
    assert.throws(() => requireRank(ctx, 'CLASS_B', 'class_officer'));

    // CLASS_C (foreign class): completely blocked
    assert.equal(rankInClass(ctx, 'CLASS_C'), 0);
    assert.throws(() => assertMember('CLASS_C', ctx));
    assert.throws(() => assertOfficer('CLASS_C', ctx));
    assert.throws(() => resolveClassCode(ctx, 'CLASS_C'));
    assert.throws(() => visibleClassCodes(ctx, 'CLASS_C'));
  });

  it('allows platform admin across classes while still rejecting invalid BigInt IDs', () => {
    const adminCtx = makeCtx({ platform: true });
    assert.equal(rankInClass(adminCtx, 'CLASS_Z'), 6);
    assert.doesNotThrow(() => assertOfficer('CLASS_Z', adminCtx));
    assert.doesNotThrow(() => assertAdmin('CLASS_Z', adminCtx));
    assert.equal(visibleClassCodes(adminCtx), null);

    // BigInt boundary & injection defense
    assert.equal(bigId('12345'), 12345n);
    assert.throws(() => bigId('0'));
    assert.throws(() => bigId('-1'));
    assert.throws(() => bigId('9223372036854775808'));
    assert.throws(() => bigId('123; DROP TABLE'));
  });
});
