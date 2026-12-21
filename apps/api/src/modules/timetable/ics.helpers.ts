import { createHmac, timingSafeEqual } from 'node:crypto';
import { addDays, isoWeekday, shanghaiToday } from './timetable.date';
import { periodMap } from './timetable.mapper';
import {
  buildDaySlots,
  thisWeekRange,
  weekRangeOf,
  type ChangeRow,
  type PeriodRow,
  type SlotRow,
} from './timetable.week';

/**
 * RFC 5545 日历订阅（.ics）纯函数模块。
 *
 * 设计要点：
 * 1. 无库表迁移：使用 HMAC-SHA256 签名只读 token（`v1.<base64url(classCode)>.<sig>`），
 *    供苹果日历、Google Calendar、Outlook 等外部客户端直接订阅，无需登录 Cookie。
 * 2. 严格遵守 RFC 5545：CRLF 换行、75 字节行折叠、文本转义、`Asia/Shanghai` 时区标识。
 */

const TOKEN_VERSION = 'v1';

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function hmacSign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** 签发只读课表订阅 token */
export function signIcsToken(classCode: string, secret: string): string {
  const cleanCode = classCode.trim();
  const body = `${TOKEN_VERSION}.${toBase64Url(cleanCode)}`;
  const sig = hmacSign(body, secret);
  return `${body}.${sig}`;
}

/** 校验只读课表订阅 token；被篡改或格式异常返回 null */
export function verifyIcsToken(token: string | undefined | null, secret: string): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [ver, encodedCode, sig] = parts;
  if (ver !== TOKEN_VERSION || !encodedCode || !sig) return null;

  const body = `${ver}.${encodedCode}`;
  const expected = hmacSign(body, secret);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const decoded = Buffer.from(encodedCode, 'base64url').toString('utf8').trim();
    if (!decoded || decoded.length > 64 || !/^[A-Za-z0-9_-]+$/.test(decoded)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/** RFC 5545 TEXT 属性值转义 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** RFC 5545 75-octet 折行（按 UTF-8 字节长度切分，避免截断中文多字节字符） */
export function foldIcsLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > limit && current.length > 0) {
      out.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) out.push(current);
  return out.join('\r\n');
}

function formatIcsLocalDateTime(isoDate: string, hhmm: string): string {
  const datePart = isoDate.replace(/-/g, '');
  const timePart = hhmm.replace(/:/g, '').padEnd(6, '0').slice(0, 6);
  return `${datePart}T${timePart}`;
}

function formatUtcStamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`
  );
}

export interface BuildTimetableIcsInput {
  classCode: string;
  className?: string;
  termStart: string | null;
  periods: PeriodRow[];
  slots: SlotRow[];
  changes: ChangeRow[];
  weeksToExpand?: number;
  now?: Date;
}

/** 生成标准 RFC 5545 整学期/近期课表 .ics 文本 */
export function buildTimetableIcs(input: BuildTimetableIcsInput): string {
  const { classCode, className, termStart, periods, slots, changes } = input;
  const weeksToExpand = Math.max(1, Math.min(24, input.weeksToExpand ?? (termStart ? 20 : 4)));
  const stamp = formatUtcStamp(input.now ?? new Date());
  const pMap = periodMap(periods);
  const calTitle = className ? `${className} 课表` : `ClassPlus ${classCode} 课表`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OpenWTU//ClassPlus Timetable//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calTitle)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  const baseRange = termStart ? weekRangeOf(termStart, 1) : thisWeekRange(shanghaiToday());

  for (let w = 0; w < weeksToExpand; w += 1) {
    const weekNumber = termStart ? w + 1 : null;
    const weekStart = addDays(baseRange.start, w * 7);
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(weekStart, offset);
      const weekday = isoWeekday(date);
      const daySlots = buildDaySlots({ date, weekday, week: weekNumber, slots, changes });

      for (const item of daySlots) {
        if (item.cancelled) continue;
        const startP = pMap.get(item.startPeriod);
        const endP = pMap.get(item.endPeriod);
        const startTime = startP?.startTime ?? '08:00';
        const endTime = endP?.endTime ?? '09:40';

        const uidKey = `${classCode}-${date}-p${item.startPeriod}-${item.endPeriod}-${item.slotId ?? item.changeId ?? 'ev'}`;
        const summary = item.name;
        const descParts: string[] = [`第${item.startPeriod}-${item.endPeriod}节`];
        if (item.teacher) descParts.push(`教师：${item.teacher}`);
        if (item.note) descParts.push(`备注：${item.note}`);
        if (item.movedFrom) descParts.push('（调课移入）');
        if (item.change?.kind === 'add') descParts.push('（临时补课）');

        lines.push('BEGIN:VEVENT');
        lines.push(`UID:${uidKey}@classplus.openwtu`);
        lines.push(`DTSTAMP:${stamp}`);
        lines.push(`DTSTART;TZID=Asia/Shanghai:${formatIcsLocalDateTime(date, startTime)}`);
        lines.push(`DTEND;TZID=Asia/Shanghai:${formatIcsLocalDateTime(date, endTime)}`);
        lines.push(`SUMMARY:${escapeIcsText(summary)}`);
        if (item.location) {
          lines.push(`LOCATION:${escapeIcsText(item.location)}`);
        }
        lines.push(`DESCRIPTION:${escapeIcsText(descParts.join(' · '))}`);
        lines.push('BEGIN:VALARM');
        lines.push('TRIGGER:-PT15M');
        lines.push('ACTION:DISPLAY');
        lines.push(`DESCRIPTION:${escapeIcsText(`${summary} 将在 15 分钟后开始`)}`);
        lines.push('END:VALARM');
        lines.push('END:VEVENT');
      }
    }
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
