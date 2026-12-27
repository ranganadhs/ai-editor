import { parseArgs } from 'node:util';
import { DEFAULTS } from './config';
import { checkTools } from './doctor';
import { runCommand } from './lib/exec';
import { realStageFns } from './engine/stages';
import { runPipeline, STAGES } from './pipeline';
import { STAGE_NAMES, type StageName } from './project/types';
import { approveScript } from './stages/rewrite';
import { recoverProject } from './recorder/recorder';
import { listProjects } from './projects/index';
import { parseRenderFlags, setProjectSettings } from './projects/settings';
import { formatTranscriptReview } from './review/format';
import { getTranscriptReview } from './review/readModels';
import { fixWord } from './review/transcript';

const USAGE = `usage:
  ai-editor doctor
  ai-editor process <project> [--from <stage>] [--auto] [--source auto|pixel] [--quality standard|high] [--spotlight on|off]
  ai-editor approve <project>
  ai-editor transcript <project>            show what was heard and which words are in doubt
  ai-editor fix <project> <wrong> <right>   correct a word everywhere in the transcript
  ai-editor projects <folder>               list recordings and projects with their status
  ai-editor recover <project-folder>   rebuild a recording that was interrupted
stages: ${STAGE_NAMES.join(', ')}`;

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
        options: { from: { type: 'string' }, auto: { type: 'boolean' }, source: { type: 'string' }, quality: { type: 'string' }, spotlight: { type: 'string' } },
      });
      const root = positionals[0];
      if (!root) return (console.error(USAGE), 2);
      if (values.from && !STAGES.includes(values.from as StageName)) {
        console.error(`unknown stage '${values.from}'. stages: ${STAGE_NAMES.join(', ')}`);
        return 2;
      }
      const flags = parseRenderFlags(values);
      if (!flags.ok) return (console.error(flags.message), 2);
      if (Object.keys(flags.patch).length) await setProjectSettings(root, flags.patch);
      const result = await runPipeline(
        root,
        { from: values.from as StageName | undefined, auto: values.auto },
        realStageFns,
        (e) => {
          if (e.type === 'stage-start') console.log(`[${STAGES.indexOf(e.stage) + 1}/${STAGES.length}] ${e.stage}...`);
        },
      );
      if (result.stoppedForReview) {
        if (result.reviewKind === 'transcript') {
          console.log(`\nTranscript ready for review: ${result.reviewPath}`);
          console.log(`See what may be wrong:  ai-editor transcript "${root}"`);
          console.log(`Fix a word everywhere:   ai-editor fix "${root}" <wrong> <right>`);
          console.log(`Then continue:           ai-editor process "${root}" --from rewrite`);
        } else {
          console.log(`\nScript ready for review: ${result.reviewPath}`);
          console.log(`Edit it if needed, then run:\n  ai-editor approve "${root}" && ai-editor process "${root}" --from voice`);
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
    case 'transcript': {
      if (!rest[0]) return (console.error(USAGE), 2);
      console.log(formatTranscriptReview(await getTranscriptReview(rest[0])));
      return 0;
    }
    case 'fix': {
      const [root, wrong, right] = rest;
      if (!root || wrong === undefined || right === undefined) return (console.error(USAGE), 2);
      const changed = await fixWord(root, wrong, right);
      if (changed === 0) {
        console.error(`no word like "${wrong}" in the transcript`);
        return 1;
      }
      console.log(`changed ${changed} word(s): "${wrong}" -> "${right}". Continue with: ai-editor process "${root}" --from rewrite`);
      return 0;
    }
    case 'projects': {
      if (!rest[0]) return (console.error(USAGE), 2);
      const list = await listProjects(rest[0]);
      if (list.length === 0) console.log('no projects found');
      for (const x of list) {
        const d = x.srcDurationMs === null ? '--:--' : `${Math.floor(x.srcDurationMs / 60000)}:${String(Math.floor((x.srcDurationMs % 60000) / 1000)).padStart(2, '0')}`;
        console.log(`${x.status.padEnd(18)} ${d.padEnd(6)} ${x.name}  (${x.root})`);
      }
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
