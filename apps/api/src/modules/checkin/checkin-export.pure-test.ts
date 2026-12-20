/**
 * Excel 导出公式注入防护纯单测。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeExcelCell } from './checkin.export';

test('对以 = + - @ \\t \\r 开头的危险单元格前缀单引号转义', () => {
  assert.equal(sanitizeExcelCell('=CMD|\' /C calc\'!A0'), "'=CMD|' /C calc'!A0");
  assert.equal(sanitizeExcelCell('+1+1'), "'+1+1");
  assert.equal(sanitizeExcelCell('-2+3'), "'-2+3");
  assert.equal(sanitizeExcelCell('@SUM(1+1)'), "'@SUM(1+1)");
  assert.equal(sanitizeExcelCell('\t=1+1'), "'\t=1+1");
  assert.equal(sanitizeExcelCell('\r=1+1'), "'\r=1+1");
});

test('普通文本、学号、数字与空值原样保留', () => {
  assert.equal(sanitizeExcelCell('张三'), '张三');
  assert.equal(sanitizeExcelCell('2025010101'), '2025010101');
  assert.equal(sanitizeExcelCell(42), 42);
  assert.equal(sanitizeExcelCell(''), '');
  assert.equal(sanitizeExcelCell(null), '');
  assert.equal(sanitizeExcelCell(undefined), '');
});
