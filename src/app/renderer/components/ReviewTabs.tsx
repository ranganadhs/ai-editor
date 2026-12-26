import type { Route } from '../router';

/** "1 What we heard | 2 Narration" — the two tabs of the Review step. */
export function ReviewTabs({ tab, root, onNavigate }: { tab: 'heard' | 'script'; root: string; onNavigate: (r: Route) => void }) {
  const item = (id: 'heard' | 'script', n: number, label: string) => (
    <button
      key={id}
      aria-current={tab === id ? 'page' : undefined}
      onClick={() => tab !== id && onNavigate({ name: 'review', root, tab: id })}
      className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === id ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}
    >
      <span className="mr-2 opacity-70">{n}</span>
      {label}
    </button>
  );
  return <div className="inline-flex rounded-xl border border-line bg-surface p-1">{[item('heard', 1, 'What we heard'), item('script', 2, 'Narration')]}</div>;
}
