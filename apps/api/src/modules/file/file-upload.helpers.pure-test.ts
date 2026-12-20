/**
 * 文件分片上传纯辅助函数单测：文档类型识别、分片计数与非法序号拦截。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkCountOf, chunkPathOf, isDocumentLike } from './file-upload.helpers';

test('isDocumentLike 准确识别常见文档扩展名并忽略大小写', () => {
  assert.equal(isDocumentLike('报告.DOCX'), true);
  assert.equal(isDocumentLike('成绩表.xlsx'), true);
  assert.equal(isDocumentLike('讲义.pdf'), true);
  assert.equal(isDocumentLike('README.md'), true);
  assert.equal(isDocumentLike('photo.png'), false);
  assert.equal(isDocumentLike('archive.zip'), false);
  assert.equal(isDocumentLike('noext'), false);
});

test('chunkCountOf 至少返回 1 且正确向上取整', () => {
  assert.equal(chunkCountOf(0, 1024), 1);
  assert.equal(chunkCountOf(1, 1024), 1);
  assert.equal(chunkCountOf(1024, 1024), 1);
  assert.equal(chunkCountOf(1025, 1024), 2);
});

test('chunkPathOf 拒绝负数或非整数分片序号', () => {
  assert.throws(() => chunkPathOf('abcdef1234567890', -1));
  assert.throws(() => chunkPathOf('abcdef1234567890', 1.5));
  assert.throws(() => chunkPathOf('abcdef1234567890', Number.NaN));
});
