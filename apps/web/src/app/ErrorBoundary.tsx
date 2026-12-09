import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Client-side logging only: no analytics trackers, no PII.
    console.error('Zephyr UI error', error.message, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="grid min-h-[100dvh] place-items-center bg-bg p-6">
          <div className="panel max-w-md p-5">
            <h1 className="text-2xl">Something went wrong</h1>
            <p className="mt-2 text-sm text-muted">
              The planner hit an unexpected error. Reloading usually fixes it.
            </p>
            <button type="button" className="btn btn-primary mt-4" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
