// Values below come from the capture spike (notes/recorder-spike.md, local only).
export const RECORDER_DEFAULTS = {
  viewport: { width: 1920, height: 1080 },
  fps: 30,
  /** Device pixels per CSS pixel in the recorded video. Clicks and boxes stay in CSS pixels; zoomed shots stay sharper. */
  captureScale: 2,
  /** spike: ~43 KB/frame at 90, ~33 KB at 70; 85 is visually clean for UI */
  jpegQuality: 85,
  /** spike: scrolling gives ~54 fps; every 2nd frame (~27 fps of changes) halves disk use, assembler resamples to 30 fps */
  screencastEveryNthFrame: 2,
  /** Task 9 finding: the recorded viewport is the on-screen view at 1:1. Scaling a bigger emulated viewport into a smaller view
   *  makes the screencast contain the shrunken page (margins, wrong coordinates), so the viewport always equals the view. */
  viewportStrategy: 'match-view' as 'match-view',
  /** spike: a preload in sub-frames sees cross-origin iframe clicks (frame-relative coordinates) */
  iframeStrategy: 'subframe-preload' as 'subframe-preload' | 'point-only',
  /** spike: page, main-process and frame clocks agree within ~20 ms */
  clockSkewMs: 0,
  partition: 'persist:ai-editor-sites',
  flushIntervalMs: 1000,
  /** Debugging and tests only: keep raw/frames and frames.jsonl after the video is built (normally deleted to save ~66 MB per minute). */
  keepRawFrames: false,
  /** spike: without these an unfocused or covered window produces no frames and swallows input */
  electronSwitches: [
    'disable-backgrounding-occluded-windows',
    'disable-renderer-backgrounding',
    'disable-background-timer-throttling',
  ],
};
export type RecorderConfig = typeof RECORDER_DEFAULTS;
