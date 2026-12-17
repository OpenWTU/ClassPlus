import { useQuery } from '@tanstack/react-query';
import { useClassCode } from '@/lib/auth';
import { noticeApi } from './api';
import { noticeKeys } from './keys';

/**
 * 未读数（`GET /notices/unread-count`）。
 *
 * 基座 `AppShell` 的侧栏/底栏红点是外壳的事，本文件只提供**可直接复用**的
 * hook + 小徽章：主控把 `<NoticeUnreadBadge />` 塞进 `NAV_ITEMS`/`TAB_ITEMS`
 * 的对应项即可，无需再重复实现取数逻辑。
 */
export function useUnreadNoticeCount() {
  const classCode = useClassCode();
  return useQuery({
    queryKey: noticeKeys.unread(classCode),
    queryFn: () => noticeApi.unreadCount(classCode ?? undefined),
    enabled: Boolean(classCode),
    staleTime: 20_000,
    select: (data) => (typeof data?.count === 'number' && data.count > 0 ? data.count : 0),
  });
}
