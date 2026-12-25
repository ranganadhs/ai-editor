# Demo Polish — Plan 1: Pipeline CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A command-line tool that takes a project folder (video + mic audio + event log) and produces a finished MP4: cleaned narration in a local synthetic voice, retimed video, auto-zooms on clicks, cross-fades on page changes.

**Architecture:** Stages are pure transforms between files in the project folder (`transcribe → rewrite → voice → retime → zoom → render`). Time-map, zoom planning and per-frame compositing math are pure, tested functions. Rendering draws each output frame on a canvas in a hidden Electron window and pipes JPEG frames to FFmpeg. Speech, LLM and TTS run as local tools (whisper.cpp, Ollama, a Kokoro Python helper).

**Tech Stack:** TypeScript (ESM, Node 20+), Vitest, zod, esbuild, Electron (render only), `ollama` npm client, whisper.cpp `whisper-cli`, Kokoro-ONNX via a Python helper, FFmpeg/ffprobe on PATH.

**Spec:** `docs/superpowers/specs/2026-12-25-demo-polish-design.md`. Plans 2 (recorder), 3 (app UI) and 4 (polish, packaging) come after this one and are written once this one's results are known.

## Global Constraints

- No paid or metered API anywhere; everything runs locally, offline after model download.
- Only permissive licenses (MIT, Apache-2.0, BSD) for bundled models, engines and FFmpeg builds; verify before pinning (Task 11).
- macOS on Apple Silicon first.
- Spoken input is English, mostly Indian accent. No subtitles anywhere.
- Default viewport 1920x1080; output 30 fps, H.264 + AAC MP4; original mic audio is not mixed into the output.
- Time-map: speed clamp 0.6x–1.6x; gaps up to 2 s at real speed then 3x; idle gaps (no events) over 1.5 s cut to 500 ms.
- Zoom: scale 1.3x–2.5x; events within 2000 ms merge into one zoom; hold 1500 ms after the last event; cross-fade 250 ms on navigation.
- Sync tolerance: each click's zoom lands within 150 ms of the narration beat covering it.
- All timestamps are milliseconds on one clock, from recording start.
- Repo is personal: no company or employer product names in any file, fixture, comment or commit message. Use neutral names ("Acme Dashboard"). Commit messages carry no co-author trailer. Never add a git remote; the owner adds one pointing at their own GitHub account later.

## Review Focus

Input classes the spec implies but no feature task would otherwise exercise, most likely first:

1. Recording with no click/type events (or only mouse moves): no zooms, video still renders at 1.0x. *(Task 3, Task 10)*
2. A click or field near a viewport edge/corner: zoom window stays inside the frame, no empty borders. *(Task 3)*
3. The LLM returns invalid JSON, wrong ids, or empty text: one retry, then fall back to a lightly cleaned transcript, flagged for review. *(Task 7)*
4. Narration far longer or shorter than its source span (0.4 s of video, 6 s of speech): hold/clamp rules, no NaN or negative durations; zero beats at all still yields a valid map. *(Task 2)*
5. A required tool or model is missing, or Ollama is not running: error names exactly what is missing and the command to fix it. *(Task 1, stage tasks)*

---

## File Structure

```
package.json  tsconfig.json  vitest.config.ts  .gitignore
src/
  cli.ts                  # arg parsing -> doctor | process | approve
  config.ts               # DEFAULTS: model paths, ollama model, voice, fps
  doctor.ts               # tool/model preflight
  pipeline.ts             # stage order, status, review gate, runPipeline
  lib/exec.ts             # runCommand(cmd,args) -> {stdout,stderr,code}
  lib/ffmpeg.ts           # probe, extractFrames, audio prep, encode helpers
  project/types.ts        # all shared types + zod schemas
  project/paths.ts        # projectPaths(root)
  project/store.ts        # readJson/writeJson/readEvents with zod
  stages/transcribe.ts  rewrite.ts  voice.ts  retime.ts  zoom.ts  render.ts
  core/timemap.ts         # buildTimeMap, srcToOut, outToSrc, remapEvents
  core/zoomplan.ts        # planZoom, zoomAt
  core/compositor.ts      # frameState (pure per-frame draw state)
  core/guard.ts           # findUnsupportedTerms, basicClean
  render/main.ts preload.ts page.ts page.html   # Electron hidden window
tools/tts/synth.py  tools/tts/requirements.txt
scripts/make-fixture.ts  scripts/fetch-models.sh
tests/...                 # mirrors src/
```

---

