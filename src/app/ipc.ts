export const IPC = {
  start: 'recorder:start',
  stop: 'recorder:stop',
  status: 'recorder:status',
  go: 'browser:go',
  back: 'browser:back',
  forward: 'browser:forward',
  reload: 'browser:reload',
  reveal: 'shell:reveal',
  notice: 'notice',
} as const;

export interface StatusReply {
  running: boolean;
  elapsedMs: number;
  counts: { clicks: number; typing: number; pages: number };
  viewport: { width: number; height: number };
}
export interface StopReply {
  root: string;
  srcDurationMs: number;
  command: string;
  warnings: string[];
}
