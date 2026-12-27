import { z } from 'zod';

export type Ms = number;

export const BoxSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type Box = z.infer<typeof BoxSchema>;

export const RecEventSchema = z.discriminatedUnion('type', [
  z.object({ t: z.number(), type: z.literal('move'), x: z.number(), y: z.number() }),
  z.object({
    t: z.number(),
    type: z.literal('click'),
    x: z.number(),
    y: z.number(),
    box: BoxSchema.nullable(),
    selector: z.string().nullable(),
    text: z.string().nullable(),
    /** The rrweb node that was clicked (ids are per page session); present only when a DOM recording exists. */
    node: z.object({ session: z.string(), id: z.number() }).optional(),
  }),
  z.object({
    t: z.number(),
    type: z.literal('type-start'),
    box: BoxSchema.nullable(),
    selector: z.string().nullable(),
  }),
  z.object({ t: z.number(), type: z.literal('type-end') }),
  z.object({ t: z.number(), type: z.literal('scroll'), dy: z.number() }),
  z.object({ t: z.number(), type: z.literal('navigate'), url: z.string() }),
]);
export type RecEvent = z.infer<typeof RecEventSchema>;

export const GlossaryEntrySchema = z.object({ term: z.string(), spoken: z.string().optional() });
export type GlossaryEntry = z.infer<typeof GlossaryEntrySchema>;

export const STAGE_NAMES = ['transcribe', 'rewrite', 'voice', 'retime', 'zoom', 'render'] as const;
export const StageNameSchema = z.enum(STAGE_NAMES);
export type StageName = z.infer<typeof StageNameSchema>;

export const ZoomStrengthSchema = z.enum(['subtle', 'balanced', 'punchy']);
export type ZoomStrength = z.infer<typeof ZoomStrengthSchema>;

export const ProjectSettingsSchema = z.object({
  zoomStrength: ZoomStrengthSchema.optional(),
  voice: z.string().optional(),
  /** Words below this confidence are shown as "check this"; remembered so the review matches the run. */
  confidenceThreshold: z.number().min(0).max(1).optional(),
  /** `pixel` forces the screen-recording frames everywhere; `auto` also uses the replayed page for zoomed shots. */
  source: z.enum(['auto', 'pixel']).optional(),
  /** `standard` renders at the recorded view size; `high` at twice that. */
  quality: z.enum(['standard', 'high']).optional(),
  /** Dim everything except what the camera is looking at. Off unless asked for. */
  spotlight: z.boolean().optional(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const ProjectMetaSchema = z.object({
  name: z.string().optional(),
  settings: ProjectSettingsSchema.optional(),
  version: z.literal(1),
  viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }),
  fps: z.number(),
  srcDurationMs: z.number(),
  glossary: z.array(GlossaryEntrySchema),
  stages: z.record(StageNameSchema, z.object({ doneAt: z.string() })),
  /** True when raw/dom holds a replayable recording of the pages as well as the video. */
  domRecording: z.boolean().optional(),
});
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

export const WordSchema = z.object({
  text: z.string(),
  start: z.number(),
  end: z.number(),
  /** Speech-model confidence 0..1 (lowest probability among the word's letter/digit tokens). */
  confidence: z.number().optional(),
  /** True once a person has corrected this word. */
  edited: z.boolean().optional(),
});
export type Word = z.infer<typeof WordSchema>;
export const TranscriptSchema = z.object({ words: z.array(WordSchema) });
export type Transcript = z.infer<typeof TranscriptSchema>;

export const BeatSchema = z.object({
  id: z.number().int(),
  text: z.string(),
  srcStart: z.number(),
  srcEnd: z.number(),
});
export type Beat = z.infer<typeof BeatSchema>;

export const ScriptBeatSchema = BeatSchema.extend({
  source: z.enum(['llm', 'fallback']),
  flags: z.array(z.string()),
  /** The original spoken wording of this beat, kept so a reviewer can compare it with `text`. */
  raw: z.string().optional(),
});
export const ScriptSchema = z.object({
  status: z.enum(['draft', 'approved']),
  beats: z.array(ScriptBeatSchema),
  /** Script-level problems that need a human look (dropped content, lost negations). */
  warnings: z.array(z.string()).optional(),
  /** Utterances the model emptied that had real content; the user can restore them. */
  dropped: z.array(z.object({ id: z.number().int(), raw: z.string(), srcStart: z.number(), srcEnd: z.number() })).optional(),
});
export type Script = z.infer<typeof ScriptSchema>;

export const VoiceManifestSchema = z.object({
  beats: z.array(z.object({ id: z.number().int(), file: z.string(), durationMs: z.number() })),
});
export type VoiceManifest = z.infer<typeof VoiceManifestSchema>;

export const SegmentSchema = z.object({
  kind: z.enum(['beat', 'gap']),
  beatId: z.number().int().optional(),
  srcStart: z.number(),
  srcEnd: z.number(),
  outStart: z.number(),
  outEnd: z.number(),
  speed: z.number(),
  hold: z.number(),
});
export type Segment = z.infer<typeof SegmentSchema>;
export const TimeMapSchema = z.object({ segments: z.array(SegmentSchema), totalOutMs: z.number() });
export type TimeMap = z.infer<typeof TimeMapSchema>;

export const ZoomKeyframeSchema = z.object({
  t: z.number(),
  scale: z.number(),
  cx: z.number(),
  cy: z.number(),
});
export type ZoomKeyframe = z.infer<typeof ZoomKeyframeSchema>;
export const ZoomPlanSchema = z.object({
  keyframes: z.array(ZoomKeyframeSchema),
  crossfades: z.array(z.object({ t: z.number(), durationMs: z.number() })),
  /** `linear` plans hold one keyframe per frame (a solved camera path); older plans ease between sparse keyframes. */
  interp: z.enum(['eased', 'linear']).optional(),
  /** What the camera is looking at and when, in output time; the spotlight dims everything else. */
  shots: z.array(z.object({ t0: z.number(), t1: z.number(), rect: BoxSchema.nullable() })).optional(),
});
export type ZoomPlan = z.infer<typeof ZoomPlanSchema>;
