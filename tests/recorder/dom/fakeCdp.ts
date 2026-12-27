import type { Cdp } from '../../../src/recorder/dom/domRecorder';

/** A DevTools connection that records what was sent and lets a test play back browser events. */
export class FakeCdp implements Cdp {
  calls: { method: string; params: Record<string, unknown> }[] = [];
  private listeners = new Set<(method: string, params: any) => void>();
  /** Per-method canned answers; anything else answers {}. */
  answers = new Map<string, (params: Record<string, unknown>) => unknown>();

  async send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    this.calls.push({ method, params });
    return this.answers.get(method)?.(params) ?? {};
  }
  on(cb: (method: string, params: any) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  emit(method: string, params: unknown): void {
    for (const cb of [...this.listeners]) cb(method, params);
  }
  /** What the page script would send through the binding. */
  page(msg: Record<string, unknown>): void {
    this.emit('Runtime.bindingCalled', { name: '__aiEditorDom', payload: JSON.stringify(msg) });
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
}
