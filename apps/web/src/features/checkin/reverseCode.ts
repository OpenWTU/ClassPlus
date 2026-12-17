/**
 * 个人反向码（学生出示 / 班委扫码代签）的接口封装与文案映射。
 *
 * 单独成文件而不是塞进 `api.ts` / `types.ts`：那两个文件是签到域其它面板共用的，
 * 反向码只被「我的签到码」卡片与「扫学生码」页面使用，独立一份改动面最小。
 *
 * 后端口径（`apps/api/src/modules/checkin`）：
 *  - `GET /checkin/my-code` → 自包含签名令牌，30 秒一个窗口；
 *  - `POST /activities/:id/checkin` + `method: 'reverse_qr'` + `userToken` →
 *    学号只认验签结果，不接受客户端直接传 sno；
 *  - 班委代签不受围栏约束（服务端只在 `!proxy` 时才判围栏），但坐标照传不会报错。
 */

import { ApiError, api, errorMessage } from '@/lib/api';
import type { CheckinDirection, CheckinResult } from './types';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** `GET /checkin/my-code` 的返回 */
export interface PersonalCodeResponse {
  sno: string;
  name: string;
  /** base64url 自包含令牌（48 字符左右） */
  token: string;
  /** 当前窗口失效时刻（30 秒后） */
  expiresAt: string;
  /** 轮换周期（秒），默认 30 */
  windowSeconds: number;
  /** 这个码只能由班委扫（服务端强制 assertOfficer） */
  scannedBy: 'officer';
}

export interface ScanReverseOptions {
  userToken: string;
  direction?: CheckinDirection;
  lat?: number;
  lng?: number;
  accuracy?: number;
}

/** 反向码查询键：`['checkin']` 前缀能被「我的记录」等既有 invalidate 顺带刷新 */
export const reverseCodeKeys = {
  myCode: ['checkin', 'my-code'] as const,
};

/* -------------------------------------------------------------------------- */
/* 接口                                                                        */
/* -------------------------------------------------------------------------- */

export const reverseCodeApi = {
  /** GET /checkin/my-code —— 学生本人取自己的码 */
  myCode() {
    return api.get<PersonalCodeResponse>('/checkin/my-code');
  },

  /**
   * POST /activities/:id/checkin —— 班委扫学生码代签/代签退。
   * `method` 必须显式给 `reverse_qr`，否则服务端按普通自助签到处理（会缺凭证）。
   */
  scan(activityId: string, options: ScanReverseOptions) {
    const hasPoint =
      typeof options.lat === 'number' &&
      Number.isFinite(options.lat) &&
      typeof options.lng === 'number' &&
      Number.isFinite(options.lng);

    return api.post<CheckinResult>(`/activities/${encodeURIComponent(activityId)}/checkin`, {
      method: 'reverse_qr',
      userToken: options.userToken,
      direction: options.direction ?? 'in',
      ...(hasPoint
        ? {
            lat: options.lat,
            lng: options.lng,
            ...(typeof options.accuracy === 'number' ? { accuracy: options.accuracy } : {}),
          }
        : {}),
    });
  },
};

/* -------------------------------------------------------------------------- */
/* 错误码 → 现场话术                                                           */
/* -------------------------------------------------------------------------- */

export interface ReverseErrorCopy {
  title: string;
  description?: string;
}

/**
 * 扫码代签的固定话术。
 *
 * 班委是拿着手机在人堆里操作，toast 必须「一句话告诉他现在该做什么」：
 *  - 过期 → 让学生刷新页面（他自己没法救）；
 *  - 签名错 → 不是本站的码（拿错了/贴了别的截图）；
 *  - 自己扫自己 → 换个同学的码。
 */
const REVERSE_ERROR_COPY: Record<string, ReverseErrorCopy> = {
  personal_code_expired: {
    title: '学生码已过期，让他刷新页面',
    description: '让学生重新打开「我的签到码」，码每 30 秒换一次。',
  },
  bad_personal_code_signature: {
    title: '不是本站的码',
    description: '这张码不是本班系统签发的，确认学生打开的是 ClassPlus 的「我的签到码」。',
  },
  bad_personal_code: {
    title: '不是学生码',
    description: '扫到的内容不是个人签到码，请对准学生手机上的二维码。',
  },
  self_reverse_scan: {
    title: '不能给自己签',
    description: '自己的码只能由别的班委扫；请换一张学生码。',
  },
  missing_user_token: {
    title: '请扫学生出示的个人码',
    description: '没有读到码里的令牌，重新对准二维码或用手动输入。',
  },
  checkout_disabled: {
    title: '该活动未开启签退',
    description: '把上面的方向切回「签到」。',
  },
  checkout_without_checkin: {
    title: '该同学还没签到',
    description: '先扫他的码签到，再扫一次做签退。',
  },
  not_in_roster: {
    title: '该同学不在应到名单内',
    description: '这个活动开启了名册校验，名单外的人无法登记。',
  },
  person_left: {
    title: '该同学已离班',
    description: '离班学生不再参与考勤。',
  },
  location_required: {
    title: '需要定位后才能代签',
    description: '打开浏览器定位权限，或换到有信号的窗边重试。',
  },
  fence_outside: {
    title: '不在活动围栏内',
    description: '走到教室范围内再扫，距离以服务端判定为准。',
  },
  activity_not_open: {
    title: '活动不在进行中',
    description: '只有「进行中」的活动能登记签到。',
  },
  activity_dead: {
    title: '活动已结束',
    description: '换一个进行中的活动再扫。',
  },
  token_exhausted: {
    title: '二维码次数已用尽',
    description: '让班委在大屏上重新生成二维码。',
  },
};

export function reverseErrorCopy(error: unknown): ReverseErrorCopy {
  if (error instanceof ApiError) {
    const copy = REVERSE_ERROR_COPY[error.code];
    if (copy) return copy;
    return { title: error.message };
  }
  return { title: errorMessage(error) };
}
