import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/**
 * 全局 QueryClient
 * - 4xx 不重试（权限/参数错误重试无意义），5xx 与网络错误重试 1 次
 * - 窗口聚焦不自动重拉（校园网/弱网更省流），由业务自行 invalidate
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 1;
      },
    },
    mutations: {
      retry: 0,
    },
  },
});

/** 查询键规范（与 docs/05-API契约.md 第 7 节一致，业务 agent 必须复用） */
export const queryKeys = {
  me: ['auth', 'me'] as const,
  health: ['health'] as const,
  activities: (classCode: string | null, status?: string) =>
    ['activities', classCode, status ?? 'all'] as const,
  activity: (id: string) => ['activity', id] as const,
  activityCheckins: (id: string) => ['activity', id, 'checkins'] as const,
  myCheckins: ['checkin', 'mine'] as const,
  groups: (activityId: string) => ['activity', activityId, 'groups'] as const,
  registrations: (groupId: string) => ['group', groupId, 'registrations'] as const,
  mySignups: ['signup', 'mine'] as const,
  score: (classCode: string | null) => ['score', classCode] as const,
  scoreLedger: (classCode: string | null, page: number) => ['score', classCode, 'ledger', page] as const,
  leaves: (classCode: string | null, status?: string) => ['leaves', classCode, status ?? 'all'] as const,
  files: (classCode: string | null, space: string, path: string) =>
    ['files', classCode, space, path] as const,
  members: (classCode: string | null, page: number, q: string) =>
    ['members', classCode, page, q] as const,

  /* ---- 追加：积分模块（前缀都是 ['score', classCode]，invalidate 时自动连带） ---- */
  /** GET /score/me —— 我的总分 / 名次 / 逐笔来由 */
  scoreMe: (classCode: string | null) => ['score', classCode, 'me'] as const,
  /** 班级排行榜（/score/ledger 全班聚合） */
  scoreRanking: (classCode: string | null) => ['score', classCode, 'ranking'] as const,
  /** GET /activities/:id/settle-preview —— 结算预览（只算不写） */
  scoreSettlePreview: (activityId: string) => ['activity', activityId, 'settle-preview'] as const,
  /** 结算选活动用的活动下拉（与列表页的 activities 键隔离，避免分页参数互相污染） */
  scoreActivityPicker: (classCode: string | null) => ['activities', classCode, 'picker'] as const,

  /* ---- 追加：成员模块 ---- */
  /** GET /identity/stats —— 总人数/在读/班委/班长/离班 */
  identityStats: (classCode: string | null) => ['identity', classCode, 'stats'] as const,

  /** 成员全量（指派待办用的人名下拽） `GET /identity/persons?size=200` */
  persons: (classCode: string | null) => ['identity', classCode, 'persons', 'all'] as const,

  /* ---- 追加：通知域（前缀 ['notices']，一次 invalidate 连带列表与未读数） ---- */
  /** GET /notices?classCode&category&q&page&size */
  notices: (classCode: string | null, category: string, q: string, page: number) =>
    ['notices', classCode, category, q, page] as const,
  /** `['notices']` 前缀：发布/已读后一次刷掉全部筛选组合 */
  noticesPrefix: ['notices'] as const,
  /** GET /notices/unread-count —— 底栏/顶栏红点 */
  unreadNotices: (classCode: string | null) => ['notices-unread', classCode] as const,
  /** GET /notices/:id —— 详情（打开即写已读回执） */
  notice: (id: string) => ['notice', id] as const,
  /** GET /notices/:id/reads —— 已读/未读名单（班委） */
  noticeReads: (id: string) => ['notice', id, 'reads'] as const,

  /* ---- 追加：待办域（前缀 ['todos']） ---- */
  /** GET /todos?classCode&scope&status&page&size */
  todos: (classCode: string | null, scope: 'my' | 'class', status: string, page: number) =>
    ['todos', classCode, scope, status, page] as const,
  todosPrefix: ['todos'] as const,
  /** GET /todos/summary —— 顶部 4 张 StatCard */
  todoSummary: (classCode: string | null) => ['todos-summary', classCode] as const,

  /* ---- 追加：课表域（前缀 ['timetable', classCode]） ---- */
  /** GET /timetable?classCode&week（week=null 表示「当前教学周」，键固定为 current） */
  timetableWeek: (classCode: string | null, week: number | null) =>
    ['timetable', classCode, week ?? 'current'] as const,
  /** GET /timetable/today —— 今日课程 + 下一节 + 实时 state */
  timetableToday: (classCode: string | null) => ['timetable', classCode, 'today'] as const,
  /** 节次时间表（并入 week 返回，单独留键给管理对话框刷新） */
  timetablePeriods: (classCode: string | null) => ['timetable', classCode, 'periods'] as const,

  /* ---- 追加：管理总览（docs/11 A8，前缀 ['overview']） ---- */
  /** GET /overview?classCode= —— 指标卡 + 最近活动 + 最近风险 */
  overview: (classCode: string | null) => ['overview', classCode] as const,
  /** `['overview']` 前缀：签到/审批动作后一次刷掉全部班级的总览 */
  overviewPrefix: ['overview'] as const,

  /* ---- 追加：审计查询（GET /identity/audit，前缀 ['identity','audit']） ---- */
  /** 键只放真正影响结果的筛选值，页签切换不会串数据 */
  auditLogs: (filters: {
    action: string;
    actorSno: string;
    targetType: string;
    page: number;
  }) =>
    ['identity', 'audit', filters.action, filters.actorSno, filters.targetType, filters.page] as const,
  /** `['identity','audit']` 前缀：改筛选条件后连带清掉其它页的缓存 */
  auditPrefix: ['identity', 'audit'] as const,
};

export type QueryKeys = typeof queryKeys;
