/**
 * 把实时事件翻译成 **query 失效** —— 这是 Web 接入实时通道的唯一入口。
 *
 * ## 为什么是 invalidate 而不是直接改缓存
 *
 * 推送的 payload 故意很小（只有 id/标题/分类）。如果用它去改本地缓存，
 * 就等于在客户端维护第二份数据源，编辑、撤回、权限变化都会立刻不一致。
 * invalidate 让页面重新走一次 HTTP —— **数据永远只有一个来源**。
 *
 * ## 为什么要按 kind 分类而不是 all-invalidate
 *
 * 一次签到高峰会有几十条 `checkin.count`，如果每条都全量失效，
 * 页面会在一秒内发出十几个请求。分类之后只有真正相关的 key 被刷。
 */

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/lib/auth';
import { queryKeys } from '@/lib/query';
import { realtime } from '@/lib/realtime';

export function useRealtimeBridge(enabled: boolean): void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();

  useEffect(() => {
    if (!enabled) return undefined;

    const unsubscribe = realtime.subscribe((event) => {
      switch (event.kind) {
        case 'notice.published':
        case 'notice.read':
          /* `['notices']` 前缀一次刷掉全部筛选组合与未读数 */
          void queryClient.invalidateQueries({ queryKey: queryKeys.noticesPrefix });
          void queryClient.invalidateQueries({ queryKey: ['notices-unread'] });
          break;

        case 'signup.waitlist.promoted':
          /* 候补转正：报名页原地换形态，不需要刷新整页 */
          void queryClient.invalidateQueries({ queryKey: ['signup'] });
          break;

        case 'todo.changed':
          void queryClient.invalidateQueries({ queryKey: ['todos'] });
          break;

        case 'checkin.opened':
          void queryClient.invalidateQueries({ queryKey: ['checkin'] });
          break;

        case 'checkin.count':
          /*
            大屏刻意保留 10 秒轮询（用户已决定不再完善），
            这里只刷班委侧的到场统计，不碰大屏。
          */
          void queryClient.invalidateQueries({ queryKey: ['activity'] });
          break;

        case 'checkin.recorded': {
          /**
           * 班委扫了某位同学的个人反向码：班级内所有在线端会收到这条小事件，
           * 只有 sno 等于当前登录用户的那一台手机才跳转活动页并显示已签到。
           * 先失效相关查询，再跳转，保证详情/我的签到/todo 拉到的都是最新状态。
           */
          const activityId = typeof event.payload.activityId === 'string' ? event.payload.activityId : '';
          const targetSno = typeof event.payload.sno === 'string' ? event.payload.sno : '';
          if (!activityId || !targetSno || !user?.sno || targetSno !== user.sno) break;
          // 只有被代签的学生本人手机需要刷新并跳转；其他同学的在线端直接忽略，
          // 避免批量代签时全班客户端同时重拉活动详情造成请求风暴。
          void queryClient.invalidateQueries({ queryKey: ['checkin'] });
          void queryClient.invalidateQueries({ queryKey: ['activities'] });
          void queryClient.invalidateQueries({ queryKey: ['todos'] });
          void queryClient.invalidateQueries({ queryKey: ['activity', activityId] });
          const action = event.payload.direction === 'out' ? '签退' : '签到';
          const statusLabel =
            typeof event.payload.statusLabel === 'string' && event.payload.statusLabel
              ? event.payload.statusLabel
              : undefined;
          navigate({ to: '/checkin/$activityId', params: { activityId } });
          toast.success(`班委已为你${action}`, statusLabel);
          break;
        }

        default:
          break;
      }
    });

    return () => {
      unsubscribe();
    };
  }, [enabled, queryClient, navigate, toast, user?.sno]);
}
