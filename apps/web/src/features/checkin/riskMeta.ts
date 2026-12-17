/**
 * 风险标签的中文映射（契约 A7：`shared_device` / `out_of_fence` /
 * `impossible_speed` / `low_gps_accuracy`）。
 *
 * 后端会主动给 `kindLabel`，这里只是**兜底**：
 *  - 明细行的 `riskKinds` 只有 kind、没有 label（A5）；
 *  - 学生 toast 绝不能出现英文 kind（第二轮要求）；
 *  - 后端新增 kind、前端还没跟上时，落成「其他风险」而不是 `snake_case`。
 */

import type { BadgeTone } from '@/components/ui';

export interface RiskMeta {
  label: string;
  tone: BadgeTone;
  hint: string;
}

export const RISK_KIND_META: Record<string, RiskMeta> = {
  shared_device: {
    label: '手机共用',
    tone: 'danger',
    hint: '同一台手机为多名同学签到，可能代人打卡，建议复核',
  },
  out_of_fence: {
    label: '围栏外',
    tone: 'warning',
    hint: '打卡位置在教室围栏之外（可能是班委代签时带了圈外坐标）',
  },
  impossible_speed: {
    label: '位移异常',
    tone: 'danger',
    hint: '与本人上一条签到记录的时间/位移不合理，需人工复核',
  },
  low_gps_accuracy: {
    label: '定位精度低',
    tone: 'warning',
    hint: '浏览器定位精度较差（>100 米），位置判定可能不准',
  },
};

const UNKNOWN_META: RiskMeta = {
  label: '其他风险',
  tone: 'neutral',
  hint: '服务端返回了前端未识别的风险类型',
};

/** 单个 kind → 中文标签 / 色调 / 说明（未知 kind 不暴露英文） */
export function riskMeta(kind: string | null | undefined): RiskMeta {
  if (!kind) return UNKNOWN_META;
  return RISK_KIND_META[kind] ?? UNKNOWN_META;
}

/** 单个 kind → 中文标签（toast / 文本拼接用） */
export function riskLabel(kind: string | null | undefined, kindLabel?: string | null): string {
  if (kindLabel && kindLabel.trim()) return kindLabel.trim();
  return riskMeta(kind).label;
}

/** kind 数组 → 去重后的中文标签数组（学生 toast、导出说明用） */
export function riskLabels(
  kinds: readonly string[] | null | undefined,
  labels?: readonly (string | null | undefined)[] | null,
): string[] {
  const list = kinds ?? [];
  const out: string[] = [];
  list.forEach((kind, index) => {
    const label = riskLabel(kind, labels?.[index]);
    if (!out.includes(label)) out.push(label);
  });
  return out;
}

/** 「手机共用」这类需要点名到人的展示文案 */
export function sharedDeviceText(names: readonly string[] | null | undefined): string | null {
  const list = (names ?? []).filter((name) => Boolean(name && name.trim()));
  if (list.length === 0) return null;
  return `手机共用：${list.join('、')}`;
}
