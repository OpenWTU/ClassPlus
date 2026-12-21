import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildClassDigest } from './digest.helpers';

describe('overview digest helpers', () => {
  it('computes attendance rate, alerts, score rankings, and daily trend accurately', () => {
    const windowStart = new Date('2026-10-01T00:00:00Z');
    const windowEnd = new Date('2026-10-08T00:00:00Z');
    const result = buildClassDigest({
      classCode: 'CS2401',
      days: 7,
      windowStart,
      windowEnd,
      roster: [
        { sno: '1001', name: '张三' },
        { sno: '1002', name: '李四' },
        { sno: '1003', name: '王五' },
      ],
      activities: [
        { id: '1', startAt: new Date('2026-10-02T01:00:00Z'), checkinEnabled: true, status: 'closed' },
        { id: '2', startAt: new Date('2026-10-05T01:00:00Z'), checkinEnabled: true, status: 'open' },
        { id: '3', startAt: new Date('2026-10-06T01:00:00Z'), checkinEnabled: true, status: 'draft' },
      ],
      records: [
        { activityId: '1', personSno: '1001', status: 'present', reviewStatus: 'approved' },
        { activityId: '1', personSno: '1002', status: 'late', reviewStatus: 'approved' },
        { activityId: '1', personSno: '1003', status: 'leave', reviewStatus: 'approved' },
        { activityId: '2', personSno: '1001', status: 'present', reviewStatus: 'approved' },
        { activityId: '2', personSno: '1002', status: 'present', reviewStatus: 'pending' },
      ],
      scores: [
        { personSno: '1001', delta: 10 },
        { personSno: '1001', delta: 5 },
        { personSno: '1002', delta: -5 },
        { personSno: '1003', delta: 2 },
      ],
      risks: [{ createdAt: new Date('2026-10-05T02:00:00Z') }],
    });

    // Draft activity #3 excluded -> 2 counted activities × 3 members = 6 due
    assert.equal(result.activitiesCount, 2);
    assert.equal(result.dueTotal, 6);
    // Approved present/late: 1001(2) + 1002(1) = 3; pending on act 2 ignored
    assert.equal(result.checkedTotal, 3);
    assert.equal(result.attendanceRate, 0.5);
    assert.equal(result.lateCount, 1);
    assert.equal(result.leaveCount, 1);
    assert.equal(result.absentCount, 2);
    assert.equal(result.riskCount, 1);

    // Alerts: 1003 (0/2 = 0%) and 1002 (1/2 = 50%); 1001 (2/2 = 100%) not alerted
    assert.equal(result.lowAttendanceAlerts.length, 2);
    assert.equal(result.lowAttendanceAlerts[0].sno, '1003');
    assert.equal(result.lowAttendanceAlerts[1].sno, '1002');

    // Score aggregates
    assert.equal(result.scoreDeltaNet, 12);
    assert.equal(result.scorePositiveTotal, 17);
    assert.equal(result.scoreNegativeTotal, -5);
    assert.deepEqual(result.topScoreEarners, [
      { sno: '1001', name: '张三', delta: 15 },
      { sno: '1003', name: '王五', delta: 2 },
    ]);

    // Daily trend
    assert.equal(result.dailyTrend.length, 2);
    assert.equal(result.dailyTrend[0].date, '2026-10-02');
    assert.equal(result.dailyTrend[0].checked, 2);
    assert.equal(result.dailyTrend[1].date, '2026-10-05');
    assert.equal(result.dailyTrend[1].risks, 1);
  });

  it('handles empty windows gracefully without NaN', () => {
    const result = buildClassDigest({
      classCode: 'CS2401',
      days: 30,
      windowStart: new Date('2026-10-01T00:00:00Z'),
      windowEnd: new Date('2026-10-31T00:00:00Z'),
      roster: [],
      activities: [],
      records: [],
      scores: [],
      risks: [],
    });
    assert.equal(result.attendanceRate, 0);
    assert.equal(result.absentCount, 0);
    assert.deepEqual(result.lowAttendanceAlerts, []);
    assert.deepEqual(result.dailyTrend, []);
  });
});
