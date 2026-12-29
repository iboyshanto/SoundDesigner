import type { SoundFile } from "./types";
import { SFX_KINDS, type SfxKind, type SfxNewItem } from "../../shared/sfx";

export { SFX_KINDS, type SfxChangeResult, type SfxItemChange, type SfxItemState, type SfxKind, type SfxMarker, type SfxNewItem, type SfxPass, type SfxPlacedItem } from "../../shared/sfx";
export type SfxScope = "selected" | "comp" | "workarea";
export type SfxDensity = "sparse" | "balanced" | "detailed";
export type SfxStyle = "mixed" | "clean" | "organic" | "digital";
export type SfxIntensity = "soft" | "medium" | "strong";

export type SfxMoment = {
  frame?: number;
  time: number;
  duration: number;
  intensity: number;
  type: SfxKind;
  layer: string;
  reason: string;
};

export type SfxAnalysis = {
  ok: boolean;
  message: string;
  compositionId: number | string;
  compositionName: string;
  frameDuration: number;
  analyzedLayers: number;
  moments: SfxMoment[];
};

export type SfxPlacement = {
  frame?: number;
  channels?: number;
  sourceId?: string;
  time: number;
  path: string;
  name: string;
  /** Seconds into the file that must land on `time`. */
  peakOffset: number;
  gainDb: number;
};

export type SfxPlacementResult = {
  ok: boolean;
  message: string;
  placed: number;
  items: SfxNewItem[];
};

export type SfxMarkerResult = { ok: boolean; message: string; keys: number[] };
export type SfxRemovalResult = { ok: boolean; message: string; removed: number };
export type SfxLevels = Record<SfxKind, number>;

/** Peak level each kind lands at, in dBFS. */
export const DEFAULT_SFX_LEVELS: SfxLevels = { click: -20, pop: -20, slide: -18, whoosh: -16, swish: -20, impact: -12, riser: -18 };

export const validSfxLevel = (value: unknown): value is number => typeof value === "number" && value >= -48 && value <= 0;

export const normalizeSfxLevels = (value: unknown): SfxLevels => {
  const levels = { ...DEFAULT_SFX_LEVELS };
  const stored = value && typeof value === "object" ? value as Record<string, unknown> : {};
  for (const kind of SFX_KINDS) if (validSfxLevel(stored[kind])) levels[kind] = stored[kind];
  return levels;
};

const terms: Record<SfxKind, RegExp> = {
  click: /\b(click|tap|tick|button|ui|pop|keyboard|mouse|beep|blip|snap)s?\b/i,
  pop: /\b(pop|plop|bubble|blip|boop)s?\b/i,
  slide: /\b(slide|swipe|swoosh|swish|drag|move|transition|whoosh)(es|s)?\b/i,
  whoosh: /\b(whoosh|woosh|swoosh|sweep|transition|wind|air|swish)(es|s)?\b/i,
  swish: /\b(swish|swoosh|swipe|whip|flick|whoosh)(es|s)?\b/i,
  impact: /\b(impact|hit|boom|slam|thud|thump|punch|braam)s?\b/i,
  riser: /\b(riser|rise|uplifter|build ?up)s?\b/i,
};
// The words that name the kind itself rank above related sounds.
const exact: Partial<Record<SfxKind, RegExp>> = {
  pop: /\bpops?\b/i, slide: /\b(slide|swipe)s?\b/i, whoosh: /\b(whoosh|woosh|swoosh)(es)?\b/i,
  swish: /\bswish(es)?\b/i, impact: /\bimpacts?\b/i, riser: /\brisers?\b/i,
};
const longest: Record<SfxKind, number> = { click: 1.5, pop: 1.5, slide: 3, whoosh: 4, swish: 2, impact: 6, riser: 12 };
/** The name or tags say what kind of sound it is. */
export const sfxNameFits = (sound: SoundFile, kind?: SfxKind) => {
  const name = `${sound.name} ${sound.tags.join(" ")}`;
  return kind ? terms[kind].test(name) : SFX_KINDS.some(item => terms[item].test(name));
};
/** A recording that holds more than the one sound that is needed. */
export const isLongSfx = (kind: SfxKind, duration: number) => duration > longest[kind];
/** From here on a score means that the audio itself is that kind of sound, whatever its name says. */
const HEARD_ENOUGH = 2.5;
export type SfxHeard = (sound: SoundFile, kind: SfxKind) => number | undefined;
const desiredDuration = (moment: SfxMoment): number => {
  if (moment.type === "click") return 0.22;
  if (moment.type === "pop") return 0.25;
  if (moment.type === "swish") return 0.45;
  if (moment.type === "impact") return 1.2;
  if (moment.type === "riser") return Math.max(1, Math.min(6, moment.duration));
  return Math.max(0.3, Math.min(2.5, moment.duration * 1.5));
};

