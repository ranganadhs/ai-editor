import { DEFAULTS } from './config';
import { checkTools } from './doctor';
import { runCommand } from './lib/exec';

async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  switch (command) {
    case 'doctor': {
      const checks = await checkTools(runCommand, fetch, DEFAULTS);
      for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : `  -> ${c.fix}`}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    default:
      console.error('usage: demo-polish doctor | process <project> | approve <project>');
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
