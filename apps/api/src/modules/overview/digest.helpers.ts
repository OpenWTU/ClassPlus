/**
 * 周期复盘报告（7 / 30 / 90 天）纯聚合模块。
 *
 * 把数据库行聚合成管理总览可直接渲染和导出 CSV 的结构化数据，
 * 便于纯函数单测直接验证出勤率、预警名单、积分排行与每日趋势口径。
 */

const round4 = (v: number) => Math.round(v * 10000) / 10000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function toShanghaiDateKey(date: Date): string {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface DigestActivityInput {
  id: string;
  startAt: Date;
  checkinEnabled: boolean;
  status: string;
}

export interface DigestRosterInput {
  sno: string;
  name: string;
}

export interface DigestRecordInput {
  activityId: string;
  personSno: string;
  status: string;
  reviewStatus: string;
}

export interface DigestScoreInput {
  personSno: string;
  delta: number;
}

export interface DigestRiskInput {
  createdAt: Date;
}

export interface DigestDailyPoint {
  date: string;
  activities: number;
  checked: number;
  due: number;
  rate: number;
  risks: number;
}

export interface DigestLowAttendanceAlert {
  sno: string;
  name: string;
  attended: number;
  due: number;
  rate: number;
}

export interface DigestScoreEarner {
  sno: string;
  name: string;
  delta: number;
}

export interface ClassDigestResult {
  classCode: string;
  days: number;
  windowStart: string;
  windowEnd: string;
  activitiesCount: number;
  totalMembers: number;
  dueTotal: number;
  checkedTotal: number;
  attendanceRate: number;
  lateCount: number;
  leaveCount: number;
  absentCount: number;
  riskCount: number;
  scoreDeltaNet: number;
  scorePositiveTotal: number;
  scoreNegativeTotal: number;
  lowAttendanceAlerts: DigestLowAttendanceAlert[];
  topScoreEarners: DigestScoreEarner[];
  dailyTrend: DigestDailyPoint[];
}

export interface BuildClassDigestInput {
  classCode: string;
  days: number;
  windowStart: Date;
  windowEnd: Date;
  roster: DigestRosterInput[];
  activities: DigestActivityInput[];
  records: DigestRecordInput[];
  scores: DigestScoreInput[];
  risks: DigestRiskInput[];
}

export function buildClassDigest(input: BuildClassDigestInput): ClassDigestResult {
  const { classCode, days, windowStart, windowEnd, roster, activities, records, scores, risks } = input;
  const rosterMap = new Map(roster.map((m) => [m.sno, m.name]));
  const rosterSet = new Set(roster.map((m) => m.sno));

  const countedActivities = activities.filter(
    (a) => a.checkinEnabled && (a.status === 'open' || a.status === 'closed'),
  );
  const countedIdSet = new Set(countedActivities.map((a) => a.id));
  const activityDateMap = new Map(countedActivities.map((a) => [a.id, toShanghaiDateKey(a.startAt)]));

  const dueTotal = countedActivities.length * roster.length;
  let checkedTotal = 0;
  let lateCount = 0;
  let leaveCount = 0;

  const attendedBySno = new Map<string, number>();
  const dailyChecked = new Map<string, number>();
  const dailyDue = new Map<string, number>();
  const dailyActivities = new Map<string, number>();
  const dailyRisks = new Map<string, number>();

  for (const act of countedActivities) {
    const dk = toShanghaiDateKey(act.startAt);
    dailyActivities.set(dk, (dailyActivities.get(dk) ?? 0) + 1);
    dailyDue.set(dk, (dailyDue.get(dk) ?? 0) + roster.length);
  }

  for (const rec of records) {
    if (!countedIdSet.has(rec.activityId) || !rosterSet.has(rec.personSno)) continue;
    if (rec.reviewStatus !== 'approved') continue;

    if (rec.status === 'present' || rec.status === 'late' || rec.status === 'early') {
      checkedTotal += 1;
      attendedBySno.set(rec.personSno, (attendedBySno.get(rec.personSno) ?? 0) + 1);
      const dk = activityDateMap.get(rec.activityId);
      if (dk) dailyChecked.set(dk, (dailyChecked.get(dk) ?? 0) + 1);
      if (rec.status === 'late') lateCount += 1;
    } else if (rec.status === 'leave') {
      leaveCount += 1;
    }
  }

  for (const r of risks) {
    const dk = toShanghaiDateKey(r.createdAt);
    dailyRisks.set(dk, (dailyRisks.get(dk) ?? 0) + 1);
  }

  const absentCount = Math.max(0, dueTotal - checkedTotal - leaveCount);
  const attendanceRate = dueTotal > 0 ? round4(checkedTotal / dueTotal) : 0;

  // 低出勤预警（窗口内存在考勤且个人出勤率 < 80%）
  const lowAttendanceAlerts: DigestLowAttendanceAlert[] = [];
  if (countedActivities.length > 0) {
    for (const member of roster) {
      const attended = attendedBySno.get(member.sno) ?? 0;
      const rate = round4(attended / countedActivities.length);
      if (rate < 0.8) {
        lowAttendanceAlerts.push({
          sno: member.sno,
          name: member.name,
          attended,
          due: countedActivities.length,
          rate,
        });
      }
    }
    lowAttendanceAlerts.sort((a, b) => a.rate - b.rate || a.sno.localeCompare(b.sno));
  }

  // 积分变动聚合
  let scoreDeltaNet = 0;
  let scorePositiveTotal = 0;
  let scoreNegativeTotal = 0;
  const scoreBySno = new Map<string, number>();

  for (const s of scores) {
    const val = Number(s.delta) || 0;
    scoreDeltaNet += val;
    if (val > 0) scorePositiveTotal += val;
    if (val < 0) scoreNegativeTotal += val;
    if (rosterSet.has(s.personSno)) {
      scoreBySno.set(s.personSno, (scoreBySno.get(s.personSno) ?? 0) + val);
    }
  }

  const topScoreEarners: DigestScoreEarner[] = [...scoreBySno.entries()]
    .filter(([, delta]) => delta > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([sno, delta]) => ({
      sno,
      name: rosterMap.get(sno) ?? sno,
      delta: Math.round(delta * 100) / 100,
    }));

  // 合并有活动或有风险的日期，按时间升序返回
  const allDates = [...new Set([...dailyActivities.keys(), ...dailyRisks.keys()])].sort();
  const dailyTrend: DigestDailyPoint[] = allDates.map((date) => {
    const due = dailyDue.get(date) ?? 0;
    const checked = dailyChecked.get(date) ?? 0;
    return {
      date,
      activities: dailyActivities.get(date) ?? 0,
      checked,
      due,
      rate: due > 0 ? round4(checked / due) : 0,
      risks: dailyRisks.get(date) ?? 0,
    };
  });

  return {
    classCode,
    days,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    activitiesCount: countedActivities.length,
    totalMembers: roster.length,
    dueTotal,
    checkedTotal,
    attendanceRate,
    lateCount,
    leaveCount,
    absentCount,
    riskCount: risks.length,
    scoreDeltaNet: Math.round(scoreDeltaNet * 100) / 100,
    scorePositiveTotal: Math.round(scorePositiveTotal * 100) / 100,
    scoreNegativeTotal: Math.round(scoreNegativeTotal * 100) / 100,
    lowAttendanceAlerts: lowAttendanceAlerts.slice(0, 10),
    topScoreEarners,
    dailyTrend,
  };
}
