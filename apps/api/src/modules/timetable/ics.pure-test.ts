import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTimetableIcs,
  escapeIcsText,
  foldIcsLine,
  signIcsToken,
  verifyIcsToken,
} from './ics.helpers';
import type { ChangeRow, PeriodRow, SlotRow } from './timetable.week';

describe('timetable ICS helpers', () => {
  const secret = 'test-ics-hmac-secret-32bytes';

  it('signs and verifies classCode tokens and rejects tampering', () => {
    const token = signIcsToken('CS2401', secret);
    assert.equal(verifyIcsToken(token, secret), 'CS2401');

    // Tampered signature
    assert.equal(verifyIcsToken(`${token}x`, secret), null);
    // Wrong secret
    assert.equal(verifyIcsToken(token, 'other-secret'), null);
    // Tampered payload
    const parts = token.split('.');
    const forged = `${parts[0]}.${Buffer.from('CS2402').toString('base64url')}.${parts[2]}`;
    assert.equal(verifyIcsToken(forged, secret), null);
    // Empty / malformed
    assert.equal(verifyIcsToken('', secret), null);
    assert.equal(verifyIcsToken('v2.abc.def', secret), null);
  });

  it('escapes RFC 5545 text and folds lines over 75 octets', () => {
    assert.equal(escapeIcsText('高数, A;B\\C\n第二行'), '高数\\, A\\;B\\\\C\\n第二行');

    const longLine = `SUMMARY:${'高等数学分析与线性代数课程实验教学大纲讨论'.repeat(3)}`;
    const folded = foldIcsLine(longLine);
    const segments = folded.split('\r\n');
    assert.ok(segments.length > 1);
    for (const seg of segments) {
      assert.ok(Buffer.byteLength(seg, 'utf8') <= 75, `line exceeded 75 bytes: ${seg}`);
    }
  });

  it('builds valid VCALENDAR with parity filtering and schedule changes', () => {
    const periods: PeriodRow[] = [
      { period: 1, startTime: '08:00', endTime: '08:45' },
      { period: 2, startTime: '08:55', endTime: '09:40' },
      { period: 3, startTime: '10:00', endTime: '10:45' },
      { period: 4, startTime: '10:55', endTime: '11:40' },
    ];
    const slots: SlotRow[] = [
      {
        id: '101',
        weekday: 1,
        startPeriod: 1,
        endPeriod: 2,
        weekStart: 1,
        weekEnd: 2,
        weekParity: 'odd',
        name: '高等数学',
        teacher: '王教授',
        location: '教三-201',
        fenceLat: null,
        fenceLng: null,
        fenceRadius: null,
        color: null,
        note: null,
      },
    ];
    const changes: ChangeRow[] = [
      {
        id: '501',
        slotId: null,
        date: '2026-09-02',
        kind: 'add',
        payload: {
          startPeriod: 3,
          endPeriod: 4,
          name: '新生班会',
          location: '大礼堂',
          reason: '开学安排',
        },
      },
    ];

    const ics = buildTimetableIcs({
      classCode: 'CS2401',
      className: '计科2401',
      termStart: '2026-08-31',
      periods,
      slots,
      changes,
      weeksToExpand: 2,
      now: new Date('2026-08-30T00:00:00Z'),
    });

    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
    assert.ok(ics.includes('SUMMARY:高等数学'));
    assert.ok(ics.includes('DTSTART;TZID=Asia/Shanghai:20260831T080000'));
    assert.ok(ics.includes('DTEND;TZID=Asia/Shanghai:20260831T094000'));
    assert.ok(ics.includes('LOCATION:教三-201'));
    // Week 2 (2026-09-07) is even, so odd-only 高等数学 must NOT appear on 20260907
    assert.ok(!ics.includes('DTSTART;TZID=Asia/Shanghai:20260907T080000'));
    // Ad-hoc added class on 2026-09-02 appears
    assert.ok(ics.includes('SUMMARY:新生班会'));
    assert.ok(ics.includes('DTSTART;TZID=Asia/Shanghai:20260902T100000'));
  });
});
