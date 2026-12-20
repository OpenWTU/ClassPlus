import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  isChunkError: boolean;
}

function detectChunkLoadError(error: Error): boolean {
  const msg = `${error.name} ${error.message}`.toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror') ||
    msg.includes('importing a module script failed')
  );
}

/**
 * 路由级错误边界：
 * - 捕获发版后旧页面加载懒加载分包失败（ChunkLoadError），提供一键刷新恢复；
 * - 捕获页面渲染异常，避免单个路由崩溃导致整站白屏。
 */
export class RouteErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, isChunkError: false };

  static getDerivedStateFromError(error: Error): State {
    return {
      error,
      isChunkError: detectChunkLoadError(error),
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // 保持静默兜底，由用户点击刷新或重试恢复
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleReset = () => {
    this.setState({ error: null, isChunkError: false });
  };

  override render() {
    if (!this.state.error) return this.props.children;

    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-[16px] font-semibold text-fg">
          {this.state.isChunkError ? '页面已发布新版本' : '页面加载遇到异常'}
        </p>
        <p className="max-w-sm text-[13px] leading-relaxed text-fg-muted">
          {this.state.isChunkError
            ? '检测到前端资源已更新，刷新页面即可加载最新版本。'
            : '当前视图渲染出错，可以尝试重新加载或刷新整个页面。'}
        </p>
        <div className="mt-1 flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={this.handleReload}>
            刷新页面
          </Button>
          {!this.state.isChunkError ? (
            <Button variant="outline" size="sm" onClick={this.handleReset}>
              重试当前视图
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
}
