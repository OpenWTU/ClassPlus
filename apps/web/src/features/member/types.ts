/**
 * 成员模块的前端类型与展示口径。
 *
 * 对齐 apps/api/src/modules/identity（identity.dto.ts / identity.service.ts）：
 *  - PersonItem = {id,sno,name,gender,phone,status,classCode,className,role,duty}
 *  - role 是对外名（class_admin / class_officer / student / guest），
 *    写接口同时接受 legacy 别名（admin / officer / committee / student）
 *  - 列表只包含 membership.status='active' 的人；person.status 可以是
 *    active / suspended / left（离班的人仍在列表里，统计口径见 stats）
 */

export interface PersonItem {
  id: string;
  sno: string;
  name: string;
  gender: string;
  phone: string | null;
  status: string;
  classCode: string;
  className: string;
  role: string;
  duty: string | null;
}

/** GET /identity/stats */
export interface IdentityStats {
  members: number;
  active: number;
  officers: number;
  admins: number;
  left: number;
}

/** GET /identity/persons 的分页对象 */
export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}

export const ROLE_LABEL: Record<string, string> = {
  class_admin: '班长',
  class_officer: '班委',
  student: '同学',
  guest: '访客',
  platform_admin: '平台管理员',
  cross_class_admin: '跨班管理员',
};

/** 可下发的角色（写接口用对外名，后端 normalizeRole 会接受） */
export const ROLE_OPTIONS = [
  { value: 'student', label: '同学' },
  { value: 'class_officer', label: '班委' },
  { value: 'class_admin', label: '班长' },
  { value: 'guest', label: '访客' },
] as const;

export const STATUS_LABEL: Record<string, string> = {
  active: '在班',
  suspended: '暂停',
  left: '离班',
};

export const STATUS_OPTIONS = [
  { value: 'active', label: '在班' },
  { value: 'suspended', label: '暂停' },
  { value: 'left', label: '离班' },
] as const;

export const GENDER_LABEL: Record<string, string> = {
  male: '男',
  female: '女',
  other: '其他',
  unknown: '未知',
};

export const GENDER_OPTIONS = [
  { value: 'unknown', label: '未知' },
  { value: 'male', label: '男' },
  { value: 'female', label: '女' },
  { value: 'other', label: '其他' },
] as const;

/**
 * 常见职务。
 *
 * 命名规范（2026-12-06 统一）：kebab-case 全小写，不用缩写，语义完整。
 *   · 「委员」统一用 `-commissary` 后缀
 *   · 班长 / 团支书用各自的标准称谓（class-monitor / league-secretary）
 * 旧值（monitor / study / psych / publicity / arts-sports / organize）在
 * DUTY_ALIAS 里兜底，历史数据仍能正确显示。
 */
export const DUTY_PRESETS = [
  { value: 'class-monitor', label: '班长' },
  { value: 'league-secretary', label: '团支书' },
  { value: 'study-commissary', label: '学习委员' },
  { value: 'psychology-commissary', label: '心理委员' },
  { value: 'publicity-commissary', label: '宣传委员' },
  { value: 'arts-sports-commissary', label: '文体委员' },
  { value: 'organization-commissary', label: '组织委员' },
  { value: 'life-commissary', label: '生活委员' },
  { value: 'labor-commissary', label: '劳动委员' },
] as const;

/** 旧值 → 新值。历史数据（含更早的 secretary/sports/art 三种写法）都能显示 */
const DUTY_ALIAS: Record<string, string> = {
  monitor: 'class-monitor',
  league: 'league-secretary',
  secretary: 'league-secretary',
  study: 'study-commissary',
  psych: 'psychology-commissary',
  publicity: 'publicity-commissary',
  'arts-sports': 'arts-sports-commissary',
  sports: 'arts-sports-commissary',
  art: 'arts-sports-commissary',
  'art-sports': 'arts-sports-commissary',
  organize: 'organization-commissary',
  life: 'life-commissary',
  labor: 'labor-commissary',
};

const DUTY_LABEL: Record<string, string> = Object.fromEntries(
  DUTY_PRESETS.map((item) => [item.value, item.label]),
);

export function roleLabel(role: string | null | undefined): string {
  if (!role) return '—';
  return ROLE_LABEL[role] ?? role;
}

export function dutyLabel(duty: string | null | undefined): string {
  if (!duty) return '—';
  return DUTY_LABEL[duty] ?? DUTY_LABEL[DUTY_ALIAS[duty] ?? ''] ?? duty;
}

export function genderLabel(gender: string | null | undefined): string {
  if (!gender) return '—';
  return GENDER_LABEL[gender] ?? gender;
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

export function statusTone(status: string): StatusTone {
  if (status === 'active') return 'success';
  if (status === 'suspended') return 'warning';
  if (status === 'left') return 'danger';
  return 'neutral';
}

/** 后端列的分页 size 上限是 200 */
/**
 * 每页条数统一 10（2026-12-07）。
 *
 * 手机上一屏放不下 20 条，且长列表滚起来找不到位置；
 * 10 条大约是「一屏 + 一点」，翻页成本低。
 */
export const MEMBER_PAGE_SIZE = 10;

/** `GET /identity/persons/:sno` 的返回（后端 PersonDetail） */
export interface PersonMembership {
  id: string;
  orgCode: string;
  orgName: string;
  orgType: string;
  role: string;
  duty: string | null;
  status: 'active' | 'inactive' | string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface PersonDetail {
  id: string;
  sno: string;
  name: string;
  gender: string | null;
  phone: string | null;
  email: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  /** 自定义扩展字段（k → v），此前没有任何界面能展示 */
  extras: Record<string, string | null>;
  memberships: PersonMembership[];
  primaryOrgCode?: string | null;
}
