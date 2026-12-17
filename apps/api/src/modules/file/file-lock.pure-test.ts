import test from 'node:test';
import assert from 'node:assert/strict';
import { filePathLockKey, pathWithAncestors } from './file-lock';

test('DB 租约键无 NUL、定长且对三元组确定', () => {
  const key = filePathLockKey('classA', 'public', 'foo/bar.txt');
  assert.ok(!key.includes('\u0000'));
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, filePathLockKey('classA', 'public', 'foo/bar.txt'));
  assert.notEqual(key, filePathLockKey('classA', 'public', 'foo/bar.txt2'));
  assert.notEqual(key, filePathLockKey('classA', 'private', 'foo/bar.txt'));
  assert.notEqual(key, filePathLockKey('classB', 'public', 'foo/bar.txt'));
  // 分隔符拼接歧义也不能撞键
  assert.notEqual(
    filePathLockKey('a', 'b', 'c'),
    filePathLockKey('a', 'bc', ''),
  );
});

test('祖先链包含自身且从顶层到叶子', () => {
  assert.deepEqual(pathWithAncestors('a/b/c.txt'), ['a', 'a/b', 'a/b/c.txt']);
  assert.deepEqual(pathWithAncestors('/a//b/'), ['a', 'a/b']);
});