### Task 1: Scaffold, shared types, project store, doctor

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/config.ts`, `src/project/{types,paths,store}.ts`, `src/lib/exec.ts`, `src/doctor.ts`, `src/cli.ts`
- Test: `tests/project/store.test.ts`, `tests/doctor.test.ts`

**Interfaces:**
- Produces (`src/project/types.ts`, each with a matching zod schema `XSchema`):
  `Ms = number`; `Box {x,y,w,h}`; `RecEvent` = union of `{t,type:'move',x,y}`, `{t,type:'click',x,y,box:Box|null,selector:string|null,text:string|null}`, `{t,type:'type-start',box:Box|null,selector:string|null}`, `{t,type:'type-end'}`, `{t,type:'scroll',dy}`, `{t,type:'navigate',url}`; `GlossaryEntry {term, spoken?}`; `ProjectMeta {version:1, viewport:{width,height,dpr}, fps:number, srcDurationMs:number, glossary:GlossaryEntry[], stages:Partial<Record<StageName,{doneAt:string}>>}`; `Word {text,start,end}`; `Transcript {words:Word[]}`; `Beat {id,text,srcStart,srcEnd}`; `Script {status:'draft'|'approved', beats:(Beat&{source:'llm'|'fallback',flags:string[]})[]}`; `VoiceManifest {beats:{id,file,durationMs}[]}`; `Segment {kind:'beat'|'gap',beatId?,srcStart,srcEnd,outStart,outEnd,speed,hold}`; `TimeMap {segments:Segment[], totalOutMs}`; `ZoomKeyframe {t,scale,cx,cy}`; `ZoomPlan {keyframes:ZoomKeyframe[], crossfades:{t,durationMs}[]}`; `StageName = 'transcribe'|'rewrite'|'voice'|'retime'|'zoom'|'render'`.
- Produces: `projectPaths(root): {meta, video, mic, events, transcript, script, voiceDir, voiceManifest, timeMap, zoomPlan, framesDir, narration, outDir, final}` (absolute paths); `readJson<T>(path, schema): Promise<T>`, `writeJson(path, value): Promise<void>` (creates parent dirs); `readEvents(path): Promise<RecEvent[]>` (JSONL, sorted by `t`); `runCommand(cmd, args, opts?): Promise<{stdout:string,stderr:string,code:number}>` (never throws on non-zero); `checkTools(run: typeof runCommand, fetchFn: typeof fetch, cfg: typeof DEFAULTS): Promise<{name:string,ok:boolean,fix:string}[]>`.

- [ ] **Step 1: Scaffold.** `git init` is already done. Create the files above with ESM (`"type":"module"`), scripts `test` (vitest run), `build:render` (esbuild, see Task 9), `cli` (`tsx src/cli.ts`). `.gitignore`: `node_modules`, `dist`, `models/`, `tools/tts/.venv`, `notes/`, `fixtures/generated/`, `*.log`. `DEFAULTS` in `src/config.ts`: `fps:30`, `whisperModel:'models/whisper/ggml-small.en.bin'`, `ollamaModel:'qwen2.5:7b-instruct'`, `ollamaHost:'http://127.0.0.1:11434'`, `ttsVoice:'af_sarah'`, `ttsModelDir:'models/kokoro'`. (Model defaults are placeholders until Task 11 pins them.)
- [ ] **Step 2: Write failing tests** in `tests/project/store.test.ts`: `readEvents sorts by t and rejects an event with unknown type`; `writeJson then readJson round-trips a Transcript and creates parent dirs`; `readJson throws a message containing the file path when schema validation fails`. In `tests/doctor.test.ts` with a fake `run`/`fetchFn`: `reports ffmpeg missing with fix "brew install ffmpeg"`, `reports whisper-cli missing with fix "brew install whisper-cpp"`, `reports ollama unreachable with fix "ollama serve"`, `reports model file missing with the path`, `all ok when everything present`.
- [ ] **Step 3: Run** `npx vitest run` — Expected: FAIL (modules not found).
- [ ] **Step 4: Implement** types/paths/store/exec/doctor/cli (`cli.ts doctor` prints one line per check, exit 1 if any fail). `checkTools` probes `ffmpeg -version`, `ffprobe -version`, `whisper-cli --help`, `GET {ollamaHost}/api/tags` (and that `ollamaModel` is listed), the whisper model file, the Kokoro model files, and `tools/tts/.venv/bin/python -c "import kokoro_onnx"`.
- [ ] **Step 5: Run** `npx vitest run` — Expected: PASS.
- [ ] **Step 6: Commit** (include the existing design doc and this plan):
```bash
git add -A && git commit -m "chore: scaffold project, shared types, store, doctor"
```

---

### Task 2: Time map (retiming)

**Files:** Create `src/core/timemap.ts`; Test `tests/core/timemap.test.ts`

**Interfaces:**
- Consumes: `Beat`, `RecEvent`, `TimeMap`, `Segment` from `project/types`.
- Produces:
  `TimeMapOptions {minSpeed,maxSpeed,idleTrimThresholdMs,idleKeepMs,gapRealtimeMs,gapSpeed}`; `DEFAULT_TIMEMAP = {minSpeed:0.6,maxSpeed:1.6,idleTrimThresholdMs:1500,idleKeepMs:500,gapRealtimeMs:2000,gapSpeed:3}`;
  `buildTimeMap(input:{beats:Beat[]; narrationMs:Record<number,number>; events:RecEvent[]; srcDurationMs:number}, opts?:Partial<TimeMapOptions>): TimeMap`;
  `srcToOut(map:TimeMap, srcMs:number): number`; `outToSrc(map:TimeMap, outMs:number): number` (clamps to segment source range, so hold time returns the segment's `srcEnd`); `remapEvents(events:RecEvent[], map:TimeMap): RecEvent[]` (each `t` through `srcToOut`, order preserved).

Rules to implement (the algorithm the tests do not determine): segments cover `[0,srcDurationMs]` contiguously, alternating gaps and beats by source order. **Beat:** `s = srcLen/narration`; if `s` in `[minSpeed,maxSpeed]` → speed `s`, `outLen = narration`; if `s > maxSpeed` → speed `maxSpeed`, `outLen = srcLen/maxSpeed` (narration ends early, silence pads); if `s < minSpeed` → speed `minSpeed`, video plays `srcLen/minSpeed`, then `hold = narration - srcLen/minSpeed` so `outLen = narration`. **Gap** of length `g`: `g ≤ idleTrimThresholdMs` → speed 1; else if no event has `t` inside the gap → one segment of `idleKeepMs` (speed `g/idleKeepMs`); else if `g ≤ gapRealtimeMs` → speed 1; else two segments: first `gapRealtimeMs` at speed 1, remainder at `gapSpeed`. `outStart/outEnd` accumulate; `totalOutMs` is the last `outEnd`. A segment's out length = `(srcEnd-srcStart)/speed + hold`.

- [ ] **Step 1: Write failing tests** (`buildTimeMap` default options; beat helper `b(id,start,end)`):
  - `beat at natural pace`: src 1000–5000, narration 4000 → one beat segment, `speed` 1, `outEnd-outStart` 4000, `hold` 0.
  - `shorter narration within clamp speeds up`: src 4000, narration 3000 → `speed` ≈ 1.3333, out length 3000.
  - `much shorter narration clamps at 1.6x`: src 4000, narration 1000 → `speed` 1.6, out length 2500.
  - `much longer narration holds`: src 1000–1400, narration 6000 → `speed` 0.6, `hold` ≈ 5333.3, out length 6000, `srcToOut(map,1400)` ≈ `outStart+666.7`, `outToSrc(map,outStart+6000)` = 1400, no NaN anywhere.
  - `gap 1000 ms stays real speed`; `idle gap 3000 ms with no events becomes 500 ms`; `gap 5000 ms with an event becomes 2000 + 1000 = 3000 ms`.
  - `zero beats and no events still gives totalOutMs > 0`.
  - `segments are contiguous in source and srcToOut is non-decreasing across 50 sampled times`.
  - `remapEvents maps a click inside a sped-up beat to the expected out time and keeps order`.
- [ ] **Step 2: Run** `npx vitest run tests/core/timemap.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** per the rules above in `src/core/timemap.ts`. `srcToOut`/`outToSrc` binary-search the segment, then interpolate linearly (video part only; hold → clamp).
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: time map for retiming narration and gaps"`

