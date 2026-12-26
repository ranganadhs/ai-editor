import type { ReactNode } from 'react';

const TONES = {
  warn: 'border-warn/40 bg-warn/10 text-warn',
  error: 'border-rec/40 bg-rec/10 text-rec',
  info: 'border-line bg-raised text-ink',
} as const;

export function Banner({ tone = 'info', title, children, action }: { tone?: keyof typeof TONES; title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3 ${TONES[tone]}`}>
      <div>
        {title && <p className="text-sm font-semibold text-ink">{title}</p>}
        {children && <p className="text-sm text-muted">{children}</p>}
      </div>
      {action}
    </div>
  );
}
