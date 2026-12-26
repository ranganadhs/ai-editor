import type { ReactNode } from 'react';
import type { AsyncState } from '../hooks/useAsync';
import { Banner } from './Banner';
import { Button } from './Button';

/** The four states every screen has: loading, error (with Retry), empty, and the data. */
export function StateView<T>({ state, children, isEmpty, empty }: { state: AsyncState<T>; children: (data: T) => ReactNode; isEmpty?: (data: T) => boolean; empty?: ReactNode }) {
  if (state.state === 'loading') return <p className="p-8 text-muted">Loading…</p>;
  if (state.state === 'error') {
    return (
      <div className="p-8">
        <Banner tone="error" title="Something went wrong" action={<Button onClick={state.retry}>Retry</Button>}>
          {state.message}
        </Banner>
      </div>
    );
  }
  if (isEmpty?.(state.data)) return <>{empty}</>;
  return <>{children(state.data)}</>;
}
