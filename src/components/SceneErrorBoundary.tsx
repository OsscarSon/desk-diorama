import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface SceneErrorBoundaryProps {
  sceneName: string;
  children: ReactNode;
}

interface SceneErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class SceneErrorBoundary extends Component<
  SceneErrorBoundaryProps,
  SceneErrorBoundaryState
> {
  state: SceneErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): SceneErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || '场景渲染出现异常',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[SceneErrorBoundary] ${this.props.sceneName}:`, error, info);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-[#0e0e10] p-6 text-zinc-100">
          <div className="max-w-sm rounded-2xl border border-white/10 bg-[#171618] p-6 text-center shadow-2xl">
            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/12 text-rose-300">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-semibold">
              「{this.props.sceneName}」渲染中断
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={this.handleRetry}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-zinc-100 px-3.5 py-2 text-xs font-medium text-zinc-900 transition hover:bg-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重试加载
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
