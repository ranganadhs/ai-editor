import { useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Home } from './screens/Home';
import { Export } from './screens/Export';
import { Heard } from './screens/Heard';
import { Job } from './screens/Job';
import { Record } from './screens/Record';
import { ScriptReview } from './screens/ScriptReview';
import type { Route } from './router';

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' });
  return (
    <ErrorBoundary>
      <div className="flex h-full bg-bg text-ink">
        {route.name === 'home' && <Sidebar route={route.name} onHome={() => setRoute({ name: 'home' })} />}
        <main className="flex min-w-0 flex-1 flex-col">
          {route.name === 'home' ? (
            <Home onNavigate={setRoute} />
          ) : route.name === 'record' ? (
            <Record onNavigate={setRoute} />
          ) : route.name === 'job' ? (
            <Job key={`${route.root}-${route.kind}`} root={route.root} kind={route.kind} onNavigate={setRoute} />
          ) : route.name === 'review' && route.tab === 'heard' ? (
            <Heard key={route.root} root={route.root} onNavigate={setRoute} />
          ) : route.name === 'review' ? (
            <ScriptReview key={route.root} root={route.root} onNavigate={setRoute} />
          ) : (
            <Export key={route.root} root={route.root} onNavigate={setRoute} />
          )}
        </main>
      </div>
    </ErrorBoundary>
  );
}
