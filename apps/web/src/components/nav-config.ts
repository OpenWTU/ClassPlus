import {
  Archive,
  Bell,
  CalendarCheck,
  CalendarDays,
  CalendarX,
  CheckSquare,
  ClipboardList,
  FolderOpen,
  LayoutDashboard,
  QrCode,
  ScrollText,
  Settings,
  ShieldCheck,
  Trophy,
  Users,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  desc: string;
  icon: typeof LayoutDashboard;
  group: 'daily' | 'class' | 'manage';
  /** 角色门控：不填为全员可见，officer 为班委及以上，admin 为班长及以上 */
  minRole?: 'officer' | 'admin';
  /** 快捷搜索关键词（中文、缩写、别名） */
  keywords?: string[];
}

export const NAV_GROUP_LABELS: Record<NavItem['group'], string> = {
  daily: '日常高频',
  class: '班务协作',
  manage: '管理与系统',
};

/** 全站功能导航清单（单一数据源：侧栏、移动端「更多」抽屉、全局 ⌘K 搜索共用） */
export const ALL_NAV_ITEMS: NavItem[] = [
  // 日常高频
  {
    to: '/',
    label: '工作台',
    desc: '今日概览与快捷入口',
    icon: LayoutDashboard,
    group: 'daily',
    keywords: ['首页', 'home', 'dashboard', '工作台'],
  },
  {
    to: '/checkin',
    label: '签到',
    desc: '扫码 / 定位签到与考勤',
    icon: CalendarCheck,
    group: 'daily',
    keywords: ['考勤', '打卡', '扫码', 'checkin', 'qiandao'],
  },
  {
    to: '/timetable',
    label: '课表',
    desc: '本周课程与节次安排',
    icon: CalendarDays,
    group: 'daily',
    keywords: ['课程表', '上课', 'timetable', 'kebiao'],
  },
  {
    to: '/notices',
    label: '通知',
    desc: '班级公告与已读回执',
    icon: Bell,
    group: 'daily',
    keywords: ['公告', '消息', 'notices', 'tongzhi'],
  },
  {
    to: '/todos',
    label: '待办',
    desc: '个人与班级任务清单',
    icon: CheckSquare,
    group: 'daily',
    keywords: ['任务', 'todo', 'daiban'],
  },

  // 班务协作
  {
    to: '/leave',
    label: '请假',
    desc: '请假申请与审批进度',
    icon: CalendarX,
    group: 'class',
    keywords: ['假条', '审批', 'leave', 'qingjia'],
  },
  {
    to: '/signup',
    label: '报名',
    desc: '活动组别与候补队列',
    icon: ClipboardList,
    group: 'class',
    keywords: ['活动', '表单', 'signup', 'baoming'],
  },
  {
    to: '/score',
    label: '积分',
    desc: '考勤结算明细与排名',
    icon: Trophy,
    group: 'class',
    keywords: ['分数', '排名', '奖惩', 'score', 'jifen'],
  },
  {
    to: '/files',
    label: '文件',
    desc: '班务与公共资料网盘',
    icon: FolderOpen,
    group: 'class',
    keywords: ['网盘', '资料', '文档', '下载', 'files', 'wenjian'],
  },
  {
    to: '/members',
    label: '成员',
    desc: '班级花名册与职务',
    icon: Users,
    group: 'class',
    keywords: ['花名册', '同学', '班委', 'members', 'chengyuan'],
  },

  // 管理与系统
  {
    to: '/scan-students',
    label: '扫学生码',
    desc: '班委扫码核验代签',
    icon: QrCode,
    group: 'manage',
    minRole: 'officer',
    keywords: ['核验', '扫码', '代签', 'scan'],
  },
  {
    to: '/overview',
    label: '班务总览',
    desc: '今日考勤统计与风险',
    icon: ShieldCheck,
    group: 'manage',
    minRole: 'officer',
    keywords: ['风险', '统计', '看板', 'overview', 'zonglan'],
  },
  {
    to: '/archive',
    label: '考勤归档',
    desc: '自动归档巡检与手动补跑',
    icon: Archive,
    group: 'manage',
    minRole: 'officer',
    keywords: ['归档', '报表', '导出', 'archive', 'guidang'],
  },
  {
    to: '/audit',
    label: '审计日志',
    desc: '操作记录与变更追溯',
    icon: ScrollText,
    group: 'manage',
    minRole: 'admin',
    keywords: ['日志', '记录', '追踪', 'audit', 'shenji'],
  },
  {
    to: '/settings',
    label: '设置',
    desc: '账号、签到码、通知与外观',
    icon: Settings,
    group: 'manage',
    keywords: ['我的', '密码', '主题', '暗色', '推送', 'settings', 'shezhi'],
  },
];

export function filterNavByRole(
  items: NavItem[],
  opts: { canOfficer?: boolean; canManage?: boolean },
): NavItem[] {
  const isOfficer = Boolean(opts.canOfficer || opts.canManage);
  const isAdmin = Boolean(opts.canManage);
  return items.filter((item) => {
    if (item.minRole === 'admin') return isAdmin;
    if (item.minRole === 'officer') return isOfficer;
    return true;
  });
}

export function isActivePath(pathname: string, to: string): boolean {
  if (to === '/') return pathname === '/';
  return pathname === to || pathname.startsWith(`${to}/`);
}