---

### Task 3: Zoom planner

**Files:** Create `src/core/zoomplan.ts`; Test `tests/core/zoomplan.test.ts`

**Interfaces:**
- Consumes: `RecEvent` (already in **output** time), `ZoomPlan`, `ZoomKeyframe`.
- Produces: `ZoomOptions {minScale:1.3,maxScale:2.5,boxWidthFraction:0.35,fallbackScale:1.6,mergeWindowMs:2000,holdMs:1500,leadMs:400,panMs:300,outMs:500,crossfadeMs:250}` (`DEFAULT_ZOOM`); `planZoom(events:RecEvent[], viewport:{width:number;height:number}, opts?:Partial<ZoomOptions>): ZoomPlan`; `zoomAt(plan:ZoomPlan, tMs:number, viewport:{width:number;height:number}): {scale:number;cx:number;cy:number}` (before the first/after the last keyframe and with no keyframes → `{scale:1, cx:width/2, cy:height/2}`; between keyframes interpolate with easeInOutCubic).

Rules (not determined by tests): targets are `click` and `type-start` events. Scale = `clamp(boxWidthFraction*vw/box.w, minScale, maxScale)` then `min(scale, 0.5*vh/box.h)` (floor again at `minScale`); no box → `fallbackScale` at the point. Center = box center (or click point), clamped so the visible window `[cx±vw/(2·scale), cy±vh/(2·scale)]` stays inside the viewport. Targets whose gap to the previous target ≤ `mergeWindowMs` join the group. Group keyframes: `{t:t0-leadMs, scale 1, center of viewport}`, `{t:t0, target}`; for each later target `{t:ti-panMs, previous target}`, `{t:ti, new target}`; then `{t:tLast+holdMs, last target}`, `{t:tLast+holdMs+outMs, scale 1, viewport center}`. A `navigate` event at `tn` adds `{t:tn, durationMs:crossfadeMs}` to `crossfades` and, if a group is active, cuts it: its closing keyframes end at or before `tn` (scale 1 by `tn`). Keyframe times are clamped to ≥ 0 and strictly increasing.

