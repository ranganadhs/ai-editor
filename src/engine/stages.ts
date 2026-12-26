import type { StageFns } from '../pipeline';
import { runRender } from '../stages/render';
import { runRetime } from '../stages/retime';
import { runRewrite } from '../stages/rewrite';
import { runTranscribe } from '../stages/transcribe';
import { runVoice } from '../stages/voice';
import { runZoom } from '../stages/zoom';

/** The real stage implementations, wired to their progress reporting. Used by the CLI and the app. */
export const realStageFns: StageFns = {
  transcribe: (root, ctx) => runTranscribe(root, undefined, undefined, ctx.report, ctx.signal),
  rewrite: (root, ctx) => runRewrite(root, undefined, undefined, ctx.report, ctx.signal),
  voice: (root, ctx) => runVoice(root, undefined, ctx.report, ctx.signal),
  retime: (root) => runRetime(root),
  zoom: (root) => runZoom(root),
  render: (root, ctx) => runRender(root, ctx.report, ctx.signal),
};
