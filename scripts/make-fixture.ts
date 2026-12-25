import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCommand } from '../src/lib/exec';
import { probe } from '../src/lib/ffmpeg';
import { projectPaths } from '../src/project/paths';
import { writeJson } from '../src/project/store';
import type { ProjectMeta, RecEvent } from '../src/project/types';

const SPEECH =
  'So um, today I will, uh, show you how to add a student in the Acme Dashboard. ' +
  'So first we, we click on this button here. ' +
  'Then uh we type the name of the student in this field, and um, we click save. ' +
  'After that it goes to the students list, and uh you can see the new student in the list, ' +
  'so yeah, that is how it works.';

async function must(cmd: string, args: string[]) {
  const r = await runCommand(cmd, args);
  if (r.code !== 0) throw new Error(`${cmd} failed (${r.code}): ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
}

// No text labels: Homebrew's ffmpeg build has no drawtext filter. Scenes differ by color and boxes.
async function makeVideo(out: string) {
  const sceneA = [
    'drawbox=x=900:y=80:w=180:h=44:color=0x2563EB:t=fill',
    'drawbox=x=400:y=300:w=480:h=44:color=0x6B7280:t=3',
    'drawbox=x=1000:y=420:w=120:h=44:color=0x16A34A:t=fill',
  ].join(',');
  const sceneB = [
    'drawbox=x=100:y=200:w=1000:h=48:color=0x9CA3AF:t=3',
  ].join(',');
  await must('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0xF4F6FA:s=1280x720:r=30:d=14',
    '-f', 'lavfi', '-i', 'color=c=0xFFF7ED:s=1280x720:r=30:d=10',
    '-filter_complex', `[0:v]${sceneA}[a];[1:v]${sceneB}[b];[a][b]concat=n=2:v=1:a=0[v]`,
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', out,
  ]);
}

async function makeSpeech(out: string) {
  const aiff = join(tmpdir(), `dp-fixture-${process.pid}.aiff`);
  let r = await runCommand('say', ['-v', 'Samantha', '-o', aiff, SPEECH]);
  if (r.code !== 0) r = await runCommand('say', ['-o', aiff, SPEECH]);
  if (r.code !== 0) throw new Error(`say failed: ${r.stderr.trim()}`);
  await must('ffmpeg', ['-y', '-i', aiff, '-ar', '16000', '-ac', '1', '-sample_fmt', 's16', out]);
  await rm(aiff, { force: true });
}

function makeEvents(): RecEvent[] {
  const path = [
    { t: 0, x: 200, y: 200 },
    { t: 5000, x: 990, y: 102 },
    { t: 8000, x: 640, y: 322 },
    { t: 12_500, x: 1060, y: 442 },
    { t: 17_000, x: 600, y: 224 },
    { t: 24_000, x: 600, y: 224 },
  ];
  const events: RecEvent[] = [];
  for (let t = 0; t <= 24_000; t += 100) {
    const i = Math.max(0, path.findIndex((p) => p.t > t) - 1);
    const a = path[Math.min(i, path.length - 2)];
    const b = path[Math.min(i, path.length - 2) + 1];
    const p = Math.min(1, (t - a.t) / (b.t - a.t));
    events.push({ t, type: 'move', x: Math.round(a.x + (b.x - a.x) * p), y: Math.round(a.y + (b.y - a.y) * p) });
  }
  events.push(
    { t: 5000, type: 'click', x: 990, y: 102, box: { x: 900, y: 80, w: 180, h: 44 }, selector: 'button#add-student', text: 'Add Student' },
    { t: 8000, type: 'type-start', box: { x: 400, y: 300, w: 480, h: 44 }, selector: 'input#student-name' },
    { t: 11_000, type: 'type-end' },
    { t: 12_500, type: 'click', x: 1060, y: 442, box: { x: 1000, y: 420, w: 120, h: 44 }, selector: 'button#save', text: 'Save' },
    { t: 14_000, type: 'navigate', url: '/students' },
    { t: 17_000, type: 'click', x: 600, y: 224, box: { x: 100, y: 200, w: 1000, h: 48 }, selector: 'tr.row', text: 'Sample Student' },
    { t: 20_000, type: 'scroll', dy: 120 },
  );
  return events.sort((a, b) => a.t - b.t);
}

export async function makeFixture(dir: string): Promise<void> {
  const p = projectPaths(dir);
  await mkdir(join(p.root, 'raw'), { recursive: true });
  await makeVideo(p.video);
  await makeSpeech(p.mic);
  await writeFile(p.events, makeEvents().map((e) => JSON.stringify(e)).join('\n') + '\n');
  const { durationMs } = await probe(p.video);
  const meta: ProjectMeta = {
    version: 1,
    viewport: { width: 1280, height: 720, dpr: 1 },
    fps: 30,
    srcDurationMs: durationMs,
    glossary: [
      { term: 'Acme Dashboard', spoken: 'Acme Dashboard' },
      { term: 'Gradebook', spoken: 'Grade book' },
    ],
    stages: {},
  };
  await writeJson(p.meta, meta);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? 'fixtures/generated/acme-demo';
  makeFixture(dir).then(
    () => console.log(`fixture written to ${dir}`),
    (e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