- [ ] **Step 1: Write failing tests** (viewport 1920x1080):
  - `single click with box`: box `{x:900,y:500,w:300,h:60}` at 5000 → keyframes `[{4600,1,960,540},{5000,2.24,1050,530},{6500,2.24,1050,530},{7000,1,960,540}]`.
  - `click without box`: scale 1.6 centered on the point.
  - `corner click clamps the window`: box `{x:1850,y:1040,w:60,h:30}` → scale 2.5, `cx` 1536, `cy` 864.
  - `two clicks 1200 ms apart merge`: exactly two keyframes have scale 1 (start and end), and a pan keyframe exists at `t2-300`.
  - `two clicks 5000 ms apart do not merge`: four keyframes with scale 1.
  - `navigation cuts the group`: click 5000, navigate 6000 → last keyframe `t ≤ 6000` with scale 1, `crossfades` = `[{t:6000,durationMs:250}]`.
  - `type-start with box zooms like a click`; `scroll and move events produce no keyframes`; `no events → keyframes [] and zoomAt(...,1234) = {1,960,540}`.
  - `zoomAt is monotone in scale between two keyframes and hits keyframe values exactly at keyframe times`.
- [ ] **Step 2: Run** `npx vitest run tests/core/zoomplan.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `planZoom`, `zoomAt`, `easeInOutCubic` in `src/core/zoomplan.ts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: zoom planner and sampler"`

---

### Task 4: Compositor frame state

**Files:** Create `src/core/compositor.ts`; Test `tests/core/compositor.test.ts`

**Interfaces:**
- Consumes: `TimeMap`, `outToSrc` (Task 2); `ZoomPlan`, `zoomAt` (Task 3); `RecEvent` in output time.
- Produces: `RenderJob {viewport:{width;height}; fps:number; totalOutMs:number; srcFrameCount:number; timeMap:TimeMap; zoomPlan:ZoomPlan; events:RecEvent[]; framesDir:string}`; `FrameState {srcFrame:number; scale:number; cx:number; cy:number; cursor:{x:number;y:number}|null; ripples:{x:number;y:number;progress:number}[]; fade:{fromSrcFrame:number;alpha:number}|null}`; `frameState(job:RenderJob, outFrame:number): FrameState`; `totalFrames(job:RenderJob): number` (`ceil(totalOutMs*fps/1000)`).

Rules: output time `t = outFrame*1000/fps`; `srcFrame = clamp(round(outToSrc(t)*fps/1000), 0, srcFrameCount-1)` (frames are 0-based, extracted at `fps`); cursor = linear interpolation between surrounding `move`/`click` positions (null before the first one); a ripple exists for each `click` with `0 ≤ t-click.t < 400`, `progress=(t-click.t)/400`; `fade` is active for a crossfade `{t:tn,durationMs}` when `0 ≤ t-tn < durationMs`: `fromSrcFrame` = source frame just before the navigation (`outToSrc(tn)` minus one frame), `alpha = 1-(t-tn)/durationMs`.

- [ ] **Step 1: Write failing tests** with a hand-built `RenderJob` (viewport 1280x720, fps 30, identity-ish timeMap of one 10 000 ms gap segment at speed 1):
  - `srcFrame follows outToSrc`: outFrame 30 → `srcFrame` 30; outFrame beyond the end clamps to `srcFrameCount-1`.
  - `cursor is null before first move and interpolates halfway between two moves`.
  - `ripple progress 0.5 at 200 ms after a click; none at 400 ms`.
  - `crossfade alpha 1 at the navigation frame and 0.5 at +125 ms; null after 250 ms`.
  - `scale/cx/cy equal zoomAt at the frame time`; `totalFrames for 10 000 ms at 30 fps is 300`.
- [ ] **Step 2: Run** `npx vitest run tests/core/compositor.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** in `src/core/compositor.ts` (pure, no DOM/Electron imports so the browser bundle and tests share it).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: per-frame compositor state"`

---

### Task 5: Fixture generator

**Files:** Create `scripts/make-fixture.ts`; Test `tests/fixture.test.ts`

