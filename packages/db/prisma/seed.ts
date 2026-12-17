/**
 * 演示数据播种（幂等）。
 *
 * 目的：让前端一上线就有真实可点的数据，而不是空列表。
 * 只写 code 以 demo- 开头的活动，不碰真实业务数据。
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const CLASS = process.env.DEMO_CLASS || 'DEMO01';
const OWNER = process.env.DEMO_OWNER || 'demo_admin';

function at(daysFromNow: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function main() {
  const owner = await prisma.person.findUnique({ where: { sno: OWNER } });
  const org = await prisma.orgUnit.findUnique({ where: { code: CLASS } });
  if (!org) throw new Error(`班级 ${CLASS} 不存在，请先执行 infra/seed/demo-class.sql`);

  const members = await prisma.membership.findMany({
    where: { orgUnitId: org.id, status: 'active' },
    include: { person: true },
    orderBy: { person: { sno: 'asc' } },
  });

  const specs = [
    {
      code: 'demo-course-today',
      type: 'course' as const,
      title: '高等数学 · 第 12 讲',
      status: 'open' as const,
      startAt: at(0, 8, 0),
      endAt: at(0, 9, 40),
      checkinPolicy: { windowMin: 20, methods: ['qr', 'passcode'], allowCheckout: false, enforceRoster: true },
      scorePolicy: { category: 'course', eventPoints: 1, countAbsent: true, countLate: true, countEarly: false, absentPenalty: 2, latePenalty: 1 },
    },
    {
      code: 'demo-selfstudy-tomorrow',
      type: 'selfstudy' as const,
      title: '晚自习 · 周日晚',
      status: 'open' as const,
      startAt: at(1, 19, 0),
      endAt: at(1, 21, 0),
      checkinPolicy: { windowMin: 15, methods: ['qr'], allowCheckout: true, enforceRoster: true },
      scorePolicy: { category: 'selfstudy', eventPoints: 2, countAbsent: true, countLate: true, countEarly: false, absentPenalty: 1, latePenalty: 1 },
    },
    {
      code: 'demo-event-closed',
      type: 'event' as const,
      title: '班级羽毛球友谊赛（已结束）',
      status: 'closed' as const,
      startAt: at(-3, 15, 0),
      endAt: at(-3, 17, 0),
      checkinPolicy: { windowMin: 15, methods: ['manual'], allowCheckout: false, enforceRoster: true },
      scorePolicy: { category: 'event', eventPoints: 3, countAbsent: false, countLate: false, countEarly: false, absentPenalty: 0, latePenalty: 0 },
    },
    {
      code: 'demo-event-draft',
      type: 'event' as const,
      title: '期末复习资料分享会（草稿）',
      status: 'draft' as const,
      startAt: at(5, 14, 0),
      endAt: at(5, 16, 0),
      checkinPolicy: { windowMin: 15, methods: ['qr', 'passcode'], allowCheckout: false, enforceRoster: true },
      scorePolicy: { category: 'event', eventPoints: 1, countAbsent: false, countLate: false, countEarly: false, absentPenalty: 0, latePenalty: 0 },
    },
  ];

  for (const s of specs) {
    const activity = await prisma.activity.upsert({
      where: { code: s.code },
      create: {
        code: s.code,
        classCode: CLASS,
        type: s.type,
        title: s.title,
        description: '演示数据，可直接删除',
        startAt: s.startAt,
        endAt: s.endAt,
        status: s.status,
        policy: s.checkinPolicy,
        scorePolicy: s.scorePolicy,
        createdBy: OWNER,
      },
      update: { title: s.title, startAt: s.startAt, endAt: s.endAt, status: s.status },
    });

    await prisma.scoreMeta.upsert({
      where: { activityId: activity.id },
      create: {
        activityId: activity.id,
        classCode: CLASS,
        category: s.scorePolicy.category,
        eventPoints: s.scorePolicy.eventPoints,
        countAbsent: s.scorePolicy.countAbsent,
        countLate: s.scorePolicy.countLate,
        countEarly: s.scorePolicy.countEarly,
        updatedBy: OWNER,
      },
      update: {},
    });

    // 已结束那场：造 8 条签到（含迟到与缺席）
    if (s.code === 'demo-event-closed') {
      const sample = members.slice(0, 8);
      for (let i = 0; i < sample.length; i++) {
        const m = sample[i];
        const status: 'present' | 'late' | 'leave' = i === 0 ? 'late' : i === 7 ? 'leave' : 'present';
        await prisma.checkinRecord
          .upsert({
            where: {
              activityId_personSno_direction: {
                activityId: activity.id,
                personSno: m.person.sno,
                direction: 'in',
              },
            },
            create: {
              activityId: activity.id,
              personSno: m.person.sno,
              displayName: m.person.name,
              status,
              method: 'manual',
              operatorSno: OWNER,
              remark: status === 'leave' ? '请假已批' : null,
            },
            update: {},
          })
          .catch(() => undefined);
      }
    }

    // 报名组别：给两场活动各建两个组
    if (s.status === 'open') {
      const groups = [
        { name: '参赛组', capacity: 12, mode: 'M2' as const },
        { name: '观赛组', capacity: 30, mode: 'M1' as const },
      ];
      for (const g of groups) {
        await prisma.signupGroup.upsert({
          where: { activityId_name: { activityId: activity.id, name: g.name } },
          create: {
            activityId: activity.id,
            name: g.name,
            capacity: g.capacity,
            mode: g.mode,
            perUserLimit: 1,
            allowWaitlist: true,
          },
          update: {},
        });
      }
    }
  }

  const counts = {
    activities: await prisma.activity.count(),
    groups: await prisma.signupGroup.count(),
    checkins: await prisma.checkinRecord.count(),
    scoreEntries: await prisma.scoreEntry.count(),
  };
  console.log('演示数据就绪：', counts);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
