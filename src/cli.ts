import { parseArgs } from 'node:util';
import { DEFAULTS } from './config';
import { checkTools } from './doctor';
import { runCommand } from './lib/exec';
import { runPipeline, STAGES, type StageFns } from './pipeline';
import { STAGE_NAMES, type StageName } from './project/types';
import { approveScript, runRewrite } from './stages/rewrite';
import { runRender } from './stages/render';
import { runRetime } from './stages/retime';
import { recoverProject } from './recorder/recorder';
import { runTranscribe } from './stages/transcribe';
import { runVoice } from './stages/voice';
import { runZoom } from './stages/zoom';

const USAGE = `usage:
  ai-editor doctor
  ai-editor process <project> [--from <stage>] [--auto]
  ai-editor approve <project>
  ai-editor recover <project-folder>   rebuild a recording that was interrupted
stages: ${STAGE_NAMES.join(', ')}`;

const realStages = (onStart: (s: StageName) => void): StageFns => {
  const wrap = (name: StageName, fn: (root: string) => Promise<unknown>) => async (root: string) => {
    onStart(name);
    return fn(root);
  };
  return {
    transcribe: wrap('transcribe', (r) => runTranscribe(r)),
    rewrite: wrap('rewrite', (r) => runRewrite(r)),
    voice: wrap('voice', (r) => runVoice(r)),
    retime: wrap('retime', runRetime),
    zoom: wrap('zoom', runZoom),
    render: wrap('render', runRender),
  };
};

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'doctor': {
      const checks = await checkTools(runCommand, fetch, DEFAULTS);
      for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : `  -> ${c.fix}`}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    case 'process': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { from: { type: 'string' }, auto: { type: 'boolean' } },
      });
      const root = positionals[0];
      if (!root) return (console.error(USAGE), 2);
      if (values.from && !STAGES.includes(values.from as StageName)) {
        console.error(`unknown stage '${values.from}'. stages: ${STAGE_NAMES.join(', ')}`);
        return 2;
      }
      const result = await runPipeline(
        root,
        { from: values.from as StageName | undefined, auto: values.auto },
        realStages((s) => console.log(`[${STAGES.indexOf(s) + 1}/${STAGES.length}] ${s}...`)),
      );
      if (result.stoppedForReview) {
        if (result.reviewKind === 'transcript') {
          console.log(`\nTranscript ready for review: ${result.reviewPath}`);
          console.log(`See what may be wrong:  ai-editor transcript "${root}"`);
          console.log(`Fix a word everywhere:   ai-editor fix "${root}" <wrong> <right>`);
          console.log(`Then continue:           ai-editor process "${root}" --from rewrite`);
        } else {
          console.log(`\nScript ready for review: ${result.reviewPath}`);
          console.log(`Edit it if needed, then run:\n  ai-editor approve ${root} && ai-editor process ${root} --from voice`);
        }
        return 0;
      }
      console.log(`\ndone. ran: ${result.ran.join(', ')}`);
      return 0;
    }
    case 'approve': {
      if (!rest[0]) return (console.error(USAGE), 2);
      await approveScript(rest[0]);
      console.log('script approved');
      return 0;
    }
    case 'recover': {
      if (!rest[0]) return (console.error(USAGE), 2);
      const { root, meta, warnings } = await recoverProject(rest[0]);
      console.log(`recovered ${root} (${Math.round(meta.srcDurationMs / 1000)} s of video)`);
      for (const w of warnings) console.log(`warning: ${w}`);
      return 0;
    }
    default:
      console.error(USAGE);
      return command ? 2 : 0;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