**Interfaces:**
- Produces: `makeFixture(dir:string): Promise<void>` writing a valid project folder: `project.json` (`viewport 1280x720 dpr 1`, `fps 30`, `srcDurationMs` read from the video via ffprobe, glossary `[{term:'Acme Dashboard', spoken:'Acme Dashboard'},{term:'Gradebook',spoken:'Grade book'}]`), `raw/video.mp4` (24 s, 30 fps), `raw/mic.wav` (mono 16-bit, 16 kHz, synthesized messy speech), `raw/events.jsonl`. Fixture content is generic and fictional (a fake "Acme Dashboard" school-style admin site).

Content: video via FFmpeg `lavfi` — scene 1 (0–14 s) light background with `drawtext` "Acme Dashboard — Students" and `drawbox` buttons at `{x:900,y:80,w:180,h:44}` ("Add Student") and a text field `{x:400,y:300,w:480,h:44}`; scene 2 (14–24 s) different color, "Students list", row box `{x:100,y:200,w:1000,h:48}`; concatenated. Fonts: `/System/Library/Fonts/Supplemental/Arial.ttf`. Speech: macOS `say -v Samantha` of a script containing fillers ("so um, today I will, uh, show you how to add a student, so first we click on this button ..."), converted with FFmpeg to 16 kHz mono wav. Events: moves every 100 ms along a path, click "Add Student" at 5000, `type-start` field at 8000, `type-end` 11000, click Save `{x:1000,y:420,w:120,h:44}` at 12500, `navigate` `/students` at 14000, click row at 17000, scroll at 20000.

- [ ] **Step 1: Write failing test** (`describe.skipIf(!process.env.RUN_INTEGRATION)`): after `makeFixture(tmp)`, `readJson(meta, ProjectMetaSchema)` parses; `ffprobe` reports video 1280x720 and duration within 100 ms of `srcDurationMs`; `mic.wav` is 16 kHz mono; `readEvents` returns 9+ events including exactly one `navigate`.
- [ ] **Step 2: Run** `RUN_INTEGRATION=1 npx vitest run tests/fixture.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `makeFixture`; add an npm script `fixture` that writes to `fixtures/generated/acme-demo`.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: synthetic fixture project generator"`

---

### Task 6: Transcribe stage

**Files:** Create `src/stages/transcribe.ts`, `scripts/fetch-models.sh` (whisper part); Test `tests/stages/transcribe.test.ts`

**Interfaces:**
- Consumes: `runCommand`, `projectPaths`, `Transcript`, `GlossaryEntry`.
- Produces: `parseWhisperJson(json:unknown): Word[]`; `glossaryPrompt(glossary:GlossaryEntry[]): string`; `runTranscribe(root:string, run?:typeof runCommand): Promise<Transcript>` (writes `work/transcript.json`).

Command (verified against whisper.cpp CLI docs): `ffmpeg -y -i raw/mic.wav -ar 16000 -ac 1 work/audio16k.wav`, then `whisper-cli -m <model> -f work/audio16k.wav -l en -ml 1 -sow -oj -of work/whisper --prompt "<glossaryPrompt>"`. Output `work/whisper.json` has `transcription[]` with `offsets.from/to` (ms) and `text`.

- [ ] **Step 1: Write failing tests:** `parseWhisperJson trims text and maps offsets to start/end ms`; `drops [BLANK_AUDIO] and (music) tokens`; `merges a punctuation-only token into the previous word`; `glossaryPrompt("Acme Dashboard","Gradebook") === "Acme Dashboard, Gradebook."`; `runTranscribe throws a message naming "whisper-cli" and the fix when the command exits 127` (fake runner).
- [ ] **Step 2: Run** `npx vitest run tests/stages/transcribe.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** `fetch-models.sh` downloads `ggml-small.en.bin` into `models/whisper/` (URL from the whisper.cpp models README; check the license line).
- [ ] **Step 4: Run** — Expected: PASS. Integration (gated): `RUN_INTEGRATION=1` run on the fixture returns >10 words with non-decreasing `start`.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: transcribe stage via whisper.cpp"`

---

### Task 7: Rewrite stage (script cleanup + review gate)

**Files:** Create `src/stages/rewrite.ts`, `src/core/guard.ts`; Test `tests/core/guard.test.ts`, `tests/stages/rewrite.test.ts`

