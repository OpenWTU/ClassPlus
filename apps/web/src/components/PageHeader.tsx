import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** 面包屑/上级入口，如 `工作台 / 签到` */
  breadcrumb?: ReactNode;
  /** 右侧操作区（按钮组） */
  actions?: ReactNode;
  /**
   * 紧凑模式（设计方案 构件 2 · PageStrip 视觉）。
   *
   * 极简页的「头」：15px 标题 + 11px 右侧上下文，40px 高，一条下边框。
   * 与默认的大页头（20px + 描述段）相比，它轻但不缺——让人知道站在哪，
   * 又不占首屏视觉重量。`description` 在紧凑模式下渲染到标题右侧。
   */
  compact?: boolean;
  className?: string;
}

/**
 * 页面标题区。所有业务页面的第一屏都应该从它开始，保证 4px/8px 节奏一致。
 * 移动端 actions 自动换行到下一行。
 */
export function PageHeader({
  title,
  description,
  breadcrumb,
  actions,
  compact = false,
  className,
}: PageHeaderProps) {
  if (compact) {
    return (
      /*
        布局要点（2026-12-07 修）：
        原来 description 和 actions 塞在同一个 `overflow-x-auto [&>*]:shrink-0`
        容器里 —— 那个 `shrink-0` 本意是「按钮别被压扁」，但它同时作用到了
        description 上，长文案（「请假申请与审批：班委初审 → 班长终审…」）
        既不能收缩也不能省略，直接把容器撑宽，**按钮被推到屏幕外**，
        得先横划才能点。

        现在：
          · 手机：标题一行 + 按钮右对齐；description 用 `order-last w-full`
            换到第二行整行显示（可省略），按钮永远在第一行够得着；
          · 桌面（sm+）：description 回到标题右侧、`flex-1` 占据中间并截断，
            保持原来的紧凑一条线观感。
        全局没有 `shrink-0` 扫射，只有按钮容器显式不收缩。
      */
      <header
        className={cn(
          'mb-3 flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border pb-2',
          className,
        )}
      >
        <h1 className="min-w-0 shrink-0 truncate text-[15px] font-semibold text-fg">{title}</h1>
        {description ? (
          <p className="order-last w-full min-w-0 truncate text-[11px] text-fg-subtle sm:order-none sm:w-auto sm:flex-1">
            {description}
          </p>
        ) : null}
        {actions ? (
          /*
            `max-w-full` + `flex-wrap`：动作组里如果塞了长内容（比如成员页那个
            13rem 的工作区下拉），在窄屏上会换行而不是把内容撑出视口。
            按钮本身仍然 `shrink-0`，不会被压扁。
          */
          <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
            {actions}
          </div>
        ) : null}
      </header>
    );
  }

  return (
    <header className={cn('mb-4 flex min-w-0 flex-wrap items-end justify-between gap-3', className)}>
      <div className="min-w-0">
        {breadcrumb ? (
          <div className="mb-1 text-[12px] text-fg-subtle">{breadcrumb}</div>
        ) : null}
        <h1 className="truncate text-[20px] font-semibold tracking-[-0.01em] text-fg">{title}</h1>
        {description ? (
          <p className="mt-1 text-[13px] leading-relaxed text-fg-muted">{description}</p>
        ) : null}
      </div>
      {/*
        actions 容器（2026-12-09 改）：
        - 桌面（sm+）保持 shrink-0，按钮并排右对齐；
        - 移动端必须允许收缩（shrink-0 会让内容按最大宽度算、根本不换行，
          实测把整页撑到 822px 并把 fixed 底栏一起撑宽）；
        - 移动端**折行而不是横滚**：

          原来是 `overflow-x-auto` + `[&>*]:shrink-0`，放不下就横向滚。
          两个后果在 `/checkin/:id` 上直接暴露：
            · 六个动作总宽 540px，320px 屏上「更多」被推到 x=552 ——
              页面里没有任何"可以横滑"的提示，等于这个菜单不存在；
            · `overflow-x: auto` 会把 `overflow-y` 也算成 auto，
              于是菜单里的 Dropdown 面板（`absolute` 挂在触发器上）
              一打开就被这个容器裁掉，看不见也点不到。

          担心「按钮折行会把标题挤没」并不成立：这个容器在移动端是 `w-full`，
          本来就在标题下面独占一行。折行只让这一行变高，不会碰标题。

          2026-12-20（视觉检查修复）：
          `[&>*]:shrink-0` 会把**组合操作容器**（如签到页的
          「QuickPills + 扫学生码 + 考勤归档」div）也一起钉成 max-content，
          320/360px 上整行宽 380px 把页面撑出 72/32px 横向滚动。
          现在只保护直接子级 a/button，组合容器按 flex 默认收缩并在内部换行。
      */}
      {actions ? (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 pb-1 [&>a]:shrink-0 [&>button]:shrink-0 sm:w-auto sm:shrink-0 sm:pb-0">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
