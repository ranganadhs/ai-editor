import { Button } from './Button';

const STEPS = ['Record', 'Process', 'Review', 'Export'] as const;

export function Stepper({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <ol className="flex items-center gap-3">
      {STEPS.map((name, i) => {
        const n = i + 1;
        const state = n < step ? 'done' : n === step ? 'active' : 'upcoming';
        return (
          <li key={name} data-step={n} data-state={state} aria-current={state === 'active' ? 'step' : undefined} className="flex items-center gap-3">
            <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ${state === 'done' ? 'bg-ok text-bg' : state === 'active' ? 'bg-accent text-white' : 'bg-raised text-muted'}`}>{state === 'done' ? '✓' : n}</span>
            <span className={`text-sm ${state === 'upcoming' ? 'text-muted' : 'text-ink font-semibold'}`}>{name}</span>
            {n < 4 && <span className={`h-px w-10 ${n < step ? 'bg-ok' : 'bg-line'}`} />}
          </li>
        );
      })}
    </ol>
  );
}

export function Header({ title, subtitle, step, onBack, tone = 'muted' }: { title: string; subtitle?: string; step: 1 | 2 | 3 | 4; onBack: () => void; tone?: 'muted' | 'warn' | 'ok' }) {
  const toneClass = { muted: 'text-muted', warn: 'text-warn', ok: 'text-ok' }[tone];
  return (
    <header className="flex h-[72px] shrink-0 items-center justify-between border-b border-line bg-surface px-6">
      <div className="flex items-center gap-4">
        <Button variant="secondary" aria-label="Back to projects" onClick={onBack} className="!px-3">‹</Button>
        <div>
          <p className="text-sm font-semibold">{title}</p>
          {subtitle && <p className={`text-xs ${toneClass}`}>{subtitle}</p>}
        </div>
      </div>
      <Stepper step={step} />
      <div className="w-40" />
    </header>
  );
}
