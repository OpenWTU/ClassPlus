/**
 * 明细/导出用的展示字段（补齐契约 A5）。
 *
 * 为什么只给掩码不给原 IP：签到明细会被投屏、会被导出成表格发给全班，
 * 原始 IP 属于个人信息且没有任何教学价值；班委排查「一台手机刷好几个人」
 * 靠的是 `deviceSharedWith`（同 deviceHash 的其他人），根本不需要看清 IP。
 */

/** 方向标签：库里的 `direction` 是 `in` / `out` 两个裸值（唯一来源是 shared） */
import { CHECKIN_DIRECTION_LABELS as DIRECTION_LABELS } from '@classplus/shared';

export { DIRECTION_LABELS };

export function directionLabel(direction: string | null | undefined): string {
  if (!direction) return '';
  return DIRECTION_LABELS[direction] ?? direction;
}

/**
 * IP 掩码：IPv4 → `a.b.c.*`；IPv6 → 保留前三段 `x:y:z:*`。
 *
 * 细节：
 * - `::ffff:1.2.3.4` 这类 IPv4-mapped 地址先剥前缀，否则会被当成 IPv6 掩成 `ffff:*`；
 * - `X-Forwarded-For` 可能被写进域名/垃圾串（代理解析失败时），退化为「前 8 字符 + *」，
 *   不抛错、不泄漏整串。
 */
export function maskIp(raw: string | null | undefined): string | null {
  const ip = (raw ?? '').trim();
  if (!ip) return null;

  const v4 = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;

  if (v4.includes(':')) {
    const hextets = v4.split(':').filter((part) => part.length > 0);
    if (hextets.length === 0) return '*';
    const head = hextets.slice(0, Math.min(3, hextets.length));
    return `${head.join(':')}:*`;
  }

  const octets = v4.split('.');
  if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
    return `${octets[0]}.${octets[1]}.${octets[2]}.*`;
  }

  // 非法 IP：保留短前缀，尾部打码
  return `${v4.slice(0, 8)}*`;
}
