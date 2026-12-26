import { useEffect, useState } from 'react';
import { useApi } from './apiContext';
import { Sidebar } from './components/Sidebar';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Home } from './screens/Home';
import { Models } from './screens/Models';
import { Export } from './screens/Export';
import { Heard } from './screens/Heard';
import { Job } from './screens/Job';
import { Record } from './screens/Record';
import { ScriptReview } from './screens/ScriptReview';
import type { Route } from './router';

export function App() {
  const api = useApi();
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [checked, setChecked] = useState(false); // show nothing until the first check settles: no flash of Projects before setup
  // first launch: if a model or a tool is missing, open the setup screen instead of a Home that cannot work yet
  useEffect(() => {
    void Promise.all([api.models.status(), api.system.check()]).then(
      ([models, tools]) => {
        if (models.some((m) => m.state !== 'ready') || tools.some((t) => !t.ok)) setRoute((r) => (r.name === 'home' ? { name: 'models', firstRun: true } : r));
        setChecked(true);
      },
      () => setChecked(true), // if the check itself fails, Home still opens
    );
  }, [api]);
  return (
    <ErrorBoundary>
      <div className="flex h-full bg-bg text-ink">
        {checked && (route.name === 'home' || (route.name === 'models' && !route.firstRun)) && (
          <Sidebar route={route.name} onHome={() => setRoute({ name: 'home' })} onModels={() => setRoute({ name: 'models' })} />
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          {!checked ? null : route.name === 'home' ? (
            <Home onNavigate={setRoute} />
          ) : route.name === 'models' ? (
            <Models mode={route.firstRun ? 'firstrun' : 'manage'} onNavigate={setRoute} />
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