/** Seconds into the file, plus its peak in dBFS when the levels are absolute. */
export type SfxShape = { onset: number; peak: number; end: number; peakDb?: number };

const shapeFromLevels = (levels: ArrayLike<number>, duration: number, absolute: boolean): SfxShape | null => {
  let peak = 0;
  let peakIndex = 0;
  for (let i = 0; i < levels.length; i += 1) if (levels[i] > peak) { peak = levels[i]; peakIndex = i; }
  if (!peak || duration <= 0) return null;
  let first = 0;
  while (levels[first] <= peak * 0.1) first += 1;
  let last = levels.length - 1;
  while (levels[last] <= peak * 0.03) last -= 1;
  const seconds = duration / levels.length;
  return { onset: first * seconds, peak: peakIndex * seconds, end: (last + 1) * seconds, ...(absolute ? { peakDb: 20 * Math.log10(peak) } : {}) };
};

/** Shape from decoded [min, max] pairs per channel, which keep the file's real level. */
export const sfxShapeFromChannels = (channels: Float32Array[], duration: number): SfxShape | null => {
  const levels = new Float32Array(channels.length ? channels[0].length / 2 : 0);
  for (const channel of channels) {
    for (let i = 0; i < levels.length; i += 1) levels[i] = Math.max(levels[i], Math.abs(channel[i * 2] || 0), Math.abs(channel[i * 2 + 1] || 0));
  }
  return shapeFromLevels(levels, duration, true);
};

/** Shape from the stored waveform. It is scaled for display, so it says nothing about level. */
export const sfxShapeFromSound = (sound: SoundFile): SfxShape | null =>
  sound.waveformReal ? shapeFromLevels(sound.waveform, sound.duration, false) : null;

export const sfxAlignOffset = (kind: SfxKind, shape: SfxShape | null): number => {
  if (!shape) return 0;
  if (kind === "riser") return shape.end;
  return kind === "click" || kind === "pop" || kind === "impact" ? shape.onset : shape.peak;
};

/** Gain that brings the file's peak to the target; a file of unknown level is taken as full scale. */
export const sfxGain = (level: number, shape: SfxShape | null): number =>
  Math.max(-48, Math.min(12, Math.round((level - (shape?.peakDb ?? 0)) * 2) / 2));

/** At most two sounds within 0.3 s; the weakest goes first. */
export const limitSfxMoments = (moments: SfxMoment[]): SfxMoment[] => {
  const kept: SfxMoment[] = [];
  for (const moment of [...moments].sort((a, b) => b.intensity - a.intensity || a.time - b.time)) {
    const next = [...kept, moment].sort((a, b) => a.time - b.time);
    if (next.every((item, index) => index < 2 || item.time - next[index - 2].time > 0.3)) kept.push(moment);
  }
  return kept.sort((a, b) => a.time - b.time);
};

const CHOICES = 12;
const PENALTY = 0.45;
/** Bytes per second of a high-quality file, so a guessed length is rather too short than too long. */
const bytesPerSecond = (extension: string) => /^(wav|bwf|aiff?|au|snd)$/i.test(extension) ? 300_000 : 40_000;
/** Length in seconds. A file that was never opened has none yet, so its size gives a guess; 0 is unknown. */
export const sfxDuration = (sound: SoundFile): number => sound.duration > 0 ? sound.duration : (sound.size || 0) / bytesPerSecond(sound.extension);

type RatedSound = { sound: SoundFile; logDuration: number | null; score: number };

