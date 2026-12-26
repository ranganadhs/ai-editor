import { useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { Route } from './router';

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' });
  return (
    <ErrorBoundary>
      <div className="flex h-full bg-bg text-ink">
        <Sidebar route={route.name} onHome={() => setRoute({ name: 'home' })} />
        <main className="flex min-w-0 flex-1 flex-col">
          <h1 className="p-8 text-2xl font-semibold">Projects</h1>
        </main>
      </div>
    </ErrorBoundary>
  );
}