**Interfaces:**
- Consumes: `Transcript`, `RecEvent`, `GlossaryEntry`, `Script`, `Beat`.
- Produces: `Utterance {id:number;srcStart:number;srcEnd:number;text:string}`; `parseUtterances(words:Word[], pauseMs?:number /*700*/): Utterance[]` (ids from 0; split where the gap between consecutive words exceeds `pauseMs` or at 30 words); `ChatFn = (req:{system:string;user:string;schema:object}) => Promise<string>`; `ollamaChat(model:string, host:string): ChatFn` (uses `new Ollama({host}).chat({model, messages, format: schema, stream:false, options:{temperature:0}})` and returns `message.content`); `eventContext(u:Utterance, events:RecEvent[]): string[]` (click texts and navigate URLs within `[srcStart-500, srcEnd+500]`); `rewriteScript(args:{utterances:Utterance[]; events:RecEvent[]; glossary:GlossaryEntry[]; chat:ChatFn}): Promise<Script>`; `runRewrite(root:string, chat:ChatFn): Promise<Script>` (writes `work/script.json`, `status:'draft'`); `approveScript(root:string): Promise<void>` (sets `status:'approved'`); guard: `findUnsupportedTerms(cleaned:string, support:string[]): string[]`; `basicClean(raw:string): string`.

Rules: the LLM system prompt requires: keep meaning and order, remove fillers and false starts, fix grammar, use `eventContext` to make vague references precise, never add features, names or claims not in the transcript, events or glossary. Schema: `{beats:[{id:integer, text:string}]}` built with zod + `zod-to-json-schema`. Validation: ids must be exactly the input ids (any order); empty `text` drops that utterance's beat. On invalid JSON/ids → retry once → fallback: every beat is `basicClean(raw)` (removes `um|uh|uhh|er|ah|hmm` tokens and repeated words, trims, capitalizes, ensures final period) with `source:'fallback'`. LLM beats with `findUnsupportedTerms ≠ []` keep `source:'llm'` and get `flags:['unsupported: Payroll']`. `findUnsupportedTerms`: tokens of `cleaned` that are capitalized and not sentence-initial, or contain a digit, whose lowercase form is not a token of any `support` string.

- [ ] **Step 1: Write failing tests:** guard — `flags Payroll in "Open the Payroll tab" when support lacks it`; `allows Billing when support contains "billing"`; `ignores sentence-initial capitals`; `basicClean("um so uh we we click save")` → `"So we click save."`. Utterances — `splits where a pause exceeds 700 ms`; `splits long runs at 30 words`. Rewrite (fake `chat`) — `maps llm output to beats with source spans from the utterances`; `drops a beat with empty text`; `invalid JSON twice → fallback beats, source 'fallback'`; `wrong ids → fallback`; `retry succeeds on the second try → source 'llm'`; `unsupported term is flagged but kept`; `the user prompt includes the clicked button text from eventContext`; `empty transcript → script with zero beats`; `runRewrite writes status 'draft'; approveScript sets 'approved'`.
- [ ] **Step 2: Run** `npx vitest run tests/core/guard.test.ts tests/stages/rewrite.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS. If Ollama is not reachable, `ollamaChat` rejects with a message containing `ollama serve` and the model name with `ollama pull <model>` (covered by one test using a fake client).
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: script rewrite stage with guard and review gate"`

---

### Task 8: Voice stage (local TTS)

**Files:** Create `src/stages/voice.ts`, `tools/tts/synth.py`, `tools/tts/requirements.txt`, model download lines in `scripts/fetch-models.sh`; Test `tests/stages/voice.test.ts`

**Interfaces:**
- Consumes: `Script`, `GlossaryEntry`, `VoiceManifest`.
- Produces: `applyPronunciation(text:string, glossary:GlossaryEntry[]): string` (replace each `term` that has a `spoken` value with it; whole-word, case-insensitive, longest term first); `wavDurationMs(buf:Buffer): number` (RIFF header: `dataSize / byteRate * 1000`); `runVoice(root:string): Promise<VoiceManifest>` (requires `script.status==='approved'`, otherwise throws "script not approved — run: demo-polish approve <project>"; writes `work/voice/<id>.wav` and `work/voice/manifest.json`).

Sidecar protocol: Python reads JSON lines `{id,text,out}` from stdin and for each writes a 16-bit mono wav and replies `{id,ok:true}` or `{id,ok:false,error}` as a JSON line; uses `kokoro_onnx.Kokoro(model, voices).create(text, voice=<voice>, speed=1.0, lang="en-us")` and `soundfile.write(out, samples, 24000)`. Model files `kokoro-v1.0.onnx` and `voices-v1.0.bin` go to `models/kokoro/` (URLs in the kokoro-onnx README). `requirements.txt`: `kokoro-onnx`, `soundfile`. Create the venv at `tools/tts/.venv` (`uv venv` or `python3 -m venv`).

- [ ] **Step 1: Write failing tests:** `applyPronunciation respells Gradebook as "Grade book" case-insensitively, whole word only`; `longest term wins ("Acme Dashboard" before "Acme")`; `wavDurationMs on a generated 24 kHz mono 16-bit buffer of 12 000 samples is 500`; `runVoice rejects a draft script with the approve hint`. Gated integration: synthesizing "Hello there." yields a wav with duration > 300 ms.
- [ ] **Step 2: Run** `npx vitest run tests/stages/voice.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** TS wrapper (spawn Python once, stream beats, await each reply) and `synth.py`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: voice stage with local TTS sidecar"`

