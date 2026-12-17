import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { StorageService } from './storage.service';

const ENV_KEYS = [
  'MINIO_ENDPOINT',
  'MINIO_PORT',
  'MINIO_USE_SSL',
  'MINIO_ACCESS_KEY',
  'MINIO_SECRET_KEY',
  'MINIO_BUCKET',
  'STORAGE_DIR',
  'STORAGE_SECRET',
  'JWT_SECRET',
] as const;

function withEnv<T>(overrides: Partial<Record<(typeof ENV_KEYS)[number], string>>, fn: () => T): T {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const key of ENV_KEYS) {
    if (overrides[key] !== undefined) process.env[key] = overrides[key];
    else delete process.env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

const codeOf = (err: unknown) => (err as { getResponse?: () => { code?: string } }).getResponse?.().code;

test('非本地模式下拒绝使用空密钥伪造 /files/raw 本地签名', () => {
  withEnv({}, () => {
    const storage = new StorageService();
    assert.equal(storage.mode, 'off');
    const exp = Math.floor(Date.now() / 1000) + 60;
    const key = '/etc/passwd';
    const sig = createHmac('sha256', '').update(`${key}\n${exp}\n0\n\n`).digest('base64url');
    assert.throws(
      () => storage.verifyLocal(key, String(exp), sig, false, '', ''),
      (err: unknown) => codeOf(err) === 'storage_mode_mismatch',
    );
  });
});

test('本地模式签名后的 key 仍不能穿越存储根目录', () => {
  withEnv({ STORAGE_DIR: '/tmp/classplus-storage-test', STORAGE_SECRET: 'test-secret' }, () => {
    const storage = new StorageService();
    assert.equal(storage.mode, 'local');
    const exp = Math.floor(Date.now() / 1000) + 60;
    const key = '../../etc/passwd';
    const sig = storage.signLocal(key, exp, false, '', '');
    assert.throws(
      () => storage.verifyLocal(key, String(exp), sig, false, '', ''),
      (err: unknown) => codeOf(err) === 'storage_bad_key',
    );
  });
});
