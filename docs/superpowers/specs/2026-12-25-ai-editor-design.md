# AI Editor — Design (working name)

Date: 2026-12-25
Status: draft, awaiting approval
Owner: Ranganadh

## 1. Intent and why

Teams that ship a large product need many short demo videos. Today a person records a rough screen capture, and then a designer spends hours per video fixing the narration, generating audio, adding zooms and transitions, and exporting. For a big product this does not scale and it burns out the people doing it.

AI Editor is a desktop app. You record yourself demoing a **website** and talking naturally, hesitations and bad grammar included. The app turns that single recording into a finished demo clip with no editing work: clean English narration, smooth zoom-ins on what you clicked, and transitions between pages.

The goal is _record once, get a finished clip_. A tool that needs a designer to babysit every video only moves the problem.

## 2. Goals

- One recording in, one finished MP4 out, with no manual editing needed in the normal case.
- Narration is rewritten into clear, correct English and spoken by a local synthetic voice.
- Zooms and transitions are driven by what actually happened on screen (clicks, typing, page changes), not guessed.
- Runs entirely on the user's Mac. No paid APIs, no per-video cost, usable offline after the first-run model download.
- Each stage can be re-run on its own, so fixing one thing (a mispronounced word) does not mean redoing everything.

## 3. Non-goals (v1)

- Subtitles or captions. Deliberately dropped by the owner.
- Recording anything other than websites. No generic screen or desktop-app recording in v1.
- Importing an existing video file. (Designed for, built later. See section 12.)
- A general video editor, timeline editing, or manual keyframing.
- Keeping the speaker's own voice. v1 always re-voices the cleaned script. (My call; see section 5.)
- Multilingual or code-switched speech (Telugu/Hindi mixed with English), and translation between languages.
- Windows or Linux. macOS on Apple Silicon first.
- Cloud features, accounts, sharing, or any paid third-party API.

## 4. Anti-goals (a failure even if it technically works)

- The narration says something untrue about the product, or changes the meaning of what the presenter said.
- Zooms are constant, jittery or nauseating, so the clip is worse than the raw recording.
- The synthetic voice mangles product names and nobody can fix it without editing code.
- Voice and picture drift apart so a click is narrated seconds before or after it happens.
- A recording of a few minutes takes hours to process, or the app needs a server or paid GPU.

## 5. Decisions

Decided by the owner:

- Desktop **app**, not just a CLI or extension.
- **Embedded browser** for v1: recording happens inside the app's own browser, websites only.
- **Fully local**, no paid or third-party APIs (rules out ElevenLabs and similar).
- **No subtitles.**
- **Personal, generic tool**, not tied to any company product.
- Lives under `~/Projects/personal/ai-editor`, pushed to the owner's personal GitHub account.
- **Spoken input is English, mostly with an Indian accent.** Output narration is English. Telugu/Hindi mixed into sentences is not supported in v1. Accuracy on Indian-accented English is therefore the first selection criterion for the speech model, and the real-sample validation recordings must use the owner's actual accent.

My calls (not yet confirmed by the owner, please check):

- **Electron**, not Tauri. Electron bundles Chromium, giving full control of capture, DevTools-protocol events and offscreen rendering. Tauri uses the system web view, which has weaker hooks for this.
- **macOS on Apple Silicon first.**
- **v1 re-voices the cleaned script with a local TTS voice**; keeping and cleaning the user's own voice is a later toggle. The owner said "add the audio" and "refine it to proper English", and spoken audio cannot be made grammatical without re-voicing it.
- **Script review step is on by default** (show original vs cleaned text, allow edits, one click to accept), with an "auto" mode that skips it. Reason: an LLM rewrite can change meaning, and meaning errors are the worst failure.
- **Browser-side rendering** of the final video (a hidden page draws zooms, cursor and transitions on a canvas, FFmpeg encodes) rather than FFmpeg filters alone. Reason: far better easing, a synthetic cursor and click effects, and the same code can later power a live preview.
- **Project format as the seam**: every stage after recording reads only the project folder, so future inputs (generic recorder, video import) only have to produce the same files.
- TypeScript throughout; model runners (speech, LLM, TTS) are separate local processes.
- **Logins are a first-class need.** The embedded browser keeps a persistent session profile, so the user signs in once inside the app and stays signed in. Limits to tell the user plainly: Google sign-in and some SSO/passkey flows refuse embedded browsers, and browser extensions are absent. The early capture spike must test a real logged-in site, not just a public page.
- **Silent stretches** (page loads, silent form fills, typing with no speech) are not narrated. They stay at real speed up to about 2 seconds, then are sped up (target 2x–4x, tunable), and idle gaps with no on-screen change over about 1.5 seconds are trimmed. The time map therefore has two kinds of segments: narrated beats and gap segments.
- **Licenses:** shortlist only models, engines and FFmpeg builds with permissive terms that allow commercial use and redistribution (for example MIT, Apache-2.0, BSD), so the app can go public later without redoing model choice. Anything stricter needs the owner's say-so.
- **Real samples:** the owner records two or three short real demos (with their natural speech and hesitations) once slice 1 is ready. Synthetic "messy speech" is not a valid quality test, so slice 1 is built on synthesized fixtures but validated on these.