/** Everything about a sound that is the same for every moment of one kind. Lower is better. */
const rateSfxSounds = (kind: SfxKind, sounds: SoundFile[], style: SfxStyle, pinnedDirectories: Set<string>, intensity: SfxIntensity, heard?: SfxHeard): RatedSound[] => {
  const rated: RatedSound[] = [];
  for (const sound of sounds) {
    const remote = !sound.path && (sound.source === "scorpion" || sound.source === "freesound");
    if (!sound.path && !remote) continue;
    const name = `${sound.name} ${sound.tags.join(" ")}`;
    const fit = heard?.(sound, kind) ?? 0;
    if (fit < HEARD_ENOUGH && !terms[kind].test(name)) continue;
    const duration = sfxDuration(sound);
    let score = 0;
    if (remote) score += 0.5;
    // A guessed length counts, but a known one is better.
    if (duration > 0 && !(sound.duration > 0)) score += 0.3;
    if (isLongSfx(kind, duration)) score += 2;
    // Outweighs any single word in a name, but not the wrong length.
    score -= Math.max(0, Math.min(5, fit)) * 0.3;
    if (exact[kind]?.test(name)) score -= 0.6;
    if (sound.favorite) score -= 0.5;
    if (pinnedDirectories.has(sound.directoryId)) score -= 0.35;
    if (sound.waveformReal) score -= 0.1;
    if (style === "clean" && /\b(clean|minimal|soft|subtle|ui)\b/i.test(name)) score -= 0.45;
    if (style === "organic" && /\b(organic|natural|paper|wood|leather|water)\b/i.test(name)) score -= 0.45;
    if (style === "digital" && /\b(digital|tech|glitch|synth|electric)\b/i.test(name)) score -= 0.45;
    if (intensity === "soft" && /\b(soft|subtle|light|gentle|quiet)\b/i.test(name)) score -= 0.45;
    if (intensity === "strong" && /\b(big|strong|heavy|hard|massive|powerful)\b/i.test(name)) score -= 0.45;
    rated.push({ sound, logDuration: duration > 0 ? Math.log(Math.max(0.05, duration)) : null, score });
  }
  return rated;
};

const pickSfxSounds = (moment: SfxMoment, rated: RatedSound[], used: Record<string, number>): SoundFile[] => {
  const desired = Math.log(desiredDuration(moment));
  const best: { sound: SoundFile; score: number }[] = [];
  for (const { sound, logDuration, score: base } of rated) {
    const score = base + (logDuration === null ? 1.4 : Math.abs(logDuration - desired)) + Math.min(2, (used[sound.id] || 0) * PENALTY);
    const before = (other: { sound: SoundFile; score: number }) => score < other.score || (score === other.score && sound.name.localeCompare(other.sound.name) < 0);
    if (best.length === CHOICES && !before(best[CHOICES - 1])) continue;
    let position = best.length;
    while (position > 0 && before(best[position - 1])) position -= 1;
    best.splice(position, 0, { sound, score });
    if (best.length > CHOICES) best.pop();
  }
  return best.map(item => item.sound);
};

export const rankSfxSounds = (moment: SfxMoment, sounds: SoundFile[], used: Record<string, number> = {}, style: SfxStyle = "mixed", pinnedDirectories: Set<string> = new Set(), intensity: SfxIntensity = "medium", heard?: SfxHeard): SoundFile[] =>
  pickSfxSounds(moment, rateSfxSounds(moment.type, sounds, style, pinnedDirectories, intensity, heard), used);

// Ranked choices per moment; the first is the suggestion. Repeated picks are penalised across moments.
export const suggestSfx = (moments: SfxMoment[], sounds: SoundFile[], style: SfxStyle = "mixed", pinnedDirectories: Set<string> = new Set(), intensity: SfxIntensity = "medium", heard?: SfxHeard) => {
  const used: Record<string, number> = {};
  const byType = new Map<SfxKind, RatedSound[]>();
  return moments.map(moment => {
    let rated = byType.get(moment.type);
    if (!rated) byType.set(moment.type, rated = rateSfxSounds(moment.type, sounds, style, pinnedDirectories, intensity, heard));
    const ranked = pickSfxSounds(moment, rated, used);
    if (ranked[0]) used[ranked[0].id] = (used[ranked[0].id] || 0) + 1;
    return ranked;
  });
};
