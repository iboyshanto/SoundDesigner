// Pure SFX rules shared by the panel, the Resolve main process and ExtendScript.
// ExtendScript runs this as ES3: no array helpers, no Object.keys, no lookbehind.

export type SfxKind = "click" | "pop" | "slide" | "whoosh" | "swish" | "impact" | "riser";

export type SfxPlacedItem = { id: string; path: string };

/** `index` is the placement it came from; `start` is where the host put it (seconds, a frame in Resolve). */
export type SfxNewItem = SfxPlacedItem & { index: number; start: number };

/** Without `shift`, `gain` or `remove` the item is only looked up. `shift` is in seconds, `gain` in dB; Resolve can only remove. */
export type SfxItemChange = SfxPlacedItem & { start: number; shift?: number; gain?: number; remove?: boolean };

/** gone, moved, level: the editor changed it by hand. locked, blocked, failed: the host could not change it. */
export type SfxItemState = "ok" | "gone" | "moved" | "level" | "locked" | "blocked" | "failed";
export type SfxChangeResult = { ok: boolean; message: string; items: { state: SfxItemState; start: number }[] };

export type SfxPass = {
  id: string;
  createdAt: string;
  compositionId: string;
  compositionName: string;
  items: SfxPlacedItem[];
};

export type SfxMarker = { key: number; time: number; name: string; comment: string };

/** The most sounds one plan holds. */
export const SFX_MAX_MOMENTS = 60;

export const SFX_KINDS: SfxKind[] = ["click", "pop", "slide", "whoosh", "swish", "impact", "riser"];

/** Sound words win over content words, so "Logo slide" is a slide and "Logo" an impact. */
export function sfxKindFromName(value: string): SfxKind | "" {
  if (/\b(risers?|uplifter|build ?up)\b/i.test(value)) return "riser";
  if (/\b(impact|boom|slam|thud)\b/i.test(value)) return "impact";
  if (/\bpop\b/i.test(value)) return "pop";
  if (/\bswish\b/i.test(value)) return "swish";
  if (/\b(whoosh|woosh|swoosh|sweep|transition|wind|air)\b/i.test(value)) return "whoosh";
  if (/\b(slide|swipe|drag|move|push|pull)\b/i.test(value)) return "slide";
  if (/\b(click|tap|tick|button|ui|cut|snap)\b/i.test(value)) return "click";
  if (/\b(hit|logo|title)\b/i.test(value)) return "impact";
  return "";
}

// Built at run time: ExtendScript may read a literal middle dot in the script file with the wrong encoding.
const markerPrefix = (): string => "SD" + String.fromCharCode(183);

export function sfxMarkerName(key: number, label: string): string {
  return markerPrefix() + key + " " + label;
}

/** The plan entry a marker stands for, or 0 when the marker is not ours. */
export function sfxMarkerKey(name: string): number {
  if (String(name || "").indexOf(markerPrefix()) !== 0) return 0;
  return parseInt(String(name).substring(3), 10) || 0;
}

export type SfxMotion = {
  duration: number;
  isText: boolean;
  /** Pixels travelled, and the composition width to compare them with. */
  position: number;
  width: number;
  /** Percent. */
  scaleFrom: number;
  scaleTo: number;
  opacityFrom: number;
  opacityTo: number;
  overshoot: boolean;
  /** The layer ends outside the frame. */
  leaves: boolean;
  /** Share of the frame the layer covers at the end of the move. */
  coverage: number;
};

export function sfxClassifyMotion(motion: SfxMotion): SfxKind {
  const scaled = Math.abs(motion.scaleTo - motion.scaleFrom);
  const enters = (motion.opacityFrom < 10 && motion.opacityTo > 50) || (motion.scaleTo > 0 && motion.scaleFrom < motion.scaleTo * 0.1);
  const exits = motion.leaves || (motion.opacityTo < 10 && motion.opacityFrom > 50) || (motion.scaleFrom > 0 && motion.scaleTo < motion.scaleFrom * 0.1);
  if (motion.overshoot) return "pop";
  if (exits) return "swish";
  if (enters && scaled >= 60 && motion.duration <= 0.6) return motion.coverage >= 0.15 ? "impact" : "pop";
  if (motion.duration <= 0.18 || (motion.isText && motion.position < 25 && scaled < 28)) return "click";
  return motion.position > 10 && motion.position / Math.max(1, motion.width) > scaled / 130 ? "slide" : "whoosh";
}

type Timed = { time: number; intensity: number; type: SfxKind };
export type SfxCandidate<T extends Timed> = { moment: T; start: number; end: number; strength: number; eased: boolean };

/** A long eased move that ends where a big change starts builds into it: the riser ends on that hit. */
export function sfxMarkRisers<T extends Timed>(candidates: SfxCandidate<T>[]): void {
  let i: number;
  let k: number;
  for (i = 0; i < candidates.length; i += 1) {
    const build = candidates[i];
    if (!build.eased || build.end - build.start < 1) continue;
    for (k = 0; k < candidates.length; k += 1) {
      const hit = candidates[k];
      if (k === i || hit.strength < 0.35 || hit.end - hit.start > 0.6 || Math.abs(hit.start - build.end) > 0.2) continue;
      build.moment.type = "riser";
      build.moment.time = hit.moment.time;
      break;
    }
  }
}

/** Keeps the stronger of two moments closer than `gap`. A riser never competes with the hit it leads into. */
export function sfxThin<T extends Timed>(moments: T[], gap: number, limit: number): T[] {
  const kept: T[] = [];
  let i: number;
  let k: number;
  moments.sort(function (a, b) { return a.time - b.time; });
  for (i = 0; i < moments.length; i += 1) {
    const riser = moments[i].type === "riser";
    k = kept.length - 1;
    while (k >= 0 && (kept[k].type === "riser") !== riser) k -= 1;
    if (k >= 0 && moments[i].time - kept[k].time < gap) {
      if (moments[i].intensity > kept[k].intensity) { kept.splice(k, 1); kept.push(moments[i]); }
    } else kept.push(moments[i]);
  }
  return sfxStrongest(kept, limit);
}