## 6. Approaches considered

1. **FFmpeg only, command line.** Simplest and headless. Rejected: easing, cursor highlight and polished zoom are awkward in filter graphs and the output looks mechanical.
2. **Browser compositor + FFmpeg inside an Electron app.** Chosen. Best visual quality, shares code with a future preview, fits an app that already contains Chromium. Cost: slower render and one more moving part.
3. **Desktop app that records any screen, from day one.** Rejected for v1: needs macOS Screen Recording and Accessibility permissions, gives only cursor coordinates not element boxes, and makes zoom framing less accurate. Kept as a later phase.
4. **Chrome extension recorder.** Rejected: the owner wants an app, and an app also owns the processing UI.

## 7. Architecture

Everything after recording operates on a **project folder**:

```
<project>/
  project.json      metadata, viewport size, stage status, settings, glossary
  raw/
    video.<ext>     captured frames (format is a builder decision, see 10)
    mic.wav         raw microphone audio
    events.jsonl    timestamped interaction events
  work/
    transcript.json   words with timestamps (from speech-to-text)
    script.json       cleaned beats: text + source time span
    voice/            one audio file per beat
    timemap.json      original time -> output time mapping
    zoomplan.json     zoom/pan/transition keyframes in output time
  out/
    final.mp4
```

All timestamps share one clock, milliseconds since recording start. Stages are pure transforms between these files, so each is re-runnable and testable without the others.

### Pipeline

```
record -> transcribe -> rewrite script -> synthesize voice
       -> retime -> plan zooms/transitions -> render -> final.mp4
```

1. **Record.** The embedded browser has a fixed viewport (default 1920x1080, owner-selectable). The recorder saves frames, mic audio and an event log. Events include: mouse moves (throttled), clicks with the target element's bounding box, a selector and its visible text, typing start/end in a field with that field's box, scrolls, page navigations with URL. Coordinates are CSS pixels plus device pixel ratio.
2. **Transcribe.** Local Whisper-family model with word timestamps. A per-project **glossary** (product and feature names) biases recognition.
3. **Rewrite script.** A local LLM turns the transcript into clean beats: remove filler and false starts, fix grammar, keep meaning and order. The LLM also receives the event context ("clicked 'Add Student'", "navigated to /students"), so vague speech like "now click this button" can be turned into a precise sentence. Output is constrained to a JSON schema. Each beat remembers the original time span it came from. A rule forbids inventing features or claims not supported by the transcript or events.
4. **Synthesize voice.** A local TTS engine produces audio per beat from the cleaned text, applying the glossary's pronunciation overrides.
5. **Retime.** The new narration has a different length than the original speech, so a **time map** is built. Per beat: if the narration is shorter than the source span, trim dead time first and then speed up modestly; if longer, add hold time on the last frame and then slow down modestly. Speed changes are clamped (initial bounds 0.6x to 1.6x, tunable) and anything beyond is handled by holding or trimming. Event timestamps pass through the same time map so zooms stay aligned with the picture and the voice.
6. **Plan zooms and transitions** (pure function of remapped events). Starting rules, all tunable:
   - A click or field focus zooms in to frame the element box with padding, with zoom factor derived from the box size, clamped to roughly 1.3x–2.5x, with eased in/out.
   - Events within about 2 seconds merge into one zoom that pans between targets rather than zooming out and in.
   - Hold the zoom about 1.5 seconds after the last nearby event, then ease out.
   - A navigation event returns to 1.0x and uses a short cross-fade (about 150–300 ms).
   - Scrolling does not trigger zoom.
