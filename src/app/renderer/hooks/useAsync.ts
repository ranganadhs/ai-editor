import { useCallback, useEffect, useRef, useState } from 'react';

export type AsyncState<T> =
  | { state: 'loading' }
  | { state: 'error'; message: string; retry: () => void }
  | { state: 'ready'; data: T; reload: () => void };

/** Runs `fn` on mount and whenever `deps` change; a late answer from an older call is ignored. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [result, setResult] = useState<{ ok: true; data: T } | { ok: false; message: string } | null>(null);
  const [tick, setTick] = useState(0);
  const latest = useRef(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const id = ++latest.current;
    void fn().then(
      (data) => id === latest.current && setResult({ ok: true, data }),
      (e: unknown) => id === latest.current && setResult({ ok: false, message: e instanceof Error ? e.message : String(e) }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  if (!result) return { state: 'loading' };
  return result.ok ? { state: 'ready', data: result.data, reload } : { state: 'error', message: result.message, retry: reload };
}