/** Keeps the strongest moments in their order. Of equally strong ones it keeps an even spread, so the end is not left empty. */
export function sfxStrongest<T extends { intensity: number }>(moments: T[], limit: number): T[] {
  if (moments.length <= limit) return moments;
  const levels: number[] = [];
  const kept: T[] = [];
  let i: number;
  let above = 0;
  let equal = 0;
  let seen = 0;
  for (i = 0; i < moments.length; i += 1) levels.push(moments[i].intensity);
  levels.sort(function (a, b) { return b - a; });
  const weakest = levels[limit - 1];
  for (i = 0; i < levels.length; i += 1) {
    if (levels[i] > weakest) above += 1;
    else if (levels[i] === weakest) equal += 1;
  }
  const room = limit - above;
  for (i = 0; i < moments.length; i += 1) {
    if (moments[i].intensity > weakest) kept.push(moments[i]);
    else if (moments[i].intensity === weakest) {
      if (Math.floor((seen + 1) * room / equal) > Math.floor(seen * room / equal)) kept.push(moments[i]);
      seen += 1;
    }
  }
  return kept;
}

export type SfxEditClip = { start: number; end: number; file: string; name: string; selected: boolean };
export type SfxEditTrack = { clips: SfxEditClip[]; transitions: { start: number; end: number }[] };
export type SfxEditCue = { time: number; duration: number; intensity: number; type: SfxKind; layer: string; reason: string };

/**
 * Sound cues from a cut. `tracks[0]` is the main picture (V1), the rest are graphics above it.
 * Disabled clips, adjustment layers and SoundDesigner's own markers must already be left out.
 */
export function sfxEditCues(
  tracks: SfxEditTrack[],
  markers: { time: number; name: string }[],
  options: { frame: number; start: number; end: number; selectedOnly: boolean },
): SfxEditCue[] {
  const cues: SfxEditCue[] = [];
  const near = options.frame * 2.01;
  let t: number;
  let c: number;
  let i: number;
  const add = function (time: number, duration: number, intensity: number, type: SfxKind, layer: string, reason: string): void {
    if (time < options.start + near || time > options.end - near) return;
    cues.push({ time, duration, intensity, type, layer, reason });
  };
  const hasTransition = function (track: SfxEditTrack, time: number): boolean {
    let k: number;
    for (k = 0; k < track.transitions.length; k += 1) {
      if (time >= track.transitions[k].start - options.frame / 2 && time <= track.transitions[k].end + options.frame / 2) return true;
    }
    return false;
  };
  for (t = 0; t < tracks.length; t += 1) {
    const clips = tracks[t].clips.slice(0);
    clips.sort(function (a, b) { return a.start - b.start; });
    for (c = 0; c < clips.length; c += 1) {
      const clip = clips[c];
      const previous = c > 0 ? clips[c - 1] : null;
      const next = c + 1 < clips.length ? clips[c + 1] : null;
      const joined = Boolean(previous && clip.start - previous.end <= near);
      const wanted = !options.selectedOnly || clip.selected;
      const named = sfxKindFromName(clip.name);
      if (wanted && joined && previous!.file !== clip.file) {
        if (t === 0) add(clip.start, 0.4, 3, hasTransition(tracks[t], clip.start) ? "whoosh" : "impact", clip.name, "Cut to another shot");
        else add(clip.start, 0.4, 3, named || "slide", clip.name, "Graphic changes on V" + (t + 1));
      }
      if (t === 0) continue;
      if (wanted && !joined) {
        add(clip.start, 0.4, 4, named || (hasTransition(tracks[t], clip.start) ? "slide" : "pop"), clip.name, "Graphic enters V" + (t + 1));
      }
      if (wanted && !(next && next.start - clip.end <= near)) add(clip.end, 0.3, 2, "swish", clip.name, "Graphic leaves V" + (t + 1));
    }
  }
  if (!options.selectedOnly) {
    for (i = 0; i < markers.length; i += 1) {
      if (markers[i].time < options.start || markers[i].time > options.end) continue;
      cues.push({ time: markers[i].time, duration: 0.4, intensity: 5, type: sfxKindFromName(markers[i].name) || "impact", layer: markers[i].name || "Marker", reason: "Sequence marker" });
    }
  }
  return sfxThin(cues, near, cues.length);
}

/** Accepts only a complete pass record; anything else read from disk or IPC is dropped. */
export function parseSfxPass(value: unknown): SfxPass | null {
  const pass = value as SfxPass;
  const text = (field: unknown, limit: number) => typeof field === "string" && field.length > 0 && field.length <= limit;
  if (!pass || typeof pass !== "object" || !text(pass.id, 128) || !text(pass.createdAt, 64) || !text(pass.compositionId, 512)
    || typeof pass.compositionName !== "string" || !Array.isArray(pass.items) || !pass.items.length || pass.items.length > SFX_MAX_MOMENTS) return null;
  const items: SfxPlacedItem[] = [];
  let i: number;
  for (i = 0; i < pass.items.length; i += 1) {
    const item = pass.items[i];
    if (!item || !text(item.id, 512) || !text(item.path, 4096)) return null;
    items.push({ id: item.id, path: item.path });
  }
  return { id: pass.id, createdAt: pass.createdAt, compositionId: pass.compositionId, compositionName: pass.compositionName.slice(0, 512), items };
}