7. **Render.** A hidden browser page decodes frames, applies the zoom transform, draws a **synthetic cursor** (smoothed path from mouse events, plus a click ripple) and transitions on a canvas, and streams frames to FFmpeg together with the narration track. Output is H.264 + AAC MP4. The original mic audio is not mixed in.

### Interfaces

- App UI: project list, **Record** screen (URL bar, viewport preset, mic selector, start/stop), **Review** screen (original vs cleaned script with edits, glossary, voice choice, "re-run stage"), **Export** screen.
- CLI: `ai-editor process <project>` runs stages 2–7 headlessly. This is also how the pipeline is developed and tested before the recorder exists.

## 8. Constraints

- macOS, Apple Silicon, with enough memory to run a speech model, a small LLM and a TTS model one at a time. Exact minimum is for the builder to measure; models must run sequentially, not all at once.
- First run downloads models; after that no network is needed. The app must say clearly what it is downloading and how large it is.
- Microphone permission is required (unavoidable). Screen Recording permission should not be required, because capture is from the app's own browser.
- Licenses: every bundled model, engine and FFmpeg build must allow use in a personal, possibly later public, app. The builder verifies each before committing to it.
- No paid or metered API anywhere in the pipeline.
- **Models only live while a job runs.** Each stage loads its model when a job starts and releases it right after: the TTS helper process is killed, the Ollama model is unloaded (`keep_alive: 0`), whisper runs as a one-shot process, and nothing stays resident between jobs. (Added by the owner, 2026-12-25.)
- **Models are never committed to git** (`models/` is git-ignored). The app downloads them on first use through an in-app model manager that shows what is being downloaded and how large it is. For now `scripts/fetch-models.sh` does the same from the command line. (Added by the owner, 2026-12-25.)

## 9. Quality and testing

- **Fixture first.** A hand-made sample project folder (short recording with filler words, a few clicks, a page navigation) lets the whole pipeline run before the recorder is built.
- **Pure-function tests** for time map building, zoom planning (given events, assert keyframes) and event-to-output remapping.
- **Sync check:** automated test that every click's zoom keyframe lands within a small tolerance (starting at 150 ms) of the narration beat that mentions it.
- **Meaning-preservation check** on the script rewrite: on a set of sample transcripts, assert no new product terms appear that were not in the transcript or events.
- Visual review of rendered fixtures by the owner before any tuning constants are locked.

## 10. Left to the builder

- How frames are captured from the embedded browser (DevTools screencast, offscreen rendering, or another way) and the intermediate video format. Requirement: smooth 30 fps at the chosen viewport, no macOS Screen Recording permission, and the video, audio and event clocks stay in sync. This is the biggest technical risk and deserves an early spike.
- Which speech model and runtime, which small local LLM and how it is served, and which local TTS engine. Chosen against accuracy on Indian-accented and other non-native English, speed on Apple Silicon, quality of voice, and license.
- How FFmpeg is bundled or located, and the frame hand-off between the render page and FFmpeg.
- Concrete tuning values for zoom, hold times and speed limits.
- Event capture details for iframes, shadow DOM and canvas-heavy pages: fall back to the click point when no element box is available.
- UI layout and look.
- Packaging and updates.

## 11. Suggested slices (for the plan, not binding)

1. Pipeline on the fixture, CLI only: transcribe, rewrite, voice, retime, zoom plan, render.
2. Recorder: embedded browser, frames, mic, event log, writing a project folder.
3. App UI: record, review script, export.
4. Polish: glossary, tuning, model download manager, error handling, packaging.

## 12. Future (explicitly out of v1, designed for)

- Generic screen recording on macOS (cursor-only click data).
- Import an existing video file: detect cursor and changes to derive rough events, with a small timeline editor to fix zoom points. It plugs in by producing the same project folder.
- Toggle to keep and clean the user's own voice.
- Subtitles, if wanted later.
- Windows and Linux.
