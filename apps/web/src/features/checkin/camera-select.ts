/**
 * 后置摄像头的挑选与排序。
 *
 * ## 为什么需要这个
 *
 * `getUserMedia({ facingMode: 'environment' })` 只保证"某个后置"，
 * 具体是哪一颗由浏览器决定。国产机后置常见 3–4 颗（主摄 / 超广角 /
 * 微距 / 景深），Chrome 有时会挑到超广角或微距 —— 扫码时表现为
 * "画面糊、离远一点就识别不出来"，而这跟网络、光线都没关系。
 *
 * 原生相机和微信的做法是：默认用主摄，并且能在多颗后置之间无感切换。
 * 浏览器做不到那么彻底（没有系统级 API），但可以：
 *   1. 枚举设备后**按镜头类型排序**，优先主摄；
 *   2. 当前用的不是最优那颗时，静默重开一次换过去；
 *   3. 长时间识别不到码时，依次换下一颗后置试试。
 *
 * 这里只放纯函数（不碰 DOM），便于单独验证排序规则。
 */

export interface CameraCandidate {
  deviceId: string;
  label: string;
}

/**
 * 从 label 里抽镜头序号。
 *
 * Android Chrome 的后置摄像头 label 形如：
 *   `camera2 0, facing back`
 *   `camera2 1, facing back`
 * 序号越小通常越接近主摄（厂商把主摄排在 0）。抽不到就返回
 * `Number.POSITIVE_INFINITY`，排序时排在已知序号的后面。
 */
export function parseCameraIndex(label: string): number {
  const m = /camera2\s+(\d+)/i.exec(label);
  if (m) return Number(m[1]);
  return Number.POSITIVE_INFINITY;
}

/** 是否像"后置"。label 为空（未授权时）时无从判断，交由调用方回退 */
export function isRearCamera(label: string): boolean {
  if (!label) return false;
  return /back|rear|后置|背面|environment/i.test(label);
}

/**
 * 扣分：这些关键词对应的镜头扫码能力弱于主摄。
 *
 * - 超广角：边缘畸变大、中心像素密度低，二维码稍远就糊
 * - 微距：对焦距离只有几厘米，扫屏幕上的码基本对不上
 * - 景深 / 辅助：常常是低分辨率凑数镜头，甚至不是彩色
 * - 长焦：视场太窄，用户很难把整张码放进画面
 *
 * 分数越低越优先。主摄不命中任何关键词，得 0 分。
 */
export function cameraPenalty(label: string): number {
  const l = label.toLowerCase();
  let score = 0;
  if (/ultra|ultrawide|ultra-wide|超广角|0\.5x|0\.6x/i.test(l)) score += 100;
  if (/macro|微距/i.test(l)) score += 90;
  if (/depth|景深|bokeh/i.test(l)) score += 80;
  if (/mono|黑白|辅助/i.test(l)) score += 70;
  if (/tele|telephoto|长焦/i.test(l)) score += 60;
  return score;
}

/**
 * 把 `enumerateDevices()` 的结果排成"后置优先级"列表。
 *
 * 保底逻辑：如果一条后置都没识别出来（常见于 label 全为空的环境），
 * 就直接按原顺序返回全部摄像头 —— 宁可退化成"用户手动切"，
 * 也不能返回空列表导致完全用不了。
 */
export function rankRearCameras(devices: MediaDeviceInfo[]): CameraCandidate[] {
  const videos = devices
    .filter((d) => d.kind === 'videoinput')
    .map((d) => ({ deviceId: d.deviceId, label: d.label || '' }));

  if (videos.length === 0) return [];

  const rear = videos.filter((c) => isRearCamera(c.label));
  const pool = rear.length > 0 ? rear : videos;

  return [...pool].sort((a, b) => {
    const byPenalty = cameraPenalty(a.label) - cameraPenalty(b.label);
    if (byPenalty !== 0) return byPenalty;
    // 同类型时按 camera2 序号；都没有序号则保持原顺序（稳定排序）
    return parseCameraIndex(a.label) - parseCameraIndex(b.label);
  });
}

/**
 * 从当前设备列表里给出"下一个该试的后置"。
 *
 * @param cameras 已排好序的后置列表
 * @param currentDeviceId 当前正在用的 deviceId（可能为空）
 * @returns 需要切换的目标；不需要或没得换时返回 null
 */
export function nextCamera(
  cameras: CameraCandidate[],
  currentDeviceId: string | undefined,
): CameraCandidate | null {
  if (cameras.length < 2) return null;
  const index = cameras.findIndex((c) => c.deviceId === currentDeviceId);
  if (index < 0) return cameras[0] ?? null;
  const next = cameras[(index + 1) % cameras.length];
  return next && next.deviceId !== currentDeviceId ? next : null;
}
