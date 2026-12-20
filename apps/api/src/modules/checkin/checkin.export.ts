import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { formatDateTime, formatDateTimeSecond } from '../activity/activity.mapper';
import { directionLabel } from './checkin.mask';
import {
  METHOD_LABELS,
  type CheckinDetailRow,
  type CheckinListStats,
} from './checkin.presenter';

export interface CheckinExportRiskItem {
  personSno: string;
  personName: string;
  kindLabel: string;
  at: Date;
}

export interface CheckinExportInput {
  activityTitle: string;
  items: CheckinDetailRow[];
  stats: CheckinListStats;
  riskItems: CheckinExportRiskItem[];
}

export interface CheckinExportResult {
  buffer: Buffer;
  filename: string;
  sha256: string;
}

/**
 * 防 Excel 公式注入（CSV/XLSX Injection）。
 * 用户输入的姓名、备注若以 `=` / `+` / `-` / `@` / `\t` / `\r` 开头，
 * 在导出表格中前置单引号使其强制按纯文本渲染。
 */
export function sanitizeExcelCell(value: string | number | null | undefined): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return value;
  if (!value) return '';
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** 生成 4 Sheet 考勤工作簿（签到明细 / 未签到名单 / 统计 / 风险线索）并返回 Buffer 与 SHA-256 */
export async function buildCheckinExportXlsx(
  input: CheckinExportInput,
): Promise<CheckinExportResult> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ClassPlus';
  workbook.created = new Date();

  // 1) 签到明细
  const detailSheet = workbook.addWorksheet('签到明细', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  detailSheet.columns = [
    { header: '学号', key: 'sno', width: 18 },
    { header: '姓名', key: 'name', width: 14 },
    { header: '状态', key: 'status', width: 10 },
    { header: '方向', key: 'direction', width: 8 },
    { header: '签到时间', key: 'checkedAt', width: 22 },
    { header: '签退时间', key: 'checkedOutAt', width: 22 },
    { header: '签到方式', key: 'method', width: 12 },
    { header: '审批状态', key: 'review', width: 10 },
    { header: '审批人', key: 'reviewedBy', width: 14 },
    { header: '备注', key: 'remark', width: 28 },
    { header: '签到距围栏(m)', key: 'distM', width: 14 },
    { header: '签到精度(m)', key: 'accuracy', width: 13 },
    { header: 'IP 掩码', key: 'ip', width: 16 },
    { header: '签退方式', key: 'outMethod', width: 12 },
    { header: '签退距围栏(m)', key: 'outDistM', width: 14 },
    { header: '签退精度(m)', key: 'outAccuracy', width: 13 },
    { header: '签退代签人', key: 'outOperator', width: 14 },
    { header: '签退审批', key: 'outReview', width: 10 },
    { header: '签退备注', key: 'outRemark', width: 24 },
  ];
  for (const row of input.items) {
    detailSheet.addRow({
      sno: row.personSno,
      name: sanitizeExcelCell(row.name),
      status: row.statusLabel,
      direction: directionLabel(row.direction),
      checkedAt: formatDateTimeSecond(row.checkedAt),
      checkedOutAt: formatDateTimeSecond(row.checkedOutAt),
      method: row.method ? (METHOD_LABELS[row.method] ?? row.method) : '',
      review: row.reviewStatusLabel,
      reviewedBy: sanitizeExcelCell(row.reviewedBy),
      remark: sanitizeExcelCell(row.remark),
      distM: row.distM ?? '',
      accuracy: row.accuracy ?? '',
      ip: row.ipMasked ?? '',
      outMethod: row.outMethodLabel ?? '',
      outDistM: row.outDistM ?? '',
      outAccuracy: row.outAccuracy ?? '',
      outOperator: sanitizeExcelCell(row.outOperatorSno),
      outReview: row.outReviewStatusLabel ?? '',
      outRemark: sanitizeExcelCell(row.outRemark),
    });
  }
  detailSheet.getColumn('sno').numFmt = '@';

  // 2) 未签到名单（只列 status=absent；请假的人不算「未签到」）
  const absentSheet = workbook.addWorksheet('未签到名单', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  absentSheet.columns = [
    { header: '学号', key: 'sno', width: 18 },
    { header: '姓名', key: 'name', width: 14 },
    { header: '状态', key: 'status', width: 10 },
  ];
  for (const row of input.items) {
    if (row.status !== 'absent') continue;
    absentSheet.addRow({
      sno: row.personSno,
      name: sanitizeExcelCell(row.name),
      status: row.statusLabel,
    });
  }
  absentSheet.getColumn('sno').numFmt = '@';

  // 3) 统计
  const { stats } = input;
  const checkoutMissing = input.items.filter((row) => row.checkoutMissing).length;
  const rate = stats.total > 0 ? (stats.present + stats.late) / stats.total : 0;
  const statsSheet = workbook.addWorksheet('统计');
  statsSheet.columns = [
    { header: '指标', key: 'label', width: 16 },
    { header: '数值', key: 'value', width: 12 },
  ];
  const statsRows: [string, number | string][] = [
    ['应到', stats.total],
    ['实到', stats.present],
    ['迟到', stats.late],
    ['请假', stats.leave],
    ['待审', stats.pending],
    ['缺勤', stats.absent],
    ['未签退', checkoutMissing],
  ];
  for (const [label, value] of statsRows) statsSheet.addRow({ label, value });
  const rateRow = statsSheet.addRow({ label: '到场率', value: Math.round(rate * 10000) / 10000 });
  rateRow.getCell('value').numFmt = '0.0%';

  for (const sheet of [detailSheet, absentSheet, statsSheet]) {
    const header = sheet.getRow(1);
    header.font = { bold: true };
    header.alignment = { vertical: 'middle' };
  }

  // 4) 风险线索
  const riskSheet = workbook.addWorksheet('风险线索', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  riskSheet.columns = [
    { header: '学号', key: 'sno', width: 18 },
    { header: '姓名', key: 'name', width: 14 },
    { header: '类型', key: 'kind', width: 14 },
    { header: '时间', key: 'at', width: 22 },
  ];
  for (const item of input.riskItems) {
    riskSheet.addRow({
      sno: item.personSno,
      name: sanitizeExcelCell(item.personName),
      kind: item.kindLabel,
      at: formatDateTimeSecond(item.at),
    });
  }
  riskSheet.getColumn('sno').numFmt = '@';
  const riskHeader = riskSheet.getRow(1);
  riskHeader.font = { bold: true };
  riskHeader.alignment = { vertical: 'middle' };

  const buffer = Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  const safeTitle = input.activityTitle.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'activity';
  const stamp = formatDateTime(new Date()).replace(/[-: ]/g, '');
  return {
    buffer,
    filename: `${safeTitle}-签到明细-${stamp}.xlsx`,
    sha256,
  };
}
