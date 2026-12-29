import type { SoundFile } from "./types";
import { SFX_KINDS, sfxNameFits, type SfxKind } from "./sfxAssistant";

/** Measured on earshot's own sound bank: what each kind is best recognised by. A file keeps its best score. */
export const SFX_PHRASES: Record<SfxKind, string[]> = {
  click: ["a short UI click", "a button click"],
  pop: ["a bubble pop", "a cork pop"],
  slide: ["a sliding whoosh", "a quick swish"],
  whoosh: ["a fast whoosh", "an air whoosh passing by"],
  swish: ["a quick swish", "a fast whoosh"],
  impact: ["a deep impact hit", "a cinematic boom"],
  riser: ["a reverse cymbal swell", "a rising synth sweep", "a riser building tension"],
};
/** Measured on earshot 1.0.0: the wording whose new sound is recognised best as its kind. */
export const SFX_CREATE_WORDS: Record<SfxKind, string> = {
  click: "a switch click", pop: "a bubble pop", slide: "a sliding whoosh", whoosh: "a fast whoosh", swish: "a quick swish",
  impact: "a deep sub boom", riser: "a reverse cymbal swell",
};
/** New files heard per analysis, about a quarter of a second each. */
export const MAX_NEW_FILES = 60;
const BATCH = 20;
const MAX_STORED = 5000;
const STORAGE_KEY = "sounddesigner.sfx-ears.v1";
/** Kept for silent and unreadable files, so they are not tried again. */
const NOTHING = -9;

/** Scores by file, then by kind. */
export type SfxEarScores = Record<string, Record<SfxKind, number>>;
/** These describe the same family of sound, so a file may be all of them. */
const AIRY: SfxKind[] = ["slide", "whoosh", "swish"];
/** Highest score for a kind when the file is clearly another kind: big whooshes also sound like a "boom". */
const SECOND_BEST = 2;

/** A changed file has another key, so it is heard again. */
export const earKey = (sound: SoundFile) => `${sound.path}|${sound.size}|${sound.modifiedAt}`;
export const heardScore = (scores: SfxEarScores, sound: SoundFile, kind: SfxKind): number | undefined =>
  sound.path ? scores[earKey(sound)]?.[kind] : undefined;

export const loadEarScores = (): SfxEarScores => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch { return {}; }
};
export const saveEarScores = (scores: SfxEarScores) => {
  // The newest entries are last. Losing old ones only means hearing those files again.
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(Object.entries(scores).slice(-MAX_STORED)))); }
  catch { /* Storage is full or off: the scores last until the panel closes. */ }
};

/**
 * What to listen to next: each moment's shortlist first, then files whose names say nothing about their sound.
 * shortcut: large unnamed libraries are heard over several analyses, listen in the background if that is too slow.
 */
export const planListening = (choices: SoundFile[][], sounds: SoundFile[], scores: SfxEarScores): SoundFile[][] => {
  const unheard = (sound: SoundFile) => Boolean(sound.path) && !scores[earKey(sound)];
  const queue = new Set<SoundFile>();
  const fill = (list: SoundFile[]) => { for (const sound of list) if (queue.size < MAX_NEW_FILES && unheard(sound)) queue.add(sound); };
  // One rank at a time, so every moment gets its best candidates heard before the limit is reached.
  for (let rank = 0; rank < Math.max(0, ...choices.map(list => list.length)); rank += 1) fill(choices.flatMap(list => list[rank] || []));
  fill(sounds.filter(sound => !sfxNameFits(sound)));
  const files = Array.from(queue);
  return Array.from({ length: Math.ceil(files.length / BATCH) }, (_, index) => files.slice(index * BATCH, (index + 1) * BATCH));
};

/** Asks about one batch and returns the scores with its answers added. */
export const hearBatch = async (
  sounds: SoundFile[], scores: SfxEarScores, rank: (query: string, files: string[]) => Promise<Record<string, number | null>>,
): Promise<SfxEarScores> => {
  const next = { ...scores };
  const answers = new Map<string, Record<string, number | null>>();
  for (const phrase of new Set(SFX_KINDS.flatMap(kind => SFX_PHRASES[kind]))) answers.set(phrase, await rank(phrase, sounds.map(sound => sound.path)));
  for (const sound of sounds) {
    const raw = SFX_KINDS.map(kind => Math.max(...SFX_PHRASES[kind].map(phrase => answers.get(phrase)![sound.path] ?? NOTHING)));
    const best = SFX_KINDS[raw.indexOf(Math.max(...raw))];
    next[earKey(sound)] = Object.fromEntries(SFX_KINDS.map((kind, index) =>
      [kind, kind === best || (AIRY.includes(kind) && AIRY.includes(best)) ? raw[index] : Math.min(raw[index], SECOND_BEST)])) as Record<SfxKind, number>;
  }
  return next;
};
