import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 个人反向码（学生出示、班委扫）的令牌生成与校验。
 *
 * 与旧站的关键差别：旧站用 `HMAC(me:<学号>:<窗口>)` 反查，需要**遍历整张 users 表**
 * 预计算「码 → 学号」索引（O(N)，规格自己批评过）。这里改成**自包含令牌**：
 * 学号与窗口明文放在载荷里，后接签名，验签即得学号，O(1)，不需要任何索引与缓存。
 *
 * 安全性：
 *   - 签名覆盖 `学号|窗口`，改一个字符就验不过；
 *   - 窗口按 30 秒推进，签名里的窗口必须落在「当前」或「上一个」窗口内
 *     （留一个窗口的容差只为抵消客户端时钟误差，最多把有效期放宽到 60 秒）；
 *   - 令牌本身不含任何敏感信息（学号本来就在班级里公开）。
 *
 * 为什么可以接受「截图转发」：这条链路**只有班委能扫**（服务端强制
 * `assertOfficer`，且不允许给自己扫）。学生把码发给别人也没用，
 * 除非对方是有权限的班委——那已经超出技术防护能管的范围。
 */

/** 个人码轮换窗口（秒）。与旧站 `qr_window_seconds=30` 对齐 */
export const PERSONAL_CODE_WINDOW_SECONDS = 30;

/** 允许的历史窗口数：1 → 最多容忍一个窗口的时钟偏差 */
const WINDOW_TOLERANCE = 1;

/** 载荷分隔符：学号里不会出现 `|` */
const SEP = '|';

/**
 * 签名密钥从主 JWT 密钥派生，避免新增一个必须同步的环境变量。
 * 派生字符串里带上下文，保证「个人码签名」与「会话签名」即使同密钥也互不通用。
 */
function sign(payload: string): string {
  const secret = process.env.JWT_SECRET ?? '';
  if (!secret) {
    // 没有密钥就不能签发，否则任何人都能伪造学生码
    throw new BadRequestException({
      code: 'code_secret_missing',
      message: '服务端未配置签名密钥，个人码暂不可用',
    });
  }
  return createHmac('sha256', `classplus:personal-code:${secret}`).update(payload).digest('base64url').slice(0, 16);
}

function windowOf(at: Date = new Date()): number {
  return Math.floor(at.getTime() / 1000 / PERSONAL_CODE_WINDOW_SECONDS);
}

export interface PersonalCode {
  token: string;
  /** 当前窗口失效的时刻 */
  expiresAt: Date;
  /** 轮换周期（秒），前端据此显示倒计时 */
  windowSeconds: number;
}

/** 给某个学号签发当前窗口的个人码 */
export function issuePersonalCode(sno: string, at: Date = new Date()): PersonalCode {
  const window = windowOf(at);
  const payload = `${sno}${SEP}${window}`;
  const token = Buffer.from(`${payload}${SEP}${sign(payload)}`, 'utf8').toString('base64url');
  const expiresAt = new Date((window + 1) * PERSONAL_CODE_WINDOW_SECONDS * 1000);
  return { token, expiresAt, windowSeconds: PERSONAL_CODE_WINDOW_SECONDS };
}

/**
 * 校验个人码，返回被标识的学号。
 *
 * 失败分三种（前端要能给不同提示）：
 *   - 格式不对 → 400 `bad_personal_code`（不是我们的码）
 *   - 签名不对 → 403 `bad_personal_code_signature`（伪造/串了其它站点的码）
 *   - 过期     → 403 `personal_code_expired`（让学生刷新页面再扫）
 */
export function resolvePersonalCode(token: string, at: Date = new Date()): string {
  const raw = (token ?? '').trim();
  if (!raw) {
    throw new BadRequestException({ code: 'bad_personal_code', message: '缺少学生码' });
  }

  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    throw new BadRequestException({ code: 'bad_personal_code', message: '学生码格式不正确' });
  }

  const parts = decoded.split(SEP);
  if (parts.length !== 3) {
    throw new BadRequestException({ code: 'bad_personal_code', message: '学生码格式不正确' });
  }
  const [sno, windowRaw, signature] = parts;
  const window = Number(windowRaw);
  if (!sno || !Number.isInteger(window)) {
    throw new BadRequestException({ code: 'bad_personal_code', message: '学生码格式不正确' });
  }

  // 先验签再判过期：伪造的码不该收到「已过期」这种有信息量的回应
  const expected = Buffer.from(sign(`${sno}${SEP}${window}`));
  const actual = Buffer.from(signature ?? '');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new ForbiddenException({ code: 'bad_personal_code_signature', message: '学生码无效' });
  }

  const current = windowOf(at);
  if (window > current) {
    // 未来窗口：只可能是客户端时钟跑快了，按无效处理
    throw new ForbiddenException({ code: 'personal_code_expired', message: '学生码无效，请让学生刷新后重试' });
  }
  if (current - window > WINDOW_TOLERANCE) {
    throw new ForbiddenException({
      code: 'personal_code_expired',
      message: '学生码已过期，请让学生刷新「我的码」后重试',
    });
  }

  return sno;
}