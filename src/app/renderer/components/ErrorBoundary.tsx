import { Component, type ReactNode } from 'react';
import { Banner } from './Banner';
import { Button } from './Button';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="p-8">
        <Banner tone="error" title="The app hit a problem" action={<Button onClick={() => location.reload()}>Reload</Button>}>
          {this.state.error.message}
        </Banner>
      </div>
    );
  }
}
