import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Camera, CircleAlert, Keyboard, LoaderCircle, ScanLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { CameraScanner } from './CameraScanner';
import type { CameraFailure } from './CameraScanner';
import { checkinApi } from './api';
import { locate, type GeoPoint } from './geo';
import { checkinKeys } from './keys';
import { CHECKIN_STATUS_META, formatDateTime } from './meta';
import { parseQrPayload } from './qr';
import { emitScanFeedback } from './scanFeedback';
import { clearScanLanding, resolveScanToken } from './scanLanding';
import { riskLabels } from './riskMeta';
import type { CheckinResult } from './types';

export interface ScanCheckinDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 详情页已知活动；列表页留空，由二维码里的 `a` 参数决定 */
  activityId?: string | null;
  activityTitle?: string | null;
  /** 从 URL 带进来的 token（`/checkin?a=1&t=xxx`）→ 打开即自动提交 */
  autoToken?: string | null;
  /** 列表页手动输入 token 时可选的活动（只有列表页需要） */
  activityOptions?: { id: string; title: string }[];
  onSuccess?: (payload: { activityId: string; statusLabel: string; duplicated: boolean }) => void;
  /** 围栏活动：详情页已取到的坐标随扫码一起提交（否则后端回 `location_required`） */
  location?: GeoPoint | null;
  /**
   * 相机不可用时的逃生口：让学生去找班委代签。
   * 没有这个，扫码是唯一凭证的活动上学生就彻底卡死了 ——
   * token 只存在于投屏二维码里，扫不了码的人看不到它。
   */
  onAskOfficer?: () => void;
  /** 扫码要做的方向；默认签到。签退现在也走扫码，所以必须能指定 */
  direction?: 'in' | 'out';
}

/**
 * 扫码签到弹窗。
 *
 * 三种入口共用同一个实现：
 *  1. 列表页/详情页点「扫码签到/签退」→ 开摄像头，扫到 `<base>/checkin?a=..&t=..` 即自动提交；
 *  2. 手机原生相机扫大屏二维码 → 浏览器落到 `/checkin?a=..&t=..`，列表页把 `t` 作为 `autoToken` 传进来；
 *  3. 摄像头不可用（无设备/拒绝权限/非 HTTPS）→ 降级到「手动输入 token」。
 */
