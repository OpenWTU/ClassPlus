import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildLockKey, DistributedLockService } from './distributed-lock';

describe('DistributedLockService', () => {
  it('normalizes lock keys safely', () => {
    assert.equal(buildLockKey('cron:activity-sweep'), 'cp:lock:cron:activity-sweep');
    assert.equal(buildLockKey('  bad key/1  '), 'cp:lock:bad_key_1');
  });

  it('prevents concurrent local re-entrancy when running without Redis/Prisma', async () => {
    const svc = new DistributedLockService();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = svc.runExclusive('job-a', 5_000, async () => {
      await gate;
      return 'ok';
    });

    const second = await svc.runExclusive('job-a', 5_000, async () => 'should-not-run');
    assert.equal(second.acquired, false);
    assert.equal(second.result, undefined);

    releaseFirst();
    const firstResult = await first;
    assert.equal(firstResult.acquired, true);
    assert.equal(firstResult.result, 'ok');
  });

  it('uses Redis lock when RedisService is enabled', async () => {
    const calls: string[] = [];
    const fakeRedis = {
      enabled: true,
      async acquireLock(key: string) {
        calls.push(`acquire:${key}`);
        return true;
      },
      async releaseLock(key: string) {
        calls.push(`release:${key}`);
      },
    } as never;

    const svc = new DistributedLockService(fakeRedis);
    const out = await svc.runExclusive('cron:test', 10_000, async () => 42);
    assert.equal(out.acquired, true);
    assert.equal(out.result, 42);
    assert.deepEqual(calls, ['acquire:cp:lock:cron:test', 'release:cp:lock:cron:test']);
  });
});