---

### Task 9: Render (frames, narration track, Electron compositor, encode)

**Files:** Create `src/lib/ffmpeg.ts`, `src/stages/render.ts`, `src/render/{main,preload,page}.ts`, `src/render/page.html`; add esbuild script; Test `tests/lib/ffmpeg.test.ts`, `tests/stages/render.test.ts`

**Interfaces:**
- Consumes: `RenderJob`, `frameState`, `totalFrames` (Task 4); `TimeMap`; `VoiceManifest`.
- Produces: `narrationFilter(placements:{file:string;outStartMs:number}[], totalOutMs:number): {inputs:string[]; filter:string}` (one `adelay=<ms>|<ms>` per input, `amix=inputs=N:normalize=0`, then `apad` and `atrim=0:<totalOutMs/1000>`; with zero placements an `anullsrc` of that length); `buildNarrationTrack(args:{manifest:VoiceManifest; timeMap:TimeMap; totalOutMs:number; voiceDir:string; outPath:string}, run?:typeof runCommand): Promise<void>`; `extractFrames(video:string, framesDir:string, viewport:{width;height}, fps:number): Promise<number>` (returns frame count; `ffmpeg -y -i video -vf fps=<fps>,scale=<w>:<h> -q:v 2 framesDir/%06d.jpg`); `probe(file:string): Promise<{durationMs:number;width:number;height:number;hasAudio:boolean;videoCodec:string}>`; `runRender(root:string): Promise<string>` (returns `out/final.mp4` path).

Electron design (decisions): `npm run build:render` bundles with esbuild: `src/render/main.ts` → `dist/render/main.cjs` (platform node, external `electron`), `preload.ts` → `dist/render/preload.cjs`, `page.ts` → `dist/render/page.js` (iife, browser); `page.html` copied beside. `runRender` writes `work/render-job.json` (a `RenderJob`), then spawns the Electron binary (`import electronPath from 'electron'`) with `dist/render/main.cjs --job <path> --out <final.mp4> --audio <narration.wav>`. Main creates a `BrowserWindow({show:false, webPreferences:{preload, contextIsolation:true, backgroundThrottling:false}})`, spawns FFmpeg (`-f image2pipe -framerate <fps> -c:v mjpeg -i - -i narration.wav -map 0:v -map 1:a -c:v libx264 -pix_fmt yuv420p -crf 18 -c:a aac out`), and handles `ipcMain.handle('job:get')` and `ipcMain.handle('frame:push', (_e, bytes:ArrayBuffer) => …)` (await stdin drain), then `ipcMain.handle('done')` closes FFmpeg stdin and quits with FFmpeg's exit code. The page loops `n = 0..totalFrames-1`: `state = frameState(job,n)`; draw the source frame (`file://<framesDir>/<index+1 padded 6>.jpg`) scaled by `state.scale` and translated so `(cx,cy)` is at the canvas center; draw the fade frame at `state.fade.alpha` over it; draw the cursor (white arrow shape with dark outline) and ripples (expanding ring, fading) in source coordinates through the same transform; `canvas.toBlob('image/jpeg', 0.92)` → `pushFrame`.

- [ ] **Step 1: Write failing tests:** `narrationFilter emits adelay=1500|1500 for a beat placed at 1500 ms`; `uses amix=inputs=2:normalize=0 for two beats`; `zero placements → anullsrc of the given length`; `buildNarrationTrack passes the built filter to ffmpeg (fake runner records args)`. Gated integration `render.test.ts` (fixture + hand-made 0.5 s tone wavs as voice, a hand-built TimeMap): `runRender` output has `width 1280, height 720, videoCodec 'h264', hasAudio true` and `|durationMs - totalOutMs| ≤ 100`.
- [ ] **Step 2: Run** `npx vitest run tests/lib/ffmpeg.test.ts` and `RUN_INTEGRATION=1 npx vitest run tests/stages/render.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** all render pieces. Missing ffmpeg/electron errors must name the tool and fix.
- [ ] **Step 4: Run** both — Expected: PASS. Open the resulting mp4 and check by eye that a zoom happens around the fixture's "Add Student" click and the cursor is visible.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: electron compositor render and narration track"`

---

### Task 10: Pipeline orchestration and end-to-end

**Files:** Create `src/pipeline.ts`, `src/stages/retime.ts`, `src/stages/zoom.ts`; modify `src/cli.ts`; Test `tests/pipeline.test.ts`, `tests/e2e.test.ts`