export function ScanCheckinDialog({
  open,
  onOpenChange,
  activityId,
  activityTitle,
  autoToken,
  activityOptions,
  onSuccess,
  location,
  direction: directionProp = 'in',
  onAskOfficer,
}: ScanCheckinDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [cameraFailure, setCameraFailure] = useState<CameraFailure | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualToken, setManualToken] = useState('');
  const [manualActivityId, setManualActivityId] = useState(activityId ?? '');
  const [result, setResult] = useState<CheckinResult | null>(null);
  /** 扫码落地自动提交失败时的持久错误（toast 会消失，要能重试/看清原因） */
  const [autoError, setAutoError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const submittedRef = useRef<string | null>(null);
  /** 无效二维码/缺活动参数时的反馈节流，避免同一坏码每帧都振动 */
  const lastWarnAtRef = useRef(0);
  const warnScan = (message: string) => {
    const now = Date.now();
    if (now - lastWarnAtRef.current < 1800) return;
    lastWarnAtRef.current = now;
    emitScanFeedback('warning', message);
  };

  const mutation = useMutation({
    mutationFn: (vars: { activityId: string; token: string; point?: GeoPoint | null }) => {
      const point = vars.point ?? location ?? null;
      return checkinApi.selfCheckin(vars.activityId, {
        token: vars.token,
        direction: directionProp,
        ...(point ? { lat: point.lat, lng: point.lng, accuracy: point.accuracy } : {}),
      });
    },
    onSuccess: (data, vars) => {
      setResult(data);
      setAutoError(null);
      clearScanLanding();
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: ['activity', vars.activityId] });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.myCheckinsPrefix });
      // `/checkin` 结论卡读的是 todo 查询（staleTime 15s、无轮询），不失效它
      // 学生扫完码看到的还是「打开相机」，会以为没成功再扫一次
      void queryClient.invalidateQueries({ queryKey: checkinKeys.todoPrefix });
      // 方向不同，说法也不同：签退扫同一张码，不该说成「签到成功」
      const verb = directionProp === 'out' ? '签退' : '签到';
      const when = formatDateTime(data.checkedAt);
      if (data.duplicated) {
        toast.info(`你已经${verb}过了`, `${data.statusLabel} · ${when}`);
        emitScanFeedback('info', `已${verb}过 · ${data.statusLabel}`);
      } else {
        toast.success(`${verb}成功`, `${data.statusLabel} · ${when}`);
        emitScanFeedback('success', `${verb}成功 · ${data.statusLabel}`);
      }
      onSuccess?.({
        activityId: vars.activityId,
        statusLabel: data.statusLabel,
        duplicated: data.duplicated,
      });
    },
    onError: (error) => {
      const text = errorMessage(error);
      toast.error(text);
      emitScanFeedback('error', text);
      // 允许用户换一个 token 重试
      submittedRef.current = null;
      if (autoToken) setAutoError(text);
    },
  });

  const mutateRef = useRef(mutation.mutate);
  mutateRef.current = mutation.mutate;
  /** 异步流程里读最新值，不把它放进 effect 依赖（否则坐标晚到会重跑并取消本次定位） */
  const locationRef = useRef(location);
  locationRef.current = location;
  const openRef = useRef(open);
  openRef.current = open;

  // 每次打开都复位（保留手动输入框里的值没意义，但活动选择保持上次）
  useEffect(() => {
    if (!open) return;
    setResult(null);
    setCameraFailure(null);
    setManualOpen(false);
    setAutoError(null);
    // 上次粘在框里的旧 token 必须清掉：它已经过期，重开还留着只会让人白白提交失败
    setManualToken('');
    submittedRef.current = null;
  }, [open]);

  // 手机相机扫二维码直接落地到 /checkin?a=..&t=.. → 自动提交
  useEffect(() => {
    if (!open || !autoToken) return;
    if (submittedRef.current === autoToken) return;
    if (!activityId) {
      const message = '二维码链接里没有活动信息，请重新扫描最新大屏二维码，或从活动详情页进入。';
      setCameraFailure({ kind: 'unknown', message });
      setAutoError(message);
      emitScanFeedback('warning', '二维码里没有活动信息');
      return;
    }
    submittedRef.current = autoToken;
    setAutoError(null);

    /**
     * 学生用系统相机/微信/QQ/浏览器扫大屏码直接落地到这里，只有「扫码」这一个动作。
     *
     *  - 立刻用原码换「登录缓冲票据」（页面挂载时已提前发起；这里复用缓存/在途请求）。
     *    这样即使是从登录页跳回来、或首次定位授权慢了超过 30 秒，也不会失效。
     *  - 围栏活动必须带坐标，先静默取一次位置；拿不到就照常提交让后端给明确提示。
     */
    let cancelled = false;
    const ticketPromise = resolveScanToken(activityId, autoToken);
    void (async () => {
      let point = locationRef.current ?? null;
      const effectiveToken = (await ticketPromise) || autoToken;
      if (!point) {
        const got = await locate({ maximumAge: 60_000, timeout: 8_000 });
        if (cancelled || !openRef.current) return;
        if (got.ok) point = got.point;
      }
      // 用户在定位期间关掉了弹窗：不能再把签到提交出去
      if (cancelled || !openRef.current) return;
      mutateRef.current({ activityId, token: effectiveToken, point });
    })();
    return () => {
      cancelled = true;
    };
  }, [open, autoToken, activityId, retryNonce]);

  const submitToken = (token: string) => {
    if (!token.trim()) {
      toast.error('请先输入二维码 token');
      warnScan('请先输入二维码 token');
      return;
    }
    const targetId = activityId || manualActivityId;
    if (!targetId) {
      toast.error('请先选择活动');
      warnScan('请先选择活动');
      return;
    }
    submittedRef.current = token;
    mutation.mutate({ activityId: targetId, token: token.trim() });
  };

  const handleDetect = (text: string) => {
    if (mutation.isPending || result) return;
    const parsed = parseQrPayload(text);
    if (!parsed.token) {
      setCameraFailure({
        kind: 'unknown',
        message: '识别到的内容不是活动签到码，请对准大屏上的二维码。',
      });
      warnScan('识别到的内容不是活动签到码');
      return;
    }
    const targetId = parsed.activityId ?? activityId ?? null;
    if (!targetId) {
      setCameraFailure({
        kind: 'unknown',
        message: '二维码里没有活动信息，请从活动详情页进入扫码。',
      });
      warnScan('二维码里没有活动信息');
      return;
    }
    if (submittedRef.current === parsed.token) return;
    submittedRef.current = parsed.token;
    setCameraFailure(null);
    mutation.mutate({ activityId: targetId, token: parsed.token });
  };

  const targetTitle =
    activityTitle ??
    (activityOptions?.find((item) => item.id === (activityId ?? manualActivityId))?.title ?? null);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={directionProp === 'out' ? '扫码签退' : '扫码签到'}
      description={
        targetTitle
          ? `活动：${targetTitle}`
          : '对准大屏上的活动二维码，识别后自动签到'
      }
      dismissible={!mutation.isPending}
      footer={
        result ? (
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
              取消
            </Button>
            {!autoToken ? (
              <Button
                variant="outline"
                leftIcon={<Keyboard className="size-4" />}
                onClick={() => setManualOpen((prev) => !prev)}
                disabled={mutation.isPending}
              >
                手动输入 token
              </Button>
            ) : null}
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-success-soft text-success">
            <ScanLine className="size-6" aria-hidden />
          </span>
          <div>
            <p className="text-[15px] font-semibold text-fg">
              {result.duplicated
                ? `已${directionProp === 'out' ? '签退' : '签到'}（重复提交）`
                : `${directionProp === 'out' ? '签退' : '签到'}成功`}
            </p>
            <p className="mt-1 text-[12px] text-fg-muted">
              {formatDateTime(result.checkedAt)} · {result.methodLabel}
            </p>
          </div>
          <Badge tone={CHECKIN_STATUS_META[result.status]?.tone ?? 'neutral'} size="md" dot>
            {result.statusLabel}
          </Badge>
          {result.risks.length > 0 ? (
            <p className="text-[11px] text-warning">
              风控提示：{riskLabels(result.risks).join('、')}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {autoToken ? (
            autoError ? (
              <div className="rounded-card border border-danger/40 bg-danger-soft px-3 py-3">
                <p className="text-[13px] font-medium text-fg">自动签到没有成功</p>
                <p className="mt-1 break-words text-[12px] leading-relaxed text-danger">{autoError}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    loading={mutation.isPending}
                    onClick={() => {
                      setAutoError(null);
                      submittedRef.current = null;
                      setRetryNonce((n) => n + 1);
                    }}
                  >
                    重试提交
                  </Button>
                  <span className="text-[11px] text-fg-subtle">
                    无需再次扫码；重试仍失败时关闭后重新扫描最新大屏码
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-card border border-border bg-surface-2 py-10 text-center">
                <LoaderCircle className="size-5 animate-cp-spin text-brand" aria-hidden />
                <p className="text-[13px] font-medium text-fg">正在自动提交签到…</p>
                <p className="text-[12px] text-fg-subtle">已读取扫码信息，无需再次扫码，请稍候</p>
              </div>
            )
          ) : mutation.isPending ? (
            <div className="flex flex-col items-center gap-2 rounded-card border border-border bg-surface-2 py-10 text-center">
              <Camera className="size-5 text-brand" aria-hidden />
              <p className="text-[13px] font-medium text-fg">
                正在提交{directionProp === 'out' ? '签退' : '签到'}…
              </p>
              <p className="text-[12px] text-fg-subtle">请稍候，不要关闭本窗口</p>
            </div>
          ) : (
            <CameraScanner
              key={cameraKey}
              /*
                只有「手动点扫码」才拉相机。扫码进来的（autoToken 有值）是相机扫完
                跳到网页的，再开一次摄像头纯属多余 —— 而且会多弹一次权限框。
                相机失败后也立刻停：继续渲染那块空取景框只会把下面的输入框挤出屏幕。
              */
              compact={Boolean(cameraFailure)}
              active={open && !autoToken && !manualOpen && !cameraFailure}
              onDetect={handleDetect}
              onFailure={(failure) => {
                setCameraFailure(failure);
                setManualOpen(true);
              }}
            />
          )}

          {!autoToken && cameraFailure ? (
            <div className="flex items-start gap-2 rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] leading-relaxed text-fg">{cameraFailure.message}</p>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto text-[12px]"
                    onClick={() => {
                      setCameraFailure(null);
                      setCameraKey((prev) => prev + 1);
                    }}
                  >
                    重试摄像头
                  </Button>
                  {onAskOfficer ? (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto text-[12px]"
                      onClick={() => {
                        onOpenChange(false);
                        onAskOfficer();
                      }}
                    >
                      找班委代签
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {!autoToken && manualOpen ? (
            <div className="space-y-3 rounded-card border border-border bg-surface-2/60 p-3">
              {!activityId ? (
                <Field label="活动" required>
                  <Select
                    value={manualActivityId}
                    onChange={(event) => setManualActivityId(event.target.value)}
                    placeholder={activityOptions?.length ? '请选择活动' : '暂无可选活动'}
                    options={(activityOptions ?? []).map((item) => ({
                      value: item.id,
                      label: item.title,
                    }))}
                    disabled={!activityOptions?.length}
                  />
                </Field>
              ) : null}
              <Field label="二维码 token" hint="大屏二维码链接里 `t=` 后面的那串字符">
                <Input
                  value={manualToken}
                  onChange={(event) => setManualToken(event.target.value.trim())}
                  placeholder="例如 8fK2mQ7xR1"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                />
              </Field>
              <Button
                block
                size="lg"
                loading={mutation.isPending}
                leftIcon={<ScanLine className="size-4" />}
                onClick={() => submitToken(manualToken)}
              >
                {directionProp === 'out' ? '提交签退' : '提交签到'}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
