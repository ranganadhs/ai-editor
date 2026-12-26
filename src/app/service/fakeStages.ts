import { mkdir } from 'node:fs/promises';
import { runCommand } from '../../lib/exec';
import type { StageFns } from '../../pipeline';
import { projectPaths } from '../../project/paths';
import { readJson, writeJson } from '../../project/store';
import { ScriptSchema, TranscriptSchema } from '../../project/types';

/**
 * Stage functions that do no model work, for smoke runs of the window (`AI_EDITOR_FAKE_STAGES=1`).
 * They produce just enough real output (script, time map, zoom plan, a short playable clip) for every screen to
 * show something. Never used unless that variable is set.
 */
export function fakeStageFns(): StageFns {
  return {
    // a fresh recording has nothing in it: "nothing was spoken", unless a transcript is already there (test projects)
    transcribe: async (root) => {
      const p = projectPaths(root);
      const existing = await readJson(p.transcript, TranscriptSchema).catch(() => null);
      if (!existing) await writeJson(p.transcript, { words: [] });
    },
    rewrite: async (root) => {
      const p = projectPaths(root);
      const { words } = await readJson(p.transcript, TranscriptSchema);
      const text = words.map((w) => w.text).join(' ');
      await writeJson(p.script, {
        status: 'draft',
        beats: words.length
          ? [{ id: 0, text, srcStart: words[0].start, srcEnd: words[words.length - 1].end, source: 'llm', flags: [], raw: text }]
          : [],
      });
    },
    voice: async () => {},
    retime: async (root) => {
      const p = projectPaths(root);
      const script = await readJson(p.script, ScriptSchema);
      const total = script.beats.length ? Math.max(...script.beats.map((b) => b.srcEnd)) : 1000;
      await writeJson(p.timeMap, {
        segments: script.beats.map((b) => ({ kind: 'beat', beatId: b.id, srcStart: b.srcStart, srcEnd: b.srcEnd, outStart: b.srcStart, outEnd: b.srcEnd, speed: 1, hold: 0 })),
        totalOutMs: total,
      });
    },
    zoom: async (root) => {
      const c = { cx: 640, cy: 360 };
      await writeJson(projectPaths(root).zoomPlan, {
        keyframes: [{ t: 200, scale: 1, ...c }, { t: 500, scale: 2, cx: 400, cy: 300 }, { t: 1200, scale: 2, cx: 400, cy: 300 }, { t: 1500, scale: 1, ...c }],
        crossfades: [],
      });
    },
    render: async (root) => {
      const p = projectPaths(root);
      await mkdir(p.outDir, { recursive: true });
      const r = await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=2', '-pix_fmt', 'yuv420p', p.final]);
      if (r.code !== 0) throw new Error(`could not make the sample clip: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`);
    },
  };
}