**Interfaces:**
- Consumes: every stage function above.
- Produces: `STAGES: StageName[] = ['transcribe','rewrite','voice','retime','zoom','render']`; `StageFns = Record<StageName,(root:string)=>Promise<unknown>>`; `runPipeline(root:string, opts:{from?:StageName; auto?:boolean}, fns:StageFns): Promise<{stoppedForReview:boolean; ran:StageName[]}>`; `runRetime(root)` (reads script, voice manifest, events, meta → writes `work/timemap.json`); `runZoom(root)` (reads timemap and events, remaps events, writes `work/zoomplan.json`). CLI: `demo-polish doctor | process <project> [--from <stage>] [--auto] | approve <project>`.

Rules: stages run in order starting at `from` (default `transcribe`); each success records `meta.stages[name].doneAt`; after `rewrite`, unless `auto`, stop with `stoppedForReview:true` and print the path of `work/script.json` plus "edit it, then run: demo-polish approve <project> && demo-polish process <project> --from voice"; with `auto` the script is approved automatically except beats with `flags` or `source:'fallback'` — in that case also stop for review. A stage error stops the run and names the stage.

- [ ] **Step 1: Write failing tests** (fake `StageFns` that record calls): `runs all stages in order with auto`; `stops after rewrite without auto and reports stoppedForReview`; `--from voice skips earlier stages`; `auto still stops when the script has a flagged beat`; `a throwing stage stops the run and the error message includes the stage name`; `stage success is recorded in project.json`. Gated e2e on the fixture with `--auto` and real tools: `final.mp4` exists, `h264`, audio present; **sync check**: for every click event whose source time falls inside a beat's source span, the zoom-in keyframe time (the click's output time) lies in `[beat.outStart-150, beat.outEnd+150]`; **no-events case**: removing all events from the fixture still renders and `zoomPlan.keyframes` is empty (Review Focus 1).
- [ ] **Step 2: Run** `npx vitest run tests/pipeline.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** pipeline, retime/zoom wrappers and the CLI wiring.
- [ ] **Step 4: Run** `npx vitest run tests/pipeline.test.ts` then `RUN_INTEGRATION=1 npx vitest run tests/e2e.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: pipeline orchestration, review gate, end-to-end on fixture"`

---

### Task 11: Model selection and real-sample validation (local notes only)

**Files:** Create `notes/model-eval.md` (git-ignored; never committed); update `src/config.ts` defaults and `scripts/fetch-models.sh` with the chosen models.

This is a measured decision, not code. Per the owner's rule, spike results stay in the local notes file and chat, not in git; only the chosen defaults are committed.

- [ ] **Step 1:** Ask the owner to record two or three short real demos (their natural speech, Indian accent, hesitations) as `mic.wav` plus any screen video they have; build project folders from them (events by hand or reuse the fixture's).
- [ ] **Step 2:** Compare whisper models (`small.en`, `medium.en`, `large-v3-turbo` if it runs acceptably) on those samples: word error rate against a hand-corrected transcript, plus run time. Pick by accent accuracy first, then speed.
- [ ] **Step 3:** Compare 2–3 permissively licensed Ollama models (candidates: `qwen2.5:7b-instruct`, a Mistral 7B instruct build) on the rewrite stage: meaning preserved, no invented terms (guard flags), grammar quality. **Read each model's license text and record it** in `notes/model-eval.md`; reject anything non-permissive.
- [ ] **Step 4:** Listen to the Kokoro voices (`af_sarah` and two others) on the cleaned scripts; check Kokoro model/voice license lines (library MIT, model Apache-2.0 per its README) and FFmpeg build license (`ffmpeg -version` shows `--enable-gpl` or not; note the result).
- [ ] **Step 5:** Run the full pipeline on a real sample and review the video with the owner; adjust only the tunables in `DEFAULT_TIMEMAP` and `DEFAULT_ZOOM` they dislike, with tests updated to match.
- [ ] **Step 6: Commit** only the config/script changes:
```bash
git add src/config.ts scripts/fetch-models.sh src/core tests && git commit -m "chore: pin model defaults after evaluation"
```

---

## Self-Review

- **Spec coverage:** transcribe, glossary, rewrite with event context + guard + review gate, local voice, retime with beats and gaps, zoom rules, cursor/ripple/crossfade, MP4 export, fixture-first CLI, doctor, tests per spec §9 (pure tests, sync check, meaning check, owner visual review in Task 11). Recorder, app UI, packaging, model download manager are Plans 2–4 (spec slices 2–4).
- **Types:** `RenderJob`/`FrameState` (Task 4) are used unchanged in Task 9; `TimeMap`/`Segment` (Task 1) are produced in Task 2 and consumed in Tasks 4, 9, 10; `Script` status values match between Tasks 7, 8 and 10.
- **Proportion:** code appears only for contracts and tests; algorithms the tests do not fix (time-map, zoom, rewrite fallback, render loop) are described in prose.
