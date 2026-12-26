import { useEffect, useState } from 'react';
import type { JobInfo } from '../../api';
import { useApi } from '../apiContext';

function NavItem({ label, active, disabled, onClick }: { label: string; active?: boolean; disabled?: boolean; onClick?: () => void }) {
  return (
    <button
      disabled={disabled}
      title={disabled ? 'Coming soon' : undefined}
      onClick={onClick}
      className={`w-full rounded-lg px-3 py-2 text-left text-sm font-semibold ${active ? 'bg-accent/15 text-ink' : 'text-muted'} ${disabled ? 'cursor-not-allowed opacity-50' : 'hover:text-ink'}`}
    >
      {label}
    </button>
  );
}

export function Sidebar({ route, onHome, onModels }: { route: string; onHome: () => void; onModels: () => void }) {
  const api = useApi();
  const [job, setJob] = useState<JobInfo | null>(null);
  useEffect(() => {
    let alive = true;
    const refresh = () => void api.jobs.current().then((j) => alive && setJob(j), () => {});
    refresh();
    const off = api.jobs.onEvent(refresh);
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  return (
    <aside className="flex w-[232px] shrink-0 flex-col justify-between border-r border-line bg-bg p-5">
      <div>
        <p className="mb-6 px-3 text-lg font-bold">AI Editor</p>
        <nav className="flex flex-col gap-1">
          <NavItem label="Projects" active={route === 'home'} onClick={onHome} />
          <NavItem label="Models" active={route === 'models'} onClick={onModels} />
          <NavItem label="Settings" disabled />
        </nav>
      </div>
      <div className="rounded-xl border border-line bg-surface p-4">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className={`h-2 w-2 rounded-full ${job ? 'bg-accent' : 'bg-ok'}`} />
          {job ? 'Engine working' : 'Engine idle'}
        </p>
        <p className="mt-2 text-xs text-muted">
          {job ? 'Models are in memory and unload as soon as the job ends.' : 'No models in memory. They load when a job starts and unload right after.'}
        </p>
      </div>
    </aside>
  );
}
