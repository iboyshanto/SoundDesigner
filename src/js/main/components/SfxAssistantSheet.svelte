<script lang="ts">
  import Icon from "./Icon.svelte";
  import SfxChat, { loadChat, saveChat, type SfxChatMessage } from "./SfxChat.svelte";
  import type { LibraryFolder, LibraryTreeNode, SoundFile } from "../types";
  import type { SfxAnalysis, SfxDensity, SfxHeard, SfxIntensity, SfxKind, SfxLevels, SfxMoment, SfxPass, SfxPlacedItem, SfxPlacement, SfxScope, SfxStyle } from "../sfxAssistant";
  import { SFX_KINDS, isLongSfx, limitSfxMoments, sfxDuration, sfxAlignOffset, sfxGain, sfxShapeFromChannels, sfxShapeFromSound, suggestSfx, validSfxLevel } from "../sfxAssistant";
  import { analyzeAfterEffectsSfx, changeSfxItems, detectHost, getHostProjectContext, placeAfterEffectsSfx, removeSfxPass, syncSfxMarkers } from "../hostBridge";
  import { decodeAudioWaveformChannels, decodedDuration } from "../audioWaveform";
  import { fileUrl } from "../library";
  import { platform } from "../../platform/client";
  import { SFX_MAX_MOMENTS } from "../../../shared/sfx";
  import { resolveCloudPreview } from "../cloudLibrary";
  import { buildSfxPlanRequest, readSfxPlan } from "../sfxPlanner";
  import { applySfxEdits, buildSfxChatRequest, diffSfxRows, MAX_CREATED, MAX_ROW_NUDGE, newSfxRow, readSfxChat, searchSfxSounds, sfxChangeText, sfxLockedText, sfxMomentName, sfxRowLevel, sfxStateText, undoSfxChanges, type SfxRow, type SfxRowChange } from "../sfxEdits";
  import { earKey, hearBatch, heardScore, loadEarScores, planListening, saveEarScores, SFX_CREATE_WORDS, SFX_PHRASES, type SfxEarScores } from "../sfxEars";
  import type { SfxPlanRequest } from "../sfxPlanner";
  import { type AiSettings, type EarsStatus, type FoundPart } from "../../platform/aiSettings";

  let {
    open, chatOpen, onOpenChat, onCloseChat, onOpenPlan, sounds, folders, cloudEnabled, levels = $bindable(), ai, picked, libraryPlaying, onAi, onSearchCloud, onClose, onStopPreview, onPrepareRemote, onMeasured, onNotice, onOpenSettings,
  }: {
    open: boolean;
    /** The chat floats beside the library and works on the same plan as this sheet. */
    chatOpen: boolean;
    onOpenChat: () => void;
    onCloseChat: () => void;
    onOpenPlan: () => void;
    sounds: SoundFile[];
    folders: LibraryFolder[];
    cloudEnabled: boolean;
    levels: SfxLevels;
    ai: AiSettings;
    /** The sound selected in the library, which can be attached to a message. */
    picked: SoundFile | null;
    libraryPlaying: boolean;
    onAi: (value: AiSettings) => void;
    onSearchCloud: (query: string) => Promise<SoundFile[]>;
    onClose: () => void;
    onStopPreview: () => void;
    onPrepareRemote: (sound: SoundFile, gainDb?: number, part?: FoundPart | null) => Promise<SoundFile>;
    /** A library file was decoded, so its length and waveform can be kept. */
    onMeasured: (sound: SoundFile, channels: Float32Array[]) => void;
    onNotice: (type: "success" | "warning" | "error", message: string) => void;
    onOpenSettings: () => void;
  } = $props();

  let scope = $state<SfxScope>("selected");
  const isResolve = detectHost() === "resolve";
  const isPremiere = detectHost() === "premiere";
  const scopeLabels = isResolve ? ["Timeline markers", "Entire timeline"] : isPremiere ? ["Selected clips", "Entire sequence", "In to Out"] : ["Selected layers", "Entire composition", "Work area"];
  let density = $state<SfxDensity>("balanced");
  let style = $state<SfxStyle>("mixed");
  let intensity = $state<SfxIntensity>("medium");
  let kinds = $state<SfxKind[]>([...SFX_KINDS]);
  let offsetFrames = $state(0);
  let analysis = $state<SfxAnalysis | null>(null);
  // One entry per analyzed moment, in the same order. Moments added in chat go to the end, so an index stays valid.
  let rows = $state<SfxRow[]>([]);
  let choicesByMoment = $state.raw<SoundFile[][]>([]);
  let busy = $state<"analyzing" | "listening" | "creating" | "planning" | "marking" | "preparing" | "placing" | "undoing" | "chatting" | "reverting" | "">("");
  // Rows with a marker on the timeline; deleting that marker drops the sound.
  let markedKeys = $state<number[]>([]);
  let passes = $state<SfxPass[]>([]);
  let lastPass = $derived(passes[passes.length - 1]);
  let error = $state("");
  let brief = $state("");
  const keptChat = loadChat();
  let chat = $state<SfxChatMessage[]>(keptChat.messages);
  let chatOptions = $state(keptChat.options);
  let attached = $state.raw<SoundFile | null>(null);
  let chatDraft = $state("");
  // The message being worked on; empty once it is answered or stopped.
  let turn = $state("");
  // The row that "this one" means in the chat.
  let selectedRow = $state<number | null>(null);
  let passId = "";
  // What earlier plans put on a timeline, so a new plan does not add a second sound to the same moment.
  // shortcut: known only while the panel is open, store kind and time with each pass if doubles after a restart become a problem.
  type OlderSound = SfxPlacedItem & { start: number; kind: SfxKind; time: number; compositionId: string; passId: string };
  let older: OlderSound[] = [];
  let saveWarned = false;
  let suggestions = $state<HTMLElement | null>(null);
  let aiNote = $state("");
  let aiPrompt = $state("");
  let planId = "";
  let cloudNote = $state("");
  let cloudSounds = $state.raw<SoundFile[]>([]);
  // Sounds made by the listening add-on. They live in a temporary folder until they are placed.
  let createdSounds = $state.raw<SoundFile[]>([]);
  let earStatus = $state<EarsStatus | null>(null);
  let earScores = $state.raw<SfxEarScores>({});
  let earNote = $state("");
  // What was taken from a long file, by sound and kind.
  let usedParts = $state<Record<string, string>>({});
  // One entry for each question to the listening add-on that is waited for.
  let stoppers = $state.raw<(() => void)[]>([]);
  // The plan reached the most moments it can hold, so weaker ones were left out.
  let capped = $state(false);
  let markedOn: { id: number | string; name: string } | null = null;
  let dialog = $state<HTMLDivElement | null>(null);
  let previewAudio: HTMLAudioElement | null = null;
  let previewId = $state("");
  let availableSounds = $derived([
    ...sounds.filter(sound => sound.path && (sound.source === "local" || !sound.source)),
    ...createdSounds,
    ...cloudSounds,
  ]);
  let soundsById = $derived(new Map(availableSounds.map(sound => [sound.id, sound])));
  const earKeyOfSettings = $derived(`${ai.ears.on}|${ai.ears.path}`);
  $effect(() => { void earKeyOfSettings; earStatus = null; });
  let heard = $derived<SfxHeard | undefined>(ai.ears.on && earStatus?.listening ? (sound, kind) => heardScore(earScores, sound, kind) : undefined);
  let canCreate = $derived(ai.ears.on && Boolean(earStatus?.creating));
  let pinnedDirectories = $derived.by(() => {
    const pinned = new Set<string>();
    const visit = (node: LibraryTreeNode, inherited: boolean) => {
      const active = inherited || Boolean(node.pinned);
      if (active) pinned.add(node.id);
      node.children.forEach(child => visit(child, active));
    };
    folders.forEach(folder => visit(folder.tree, false));
    return pinned;
  });
  let approvedCount = $derived(rows.filter((row, index) => row.on && row.soundId && analysis?.moments[index]).length);
  let anyPlaced = $derived(rows.some(row => row.placed || row.locked));
  let pendingCount = $derived(analysis ? rows.filter((_row, index) => isPending(index)).length : 0);
  let order = $derived(analysis ? analysis.moments.map((_moment, index) => index).sort((a, b) => analysis!.moments[a].time - analysis!.moments[b].time) : []);

  let settingsValid = $derived(kinds.every(kind => validSfxLevel(levels[kind])) && Number.isInteger(Number(offsetFrames)) && offsetFrames >= -120 && offsetFrames <= 120);

  const CREATED = "created:";
  const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const messageOf = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
  const isIncluded = (index: number) => rows[index].on && Boolean(rows[index].soundId);
  const chosenSound = (index: number) => isIncluded(index) ? soundsById.get(rows[index].soundId!) : undefined;
  const momentFrames = (index: number) => Number(offsetFrames || 0) + rows[index].nudgeFrames;
  const momentTime = (index: number) => Math.max(0, analysis!.moments[index].time + momentFrames(index) * analysis!.frameDuration);
  const momentLevel = (index: number) => sfxRowLevel(rows[index], analysis!.moments[index].type, levels);
  // The plan and the timeline differ for this row.
  const isPending = (index: number) => {
    const { placed, locked, soundId } = rows[index];
    if (locked || !analysis?.moments[index]) return false;
    if (!isIncluded(index)) return Boolean(placed);
    if (!placed) return Boolean(chosenSound(index));
    return placed.soundId !== soundId || placed.level !== momentLevel(index) || Math.abs(placed.time - momentTime(index)) > 1e-6;
  };

  const toggleKind = (kind: SfxKind) => {
    kinds = kinds.includes(kind) ? kinds.filter(item => item !== kind) : [...kinds, kind];
    dropPlan();
  };

  const stopPreview = () => {
    if (previewAudio) { previewAudio.pause(); previewAudio.src = ""; previewAudio = null; }
    previewId = "";
  };

  const preview = async (sound: SoundFile) => {
    if (previewId === sound.id) { stopPreview(); return; }
    stopPreview();
    onStopPreview();
    previewId = sound.id;
    try {
      const source = sound.path ? fileUrl(sound.path) : sound.source === "freesound" ? sound.previewUrl || "" : await resolveCloudPreview(sound);
      if (previewId !== sound.id) return; // Another sound was chosen while this one loaded.
      const player = new Audio(source);
      previewAudio = player;
      player.onended = stopPreview;
      await player.play();
    }
    catch (_error) {
      if (previewId !== sound.id) return;
      stopPreview();
      error = `Could not preview ${sound.name}.`;
    }
  };

  // The talk goes on after a new plan, but what a message changed in the old one cannot be taken back.
  const closeChatChanges = () => chat.forEach(message => { message.changes = []; });

  const rememberPlaced = () => {
    if (!analysis) return;
    const compositionId = String(analysis.compositionId);
    rows.forEach(({ placed, locked }, index) => {
      const moment = analysis!.moments[index];
      // An old After Effects gives no layer ID, so that sound can be remembered but not looked up.
      if (moment && (placed || locked === "untracked")) older.push({ id: placed?.id || "", path: placed?.path || "", start: placed?.start || 0, kind: moment.type, time: moment.time, compositionId, passId });
    });
  };
  const forgetDeleted = async (compositionId: number | string) => {
    const mine = older.filter(item => item.id && item.compositionId === String(compositionId)).slice(-SFX_MAX_MOMENTS);
    if (!mine.length) return;
    const result = await changeSfxItems(compositionId, mine.map(({ id, path, start }) => ({ id, path, start })));
    if (result.ok) older = older.filter(item => !mine.includes(item) || result.items[mine.indexOf(item)].state !== "gone");
  };
  const COVERED = "A sound of an earlier plan is already here.";
  const isCovered = (moment: SfxMoment) => older.some(item => item.compositionId === String(analysis!.compositionId) && item.kind === moment.type && Math.abs(item.time - moment.time) < 0.1);

  // Another scope, density or style needs a new scan.
  const dropPlan = () => {
    rememberPlaced();
    closeChatChanges();
    analysis = null;
    rows = [];
    choicesByMoment = [];
    selectedRow = null;
    passId = "";
  };

  const applyRules = () => {
    if (!analysis) return;
    choicesByMoment = suggestSfx(analysis.moments, availableSounds, style, pinnedDirectories, intensity, heard);
    rows = choicesByMoment.map((choices, index) => ({ ...newSfxRow(choices[0]?.id || null), ...(isCovered(analysis!.moments[index]) ? { on: false, why: COVERED } : {}) }));
    selectedRow = null;
    closeChatChanges();
    passId = "";
    aiNote = "";
  };

  const addChoices = (index: number, found: SoundFile[], first = false) => {
    cloudSounds = [...cloudSounds, ...found.filter(sound => !sound.path && !cloudSounds.some(item => item.id === sound.id))];
    const others = choicesByMoment[index].filter(sound => !found.some(item => item.id === sound.id));
    choicesByMoment = choicesByMoment.map((choices, position) => position !== index ? choices : first ? [...found, ...others] : [...others, ...found]);
  };

  // The question itself goes on in earshot; only the waiting stops.
  const untilStopped = <T,>(task: Promise<T>): Promise<T> => {
    let stop: () => void;
    return Promise.race([
      task, new Promise<never>((_resolve, reject) => { stop = () => reject(new Error("Stopped.")); stoppers = [...stoppers, stop]; }),
    ]).finally(() => { stoppers = stoppers.filter(item => item !== stop); });
  };
  const stopWaiting = () => stoppers.forEach(stop => stop());

  const rankByEar = async (query: string, files: string[]) => {
    const result = await untilStopped(platform().ears.rank(ai.ears.path, query, files));
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };

  // Hears the shortlists and files with unclear names, then ranks again with what was heard.
  const listen = async (newFiles = true) => {
    earNote = "";
    if (!analysis?.moments.length || busy || !ai.ears.on) return;
    busy = "listening";
    const current = analysis;
    let done = 0;
    try {
      const status = await untilStopped(platform().ears.status(ai.ears.path));
      if (!status.ok) throw new Error(status.error.message);
      earStatus = status.data;
      if (!earStatus.listening) throw new Error(earStatus.problem);
      earScores = loadEarScores();
      applyRules();
      const batches = newFiles ? planListening(choicesByMoment, availableSounds, earScores) : [];
      const total = batches.reduce((sum, batch) => sum + batch.length, 0);
      for (const batch of batches) {
        earNote = `Listening to your sounds, ${done} of ${total}. The first time takes longer. You can skip this.`;
        earScores = await hearBatch(batch, earScores, rankByEar);
        saveEarScores(earScores);
        done += batch.length;
      }
      earNote = total ? `Listened to ${total} new ${total === 1 ? "sound" : "sounds"}.` : "";
    } catch (cause) {
      const reason = messageOf(cause);
      earNote = reason === "Stopped." ? `Listening was skipped after ${done} sounds.` : `${reason} The other sounds are chosen by name.`;
    } finally {
      busy = "";
      if (done && analysis === current) applyRules();
    }
  };

  const createSound = async (want: string): Promise<SoundFile> => {
    const result = await untilStopped(platform().ears.create(ai.ears.path, want));
    if (!result.ok) throw new Error(result.error.message);
    const { note, ...file } = result.data;
    if (note) onNotice("warning", note);
    const sound: SoundFile = {
      ...file, id: `${CREATED}${newId()}`, name: want, folderId: "", directoryId: "", extension: "wav", tags: ["created"], waveform: new Float32Array(), accent: "graphite", source: "local",
    };
    createdSounds = [...createdSounds, sound];
    return sound;
  };

  const createForRow = async (index: number) => {
    if (!analysis || busy) return;
    busy = "creating";
    error = "";
    const current = analysis;
    try {
      const sound = await createSound(SFX_CREATE_WORDS[current.moments[index].type]);
      if (analysis !== current) return;
      addChoices(index, [sound], true);
      Object.assign(rows[index], { soundId: sound.id, on: true, why: "" });
    } catch (cause) { error = messageOf(cause); }
    finally { busy = ""; }
  };

  // New sounds are made first; after that, using one is an ordinary swap to a candidate.
  const createForChat = async (edits: Record<string, unknown>[], request: SfxPlanRequest) => {
    const notes: string[] = [];
    const ready: Record<string, unknown>[] = [];
    let made = 0;
    for (const edit of edits) {
      if (edit.op !== "create" || !canCreate) { ready.push(edit); continue; }
      const targets = (Array.isArray(edit.moments) ? edit.moments : []).flatMap(name => request.moments.get(String(name)) || []);
      if (!targets.length || typeof edit.query !== "string") { notes.push("New sound: the AI did not say what to make or where."); continue; }
      if (made >= MAX_CREATED) { notes.push(`New sound: at most ${MAX_CREATED} are made for one message.`); continue; }
      made += 1;
      try {
        const sound = await createSound(edit.query);
        for (const { index, sounds } of targets) {
          sounds.set(sound.id, sound.id);
          addChoices(index, [sound], true);
        }
        ready.push({ ...edit, op: "swap", sound: sound.id });
      } catch (cause) {
        const reason = messageOf(cause);
        if (reason === "Stopped.") throw cause;
        notes.push(`New sound: ${reason}`);
      }
    }
    return { ready, notes };
  };

  // The rules plan is already on screen; the AI only changes rows that it answers for.
  const refine = async (fresh = false) => {
    if (!analysis?.moments.length || busy || anyPlaced || ai.mode === "off") return;
    busy = "planning";
    error = "";
    if (!fresh) applyRules();
    const current = analysis;
    try {
      const request = buildSfxPlanRequest({ brief, host: detectHost(), analysis: current, choices: choicesByMoment, levels, heard, redactLayerNames: ai.redactLayerNames });
      aiPrompt = request.prompt;
      planId = newId();
      const result = await platform().ai.plan({ operationId: planId, settings: $state.snapshot(ai) as AiSettings, prompt: request.prompt });
      if (analysis !== current) return;
      if (!result.ok) throw new Error(result.error.message);
      const plan = readSfxPlan(result.data, request);
      plan.picks.forEach(({ soundId, gainDb, nudgeFrames, why }, index) => {
        if (rows[index].why !== COVERED) Object.assign(rows[index], { soundId, gainDb, nudgeFrames, why });
      });
      plan.skipped.forEach((why, index) => {
        Object.assign(rows[index], { on: false, why });
      });
      if (cloudEnabled && plan.searches.length) {
        const searches = await Promise.allSettled(plan.searches.map(search => onSearchCloud(search.query)));
        if (analysis !== current) return;
        searches.forEach((outcome, position) => {
          if (outcome.status !== "fulfilled" || !outcome.value.length) return;
          const { index } = plan.searches[position];
          const found = outcome.value.slice(0, 4);
          addChoices(index, found);
          if (!rows[index].soundId) rows[index].soundId = found[0].id;
        });
      }
      aiNote = `AI plan: ${plan.picks.size} chosen, ${plan.skipped.size} skipped.`;
    } catch (cause) {
      if (analysis === current) aiNote = `${messageOf(cause)} The rules plan is shown instead.`;
    } finally { busy = ""; }
  };

  const clearMarkers = async () => {
    if (!markedKeys.length || !markedOn) return;
    const { id, name } = markedOn;
    const cleared = await syncSfxMarkers(id, []);
    if (!cleared.ok) onNotice("warning", `The markers of the last SFX plan are still in "${name}". Open it to delete them.`);
    markedKeys = [];
  };

  // For the chat a scan has to be quick: no new files are listened to, and the AI is asked by the message itself.
  const analyze = async (forChat = false) => {
    if (!kinds.length || busy) return;
    busy = "analyzing";
    error = "";
    cloudNote = "";
    try {
      await clearMarkers();
      const result = await analyzeAfterEffectsSfx(scope, density);
      if (!result.ok) { error = result.message; dropPlan(); return; }
      rememberPlaced();
      await forgetDeleted(result.compositionId);
      const moments = limitSfxMoments(result.moments.filter(moment => kinds.includes(moment.type)));
      // The list is drawn while cloud sounds are still loading, so every moment needs its row first.
      choicesByMoment = moments.map(() => []);
      rows = moments.map(() => newSfxRow(null));
      closeChatChanges();
      analysis = { ...result, moments };
      capped = result.moments.length >= SFX_MAX_MOMENTS;
      cloudSounds = [];
      if (cloudEnabled && analysis.moments.length) {
        const types = Array.from(new Set(analysis.moments.map(moment => moment.type)));
        const searches = await Promise.allSettled(types.map(type => onSearchCloud(type)));
        const found = new Map<string, SoundFile>();
        searches.forEach(outcome => { if (outcome.status === "fulfilled") outcome.value.forEach(sound => found.set(sound.id, sound)); });
        cloudSounds = Array.from(found.values());
        if (searches.some(outcome => outcome.status === "rejected")) cloudNote = "Some cloud suggestions are unavailable. Local suggestions remain available.";
      }
      applyRules();
      if (!analysis.moments.length) error = "No matching animation moments. Try a wider scope or more sound types.";
    } catch (cause) {
      error = messageOf(cause);
      dropPlan();
    } finally { busy = ""; }
    suggestions?.scrollIntoView({ block: "start" });
    if (forChat && !turn) return;
    await listen(!forChat);
    if (!forChat) await refine(true);
  };

  const markPlan = async () => {
    if (!analysis || !approvedCount || busy) return;
    busy = "marking";
    error = "";
    try {
      const markers = analysis.moments.flatMap((moment, index) => {
        const sound = chosenSound(index);
        return sound ? [{ key: index + 1, time: momentTime(index), name: `${moment.type}: ${sound.name}`, comment: `${sound.name} at ${momentLevel(index)} dB. ${moment.reason}: ${moment.layer}` }] : [];
      });
      const result = await syncSfxMarkers(analysis.compositionId, markers);
      if (!result.ok) throw new Error(result.message);
      markedKeys = result.keys;
      markedOn = { id: analysis.compositionId, name: analysis.compositionName };
      onNotice("success", `Marked ${result.keys.length} planned SFX. Delete a marker to drop its sound, then add.`);
    } catch (cause) {
      error = messageOf(cause);
    } finally { busy = ""; }
  };

  const dropDeletedMarkers = async () => {
    if (!analysis || !markedKeys.length) return;
    const left = await syncSfxMarkers(analysis.compositionId);
    if (!left.ok) throw new Error(left.message);
    markedKeys.forEach(key => { if (!left.keys.includes(key)) rows[key - 1].on = false; });
    markedKeys = left.keys;
  };

  const decode = (sound: SoundFile) => decodeAudioWaveformChannels(sound.path, sound.size, sound.modifiedAt, sound.duration);
  const measure = async (sound: SoundFile) => {
    const channels = await decode(sound);
    return (channels.length ? sfxShapeFromChannels(channels, decodedDuration(channels) || sound.duration) : null) || sfxShapeFromSound(sound);
  };

  const partKey = (sound: SoundFile, kind: SfxKind) => `${earKey(sound)}|${kind}`;
  const parts = new Map<string, FoundPart | null>();
  let skipFinding = false;
  // shortcut: only files already on this computer, find the part after the download if long cloud sounds are placed often.
  const bestPart = async (sound: SoundFile, kind: SfxKind): Promise<FoundPart | null> => {
    if (!sound.path) return null;
    let duration = sound.duration;
    if (!(duration > 0)) {
      // The library knows a length only after a file was opened once.
      const channels = await decode(sound);
      duration = decodedDuration(channels) || sfxDuration(sound);
      if (channels.length) onMeasured(sound, channels);
    }
    if (!isLongSfx(kind, duration)) return null;
    const key = partKey(sound, kind);
    let skipped = !heard || skipFinding;
    if (!skipped && !parts.has(key)) {
      try {
        const result = await untilStopped(platform().ears.find(ai.ears.path, SFX_PHRASES[kind][0], sound.path));
        // A failed question is asked again next time; "nothing fits" is remembered.
        if (result.ok) parts.set(key, result.data);
      } catch (_stopped) { skipped = skipFinding = true; }
    }
    const part = parts.get(key) || null;
    usedParts[key] = part ? `Only ${part.start.toFixed(2)} to ${part.end.toFixed(2)} s of this file is used`
      : `Long file, used whole${skipped ? "" : ": no clean moment was found"}`;
    return part;
  };

  // Returns the file to place, where its hit is, and the gain the host still has to apply.
  const prepare = async (sound: SoundFile, kind: SfxKind, level: number) => {
    // A created sound is copied into the project whole; of a long recording only its best moment is.
    const part = sound.id.startsWith(CREATED) ? { start: 0, end: sound.duration } : await bestPart(sound, kind);
    const source = await onPrepareRemote(sound, isResolve ? 0 : undefined, part);
    if (!source.path) throw new Error(`${sound.name} could not be prepared for the host.`);
    const shape = await measure(source);
    const gainDb = sfxGain(level, shape);
    // Resolve has no clip gain to script, so the level is written into the file.
    const ready = isResolve && gainDb ? await onPrepareRemote(sound, gainDb, part) : source;
    if (!ready.path) throw new Error(`${sound.name} could not be prepared for the host.`);
    return { path: ready.path, name: ready.name, channels: ready.channels, sourceId: ready.id, peakOffset: sfxAlignOffset(kind, shape), gainDb };
  };

  // Passes that could not be stored; loading the stored ones must not lose them.
  let unsaved: { pass: SfxPass; projectPath: string }[] = [];
  const loadPasses = async () => {
    const project = await getHostProjectContext();
    // An unsaved project has no stored passes; keep the ones from this session.
    if (!project.ok || !project.projectPath) return;
    const result = await platform().storage.getSfxPasses(project.projectPath);
    if (!result.ok) return;
    const missing = unsaved.filter(item => (!item.projectPath || item.projectPath === project.projectPath) && !result.data.some(pass => pass.id === item.pass.id));
    passes = [...result.data, ...missing.map(item => item.pass)].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  };

  // The panel keeps the pass even when it cannot be saved, so undo works until the panel closes.
  const savePass = async (change: { add?: SfxPass; remove?: string }) => {
    passes = [...passes.filter(pass => pass.id !== change.remove), ...(change.add ? [change.add] : [])];
    const project = await getHostProjectContext();
    const result = project.ok && project.projectPath ? await platform().storage.updateSfxPasses(project.projectPath, change) : null;
    unsaved = unsaved.filter(item => item.pass.id !== change.remove);
    if (result?.ok) return;
    if (change.add) unsaved.push({ pass: change.add, projectPath: project.ok && project.projectPath || "" });
    if (saveWarned) return;
    saveWarned = true;
    onNotice("warning", "This SFX pass could not be saved with the project. Undo works only while the panel stays open.");
  };

  const undoPass = async () => {
    if (busy) return;
    error = "";
    try {
      const message = await removeLastPass();
      if (open) onNotice("success", message); // The bar in the chat shows it.
    } catch (cause) {
      error = messageOf(cause);
    } finally { busy = ""; }
  };

  const removeLastPass = async () => {
    if (!lastPass) throw new Error("There are no added sounds to take back.");
    busy = "undoing";
    const pass = $state.snapshot(lastPass) as SfxPass;
    const result = await removeSfxPass(pass);
    if (!result.ok) throw new Error(result.message);
    if (pass.id === passId) {
      rows.forEach(row => { row.placed = null; row.locked = ""; });
      passId = "";
    }
    older = older.filter(item => item.passId !== pass.id);
    rows.forEach((row, index) => { if (row.why === COVERED && !isCovered(analysis!.moments[index])) Object.assign(row, { on: true, why: "" }); });
    await savePass({ remove: pass.id });
    return result.message;
  };

  // One undo pass per plan, holding what is on the timeline now.
  const savePlan = async () => {
    if (!analysis) return;
    const items = rows.flatMap(({ placed }) => placed ? [{ id: placed.id, path: placed.path }] : []);
    const saved = passes.find(pass => pass.id === passId);
    if (JSON.stringify(saved?.items || []) === JSON.stringify(items)) return;
    const remove = saved?.id;
    passId = passId || newId();
    await savePass({ remove, add: items.length ? {
      id: passId, createdAt: new Date().toISOString(), compositionId: String(analysis.compositionId), compositionName: analysis.compositionName, items,
    } : undefined });
  };

  // Finds out what the editor moved or deleted by hand since the sounds were placed.
  const checkPlaced = async (): Promise<string[]> => {
    const held = rows.flatMap((row, index) => row.placed ? [index] : []);
    if (!analysis || !held.length) return [];
    const result = await changeSfxItems(analysis.compositionId, held.map(index => {
      const { id, path, start } = rows[index].placed!;
      return { id, path, start };
    }));
    if (!result.ok) throw new Error(result.message);
    // All of them gone means the host's own undo, so the plan stays ready to be added again.
    const undone = held.length > 1 && result.items.every(item => item.state === "gone");
    const notes: string[] = [];
    held.forEach((index, position) => {
      const row = rows[index];
      const { state } = result.items[position];
      if (state === "gone") {
        Object.assign(row, { placed: null, locked: "", on: row.on && undone });
        if (!undone) notes.push(sfxStateText(analysis!.moments[index], state));
      } else {
        if (state === "moved" && !row.locked) notes.push(sfxStateText(analysis!.moments[index], state));
        row.locked = state === "moved" ? "moved" : "";
      }
    });
    await savePlan();
    return notes;
  };

  // Brings these rows of the timeline in line with the plan. Returns what was left alone and why.
  const syncTimeline = async (indexes: number[], mine = turn): Promise<{ notes: string[]; message: string }> => {
    const { compositionId, moments, frameDuration } = analysis!;
    const notes: string[] = [];
    const planned = indexes.filter(isPending).flatMap(index => {
      const sound = chosenSound(index);
      if (isIncluded(index) && !sound) { notes.push(`${sfxMomentName(moments[index])}: its sound is no longer in the library.`); return []; }
      const { placed } = rows[index];
      const { frame, type } = moments[index];
      return [{ index, sound, placed, kind: type, level: momentLevel(index), time: momentTime(index), frame: frame === undefined ? undefined : frame + momentFrames(index) }];
    });
    const preparing = new Map<string, () => Promise<Awaited<ReturnType<typeof prepare>>>>();
    const jobKey = ({ kind, level, sound }: typeof planned[number]) => `${kind}:${level}:${sound?.id}`;
    for (const job of planned) if (job.sound) preparing.set(jobKey(job), () => prepare(job.sound!, job.kind, job.level));
    const prepared = new Map<string, Awaited<ReturnType<typeof prepare>>>();
    const queue = Array.from(preparing);
    const failures = new Set<string>();
    skipFinding = false;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (next < queue.length) {
        const [key, start] = queue[next++];
        // One damaged file or failed download must not stop the others.
        try { prepared.set(key, await start()); }
        catch (cause) { failures.add(messageOf(cause)); }
      }
    }));
    // Stopped while files were prepared: nothing has touched the timeline yet.
    if (turn !== mine) throw new Error("Stopped.");
    // A sound that could not be prepared leaves its row, and what is on the timeline for it, as it was.
    const jobs = planned.filter(job => !job.sound || prepared.has(jobKey(job)));
    if (failures.size) {
      const reasons = Array.from(failures).slice(0, 3).join(" ");
      if (!jobs.length) throw new Error(reasons);
      notes.push(`${planned.length - jobs.length} SFX could not be prepared and were left out. ${reasons}`);
    }

    // A clip whose head was cut at the start of the timeline cannot simply slide, so it is placed anew.
    const changing = jobs.flatMap(job => job.placed ? [{ ...job, placed: job.placed, ready: prepared.get(jobKey(job)) }] : []).map(job => ({
      ...job,
      ready: !isResolve && job.ready && job.placed.soundId === job.sound?.id && Math.min(job.time, job.placed.time) >= job.placed.peakOffset ? job.ready : undefined,
    }));
    if (changing.length) {
      const result = await changeSfxItems(compositionId, changing.map(({ placed: { id, path, start, time, gainDb }, ready, ...job }) => ({
        id, path, start, ...(ready ? { shift: job.time - time, gain: ready.gainDb - gainDb } : { remove: true }),
      })));
      if (!result.ok) throw new Error(result.message);
      changing.forEach(({ index, placed, ready, level, time }, position) => {
        const row = rows[index];
        const { state, start } = result.items[position];
        if (state === "ok") {
          row.placed = ready ? { ...placed, start, level, time, gainDb: ready.gainDb } : null;
          return;
        }
        if (state !== "gone" || row.on) notes.push(sfxStateText(moments[index], state));
        if (state === "gone") { row.placed = null; row.on = false; return; }
        if (state === "moved") row.locked = "moved";
        // The timeline kept the old sound, so the plan shows it again.
        Object.assign(row, {
          soundId: placed.soundId, on: true, gainDb: placed.level - Number(levels[moments[index].type]),
          nudgeFrames: Math.round((placed.time - moments[index].time) / frameDuration) - Number(offsetFrames || 0), placed: { ...placed, start },
        });
      });
    }

    const adding = jobs.filter(({ index, sound }) => sound && isIncluded(index) && !rows[index].placed && !rows[index].locked);
    let message = `Updated ${changing.length} SFX on the timeline.`;
    let failure = "";
    if (adding.length) {
      busy = "placing";
      const placements: SfxPlacement[] = adding.map(job => ({ ...prepared.get(jobKey(job))!, time: job.time, frame: job.frame }));
      const placing = await placeAfterEffectsSfx(compositionId, placements);
      // A batch that stopped early still reports what it placed, so that can be undone.
      for (const { index: position, id, path, start } of placing.items) {
        const { index, sound, level, time } = adding[position];
        const { peakOffset, gainDb } = placements[position];
        rows[index].placed = { id, path, start, soundId: sound!.id, level, time, peakOffset, gainDb };
      }
      if (!placing.ok) failure = placing.message;
      else for (const { index } of adding) {
        if (rows[index].placed) continue;
        if (placing.placed > placing.items.length) rows[index].locked = "untracked";
        else notes.push(`${sfxMomentName(moments[index])}: it had no free track or could not be placed.`);
      }
      if (!changing.length) message = placing.message;
    }
    await savePlan();
    if (failure) throw new Error(failure);
    return { notes, message };
  };

  const putOnTimeline = async () => {
    if (!analysis || !(anyPlaced || approvedCount)) throw new Error("There are no planned sounds to add.");
    const checking = !pendingCount;
    const mine = turn;
    busy = "preparing";
    const notes = await checkPlaced();
    await dropDeletedMarkers();
    const pending = checking ? [] : rows.flatMap((_row, index) => isPending(index) ? [index] : []);
    if (!pending.length && !anyPlaced) throw new Error(checking ? "The sounds of this plan are no longer on the timeline." : "Every planned sound was removed. Analyze again to make a new plan.");
    const result = pending.length ? await syncTimeline(pending, mine) : { notes: [], message: "The timeline was checked." };
    await clearMarkers();
    return { notes: [...notes, ...result.notes], message: result.message };
  };

  const add = async () => {
    if (busy) return;
    error = "";
    try {
      const { notes, message } = await putOnTimeline();
      error = notes.join(" ");
      if (open) onNotice(error ? "warning" : "success", message);
    } catch (cause) {
      error = messageOf(cause);
      if (open) onNotice("error", error);
    } finally { busy = ""; }
  };

  // Rows on the timeline change there at once; before "Add SFX" only the plan changes.
  const applyRows = async (next: SfxRow[], addNew = true) => {
    const before = rows.map(row => ({ ...row }));
    const onTimeline = anyPlaced;
    rows = next;
    const notes: string[] = [];
    if (onTimeline) {
      try { notes.push(...(await syncTimeline(diffSfxRows(before, rows).map(change => change.index).filter(index => addNew || rows[index].placed))).notes); }
      catch (cause) { notes.push(`The plan changed, but the timeline did not follow completely: ${messageOf(cause)}`); }
    }
    return { notes, changes: $state.snapshot(diffSfxRows(before, rows)) };
  };

  const searchByEar = async (query: string, sounds: SoundFile[]): Promise<SoundFile[]> => {
    const candidates = new Map(sounds.filter(sound => sound.path).map(sound => [sound.path, sound]));
    if (!heard || !candidates.size) return [];
    const files = Array.from(candidates.keys()).slice(0, 150);
    const scores = await rankByEar(query, files).catch((cause): Record<string, number | null> => {
      if (messageOf(cause) === "Stopped.") throw cause;
      return {}; // The search by name still answers.
    });
    return files.filter(file => (scores[file] ?? 0) >= 2).sort((a, b) => scores[b]! - scores[a]!).slice(0, 4).map(file => candidates.get(file)!);
  };

  const findSounds = async ({ indexes, query }: { indexes: number[]; query: string }) => {
    const local = availableSounds.filter(sound => sound.path);
    const named = searchSfxSounds(query, local, 12);
    const heardNow = await searchByEar(query, [...named, ...indexes.flatMap(index => choicesByMoment[index]), ...local.filter(sound => earScores[earKey(sound)])]);
    const found = [...heardNow, ...named.filter(sound => !heardNow.some(item => item.id === sound.id)).slice(0, 4 - heardNow.length)];
    if (cloudEnabled) found.push(...await onSearchCloud(query).then(sounds => sounds.slice(0, 7 - found.length), () => []));
    indexes.forEach(index => addChoices(index, found, true));
    return `A search for "${query}" found ${found.length} sounds.`;
  };

  const newMessage = (role: SfxChatMessage["role"], text: string, failed = false): SfxChatMessage => ({ id: newId(), role, text, failed, notes: [], changes: [] });

  const scanForChat = async (wanted?: SfxScope) => {
    if (wanted) scope = wanted;
    busy = "";
    await analyze(true);
    if (wanted || !turn || analysis?.moments.length || scope !== "selected") return;
    scope = "comp";
    await analyze(true);
  };

  const describeTimeline = () => [
    analysis?.moments.length ? `${analysis.moments.length} moments were found in ${scope === "selected" ? "the selection" : scope === "comp" ? "the whole timeline" : "the marked range"}.` : `No plan: ${error || "nothing was found."}`,
    anyPlaced ? `${rows.filter(row => row.placed).length} sounds of this plan are on the timeline.` : analysis?.moments.length ? "This plan is not on the timeline." : "",
    rows.some(row => row.why === COVERED) ? `${rows.filter(row => row.why === COVERED).length} moments are off because a sound of an earlier plan is already there.` : "",
    lastPass ? `${lastPass.items.length} sounds were added last and can be undone.` : "",
    chatOptions.autoAdd ? "" : "The editor chose to add sounds with the Add button below the chat, so \"place\" and \"add\" only get new sounds ready. Say that.",
  ].filter(Boolean).join(" ");

  const sendMessage = async (message: string) => {
    if (busy || turn || ai.mode === "off") return;
    const mine = turn = newId();
    const checkStopped = () => { if (turn !== mine) throw new Error("Stopped."); };
    const history = chat.filter(item => !item.failed).map(item => ({ role: item.role, text: item.undone ? `${item.text} (The editor undid this change.)` : item.text }));
    chat.push(newMessage("editor", message));
    error = "";
    const notes: string[] = [];
    let scanned = false;
    let found = "";
    try {
      // Without a plan the AI has nothing to talk about, so one is made first. A question is still answered when that fails.
      if (!analysis?.moments.length) await scanForChat();
      for (;;) {
        checkStopped();
        busy = "chatting";
        // The AI can still talk, or scan what is open now, when the plan belongs to another timeline.
        let unreachable = "";
        notes.push(...await checkPlaced().catch(cause => { unreachable = ` The plan cannot be reached now: ${messageOf(cause)}`; return []; }));
        checkStopped();
        // A cloud sound that is attached must be known by its ID, also after a scan emptied this list.
        const given = attached;
        if (given && !soundsById.has(given.id)) cloudSounds = [...cloudSounds, given];
        const current = analysis || { ok: true, message: "", compositionId: "", compositionName: "", frameDuration: 0, analyzedLayers: 0, moments: [] };
        const plan = { moments: current.moments, choices: analysis ? choicesByMoment : [], rows: analysis ? rows : [] };
        const request = buildSfxChatRequest({
          message, selected: analysis ? selectedRow : null, attached: given, history, rows: plan.rows, found, canCreate, heard, brief, host: detectHost(), analysis: current, choices: plan.choices, levels,
          redactLayerNames: ai.redactLayerNames, timeline: describeTimeline() + unreachable,
        });
        aiPrompt = request.prompt;
        planId = mine;
        const result = await platform().ai.plan({ operationId: planId, settings: $state.snapshot(ai) as AiSettings, prompt: request.prompt, chat: true });
        checkStopped();
        if (!result.ok) throw new Error(result.error.message);
        const answer = readSfxChat(result.data, request);
        if (answer.scan && !scanned) {
          scanned = true;
          await scanForChat(answer.scan);
          continue;
        }
        if (answer.search && !found) {
          found = await findSounds(answer.search);
          continue;
        }
        let changes: SfxChatMessage["changes"] = [];
        if (answer.undo) notes.push(await removeLastPass().catch(messageOf));
        if (answer.edits.length) {
          const created = await createForChat(answer.edits, request);
          checkStopped();
          busy = "chatting";
          const next = applySfxEdits(created.ready, request, { ...plan, choices: analysis ? choicesByMoment : [] }, {
            levels, attached: given, frameDuration: current.frameDuration, suggest: (moment: SfxMoment) => suggestSfx([moment], availableSounds, style, pinnedDirectories, intensity, heard)[0],
          });
          notes.push(...created.notes, ...next.refused);
          if (analysis) {
            // Rows and moments must stay the same length, so the new moments go in first.
            const added = next.rows.slice(rows.length).map(row => ({ ...row, on: false }));
            choicesByMoment = next.choices;
            rows = [...rows, ...added];
            analysis.moments = next.moments;
            const applied = await applyRows(next.rows, chatOptions.autoAdd);
            notes.push(...applied.notes);
            changes = applied.changes;
          }
        }
        // The edits above stay in the plan when placing fails, so their message is shown either way.
        const wanted = answer.place && turn === mine;
        if (!chatOptions.autoAdd && pendingCount && (wanted || anyPlaced)) notes.push(`Ready. Click "${anyPlaced ? `Update ${pendingCount}` : `Add ${approvedCount}`} SFX" to put it on the timeline.`);
        const failure = wanted && chatOptions.autoAdd ? await putOnTimeline().then(({ message: placed, notes: left }) => { notes.push(placed, ...left); return ""; }, messageOf) : "";
        if (failure) notes.push(`Not added to the timeline: ${failure}`);
        chat.push({ ...newMessage("assistant", answer.reply), notes, changes });
        return;
      }
    } catch (cause) {
      chat.push({ ...newMessage("assistant", messageOf(cause), true), notes });
    } finally {
      busy = "";
      if (turn === mine) turn = "";
    }
  };

  const retryMessage = () => {
    const question = chat[chat.length - 2];
    if (busy || turn || question?.role !== "editor") return;
    chat.splice(-2);
    void sendMessage(question.text);
  };

  const stopMessage = () => {
    turn = "";
    stopWaiting();
    void platform().ai.cancel(planId);
  };

  const CHAT_STATUS: Partial<Record<typeof busy, string>> = {
    analyzing: "Looking at your timeline…", listening: "Starting earshot…", creating: "Creating a sound…", preparing: "Preparing sounds…",
    placing: "Changing the timeline…", undoing: "Taking sounds back…", reverting: "Taking the change back…", marking: "Marking the plan…", planning: "Planning…",
  };

  const undoMessage = async (id: string) => {
    const message = chat.find(item => item.id === id);
    if (!message || busy) return;
    busy = "reverting";
    try {
      const checked = await checkPlaced();
      const kept = message.changes.flatMap(({ index }) => rows[index].locked ? [sfxLockedText(analysis!.moments[index], rows[index].locked as "moved")] : []);
      const { notes } = await applyRows(undoSfxChanges(rows, message.changes));
      message.undone = true;
      message.notes = [...checked, ...kept, ...notes];
    } catch (cause) {
      message.notes = [messageOf(cause)];
    } finally { busy = ""; }
  };

  const describeChange = (change: SfxRowChange) => ({
    title: sfxMomentName(analysis!.moments[change.index]),
    text: sfxChangeText(change, id => soundsById.get(id || "")?.name || "a sound"),
    sound: soundsById.get((change.after.on ? change.after : change.before).soundId || ""),
  });
  let followUps = $derived(anyPlaced ? ["Make them all a bit quieter", "Remove the weakest sounds", "Take them all back"]
    : approvedCount ? ["Add them to the timeline", "Make it calmer", "Explain your choices"] : []);

  $effect(() => saveChat(chat, chatOptions));
  $effect(() => { if (libraryPlaying || (!open && !chatOpen)) stopPreview(); });

  $effect(() => { if (open || chatOpen) void loadPasses().catch(() => undefined); });

  $effect(() => {
    if (!open || !dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const background = Array.from(document.querySelectorAll<HTMLElement>(".topbar, .panel-body, .transport-bar, .ai-chat-panel"));
    const previousAriaHidden = background.map((element) => element.getAttribute("aria-hidden"));
    background.forEach((element) => element.setAttribute("aria-hidden", "true"));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); if (!busy) onClose(); return; }
      if (event.key !== "Tab") return;
      const focusable = Array.from(dialog?.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary') || []);
      if (!focusable.length) return;
      if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable[focusable.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) { event.preventDefault(); focusable[0].focus(); }
    };
    window.addEventListener("keydown", onKey, true);
    window.setTimeout(() => { if (!dialog?.contains(document.activeElement)) dialog?.querySelector<HTMLElement>("button")?.focus(); }, 0);
    return () => {
      stopPreview();
      window.removeEventListener("keydown", onKey, true);
      background.forEach((element, index) => {
        const value = previousAriaHidden[index];
        if (value === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", value);
      });
      previous?.focus();
    };
  });
</script>

{#if chatOpen}
  <div class="ai-chat-panel" class:is-wide={chatOptions.wide} role="dialog" aria-label="AI Chat">
    <SfxChat bind:draft={chatDraft} bind:options={chatOptions} bind:attached messages={chat} {ai} {onAi} {picked} {followUps} playingId={previewId} canUndo={!!analysis} disabled={!!busy || !!turn || !settingsValid || !kinds.length}
      status={busy ? CHAT_STATUS[busy] || "Thinking…" : turn ? "Thinking…" : ""} canStop={!!turn && busy !== "placing" && busy !== "undoing"}
      place={isResolve ? "timeline" : isPremiere ? "sequence" : "composition"}
      about={analysis && selectedRow !== null && analysis.moments[selectedRow] ? sfxMomentName(analysis.moments[selectedRow]) : ""} onForget={() => selectedRow = null}
      describe={describeChange} onPreview={preview} onSelect={(index) => selectedRow = index} onRetry={retryMessage}
      onSend={sendMessage} onStop={stopMessage} onUndo={undoMessage} onConnect={onOpenSettings} onNew={() => { chat = []; selectedRow = null; attached = null; }} onClose={onCloseChat}>
      {#snippet settings()}
        <label class="ai-chat-field"><span>Look at</span><select bind:value={scope} disabled={!!busy || !!turn} onchange={dropPlan}><option value="selected">{scopeLabels[0]}</option><option value="comp">{scopeLabels[1]}</option>{#if scopeLabels[2]}<option value="workarea">{scopeLabels[2]}</option>{/if}</select></label>
        <label class="ai-chat-field"><span>Amount</span><select bind:value={density} disabled={!!busy || !!turn} onchange={dropPlan}><option value="sparse">Sparse</option><option value="balanced">Balanced</option><option value="detailed">Detailed</option></select></label>
        <label class="ai-chat-field"><span>Style</span><select bind:value={style} disabled={!!busy || !!turn} onchange={dropPlan}><option value="mixed">Mixed</option><option value="clean">Clean</option><option value="organic">Organic</option><option value="digital">Digital</option></select></label>
        <small>A change here makes a new plan with your next message.</small>
      {/snippet}
      {#if analysis?.moments.length || lastPass}
        <div class="ai-chat-plan">
          <small>{analysis?.moments.length ? anyPlaced ? `${rows.filter(row => row.placed).length} sounds on the ${isResolve || isPremiere ? "timeline" : "composition"}` : `${approvedCount} sounds planned, not added yet` : "Sounds added earlier"}</small>
          {#if analysis?.moments.length}<button class="ghost-button" type="button" disabled={!!busy || !!turn} onclick={onOpenPlan}>Open plan</button>{/if}
          {#if lastPass}<button class="ghost-button" type="button" disabled={!!busy || !!turn} title={`Remove the ${lastPass.items.length} sounds last added to ${lastPass.compositionName}, also those you moved`} onclick={undoPass}>Undo {lastPass.items.length} SFX</button>{/if}
          {#if analysis?.moments.length && (pendingCount || !anyPlaced)}<button class="primary-button" type="button" disabled={!!busy || !!turn || !(approvedCount || anyPlaced) || !settingsValid} onclick={add}>{anyPlaced ? `Update ${pendingCount} SFX` : `Add ${approvedCount} SFX`}</button>{/if}
        </div>
      {/if}
      {#if error && !busy && !turn && (analysis?.moments.length || lastPass)}<p class="sfx-error" role="alert">{error}</p>{/if}
    </SfxChat>
  </div>
{/if}

{#if open}
  <div class="sheet-scrim sfx-scrim" role="presentation" onclick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div bind:this={dialog} class="bottom-sheet sfx-sheet" role="dialog" aria-modal="true" aria-label="SFX Assistant" tabindex="-1">
      <header class="sheet-header sfx-sheet-header">
        <div><strong><Icon name="sparkles" size={17} /> SFX Assistant</strong><small>Match sound to {isResolve ? "edits in the active timeline" : isPremiere ? "edits in the active sequence" : "motion in the active composition"}</small></div>
        <button class="ghost-button sfx-open-chat" type="button" disabled={!!busy} onclick={onOpenChat}><Icon name="chat" size={13} />AI Chat</button>
        <button class="sfx-icon-button" type="button" aria-label="Close SFX Assistant" title="Close SFX Assistant" disabled={!!busy} onclick={onClose}><Icon name="close" size={15} /></button>
      </header>
      <div class="sheet-body sfx-sheet-body">
        <fieldset class="sfx-setup" aria-labelledby="sfx-setup-title" disabled={!!busy}>
          <div class="sfx-section-heading">
            <span class="sfx-label" id="sfx-setup-title">Analysis setup</span>
            <small>Choose how motion becomes sound cues</small>
          </div>
          <div class="sfx-options" aria-label="Analysis options">
            <label><span>Scope</span><select bind:value={scope} title="Choose what to analyze" onchange={dropPlan}><option value="selected">{scopeLabels[0]}</option><option value="comp">{scopeLabels[1]}</option>{#if scopeLabels[2]}<option value="workarea">{scopeLabels[2]}</option>{/if}</select></label>
            <label><span>Density</span><select bind:value={density} title="Choose how many motion moments to detect" onchange={dropPlan}><option value="sparse">Sparse</option><option value="balanced">Balanced</option><option value="detailed">Detailed</option></select></label>
            <label><span>Style</span><select bind:value={style} title="Prefer matching sound names and tags" onchange={dropPlan}><option value="mixed">Mixed</option><option value="clean">Clean</option><option value="organic">Organic</option><option value="digital">Digital</option></select></label>
            <label><span>Intensity</span><select bind:value={intensity} title="Prefer soft or strong sounds" onchange={dropPlan}><option value="soft">Soft</option><option value="medium">Medium</option><option value="strong">Strong</option></select></label>
          </div>
          <div class="sfx-types" aria-label="Sound types">
            <span class="sfx-label">Sound types</span>
            <div class="sfx-chips">
              {#each SFX_KINDS as kind}
                <button class:is-active={kinds.includes(kind)} type="button" title={`Include ${kind} sounds`} aria-pressed={kinds.includes(kind)} onclick={() => toggleKind(kind)}>{kind}</button>
              {/each}
            </div>
          </div>
          <div class="sfx-options sfx-timing" aria-label="Placement options">
            <label><span>Offset · frames</span><input type="number" min="-120" max="120" step="1" bind:value={offsetFrames} title="Shift sound timing in frames" /></label>
            {#each SFX_KINDS.filter(kind => kinds.includes(kind)) as kind (kind)}
              <label><span>{kind} · peak dB</span><input type="number" min="-48" max="0" step="1" bind:value={levels[kind]} title={`Loudest point of each ${kind} sound`} /></label>
            {/each}
          </div>
          {#if ai.mode !== "off"}
            <label class="sfx-brief"><span class="sfx-label">Brief for the AI</span><textarea bind:value={brief} maxlength="2000" rows="2" placeholder="Optional. For example: calm product film, soft clicks, one big hit on the logo"></textarea></label>
          {/if}
        </fieldset>
        <section class="sfx-suggestions" bind:this={suggestions} aria-labelledby="sfx-suggestions-title">
          <div class="sfx-analysis-heading"><span class="sfx-label" id="sfx-suggestions-title">Suggestions</span>{#if analysis}<small>{analysis.moments.length} moments · {analysis.analyzedLayers} {isResolve || isPremiere ? "clips" : "layers"}</small>{/if}</div>
          {#if error}<p class="sfx-error" role="alert">{error}</p>{/if}
          {#if capped && analysis}<p class="sfx-cloud-note" role="status">This plan holds the {SFX_MAX_MOMENTS} strongest moments. Choose a smaller part of the timeline to get more.</p>{/if}
          {#if cloudNote}<p class="sfx-cloud-note" role="status">{cloudNote}</p>{/if}
          {#if earNote}<p class="sfx-ai-note" role="status">{earNote}</p>{/if}
          {#if busy === "planning"}<p class="sfx-ai-note" role="status">The AI is refining this plan. You can cancel and keep the plan shown here.</p>{:else if aiNote}<p class="sfx-ai-note" role="status">{aiNote}</p>{/if}
          {#if aiPrompt && analysis}<details class="sfx-ai-sent"><summary>What was sent to the AI</summary><pre>{aiPrompt}</pre></details>{/if}
          {#if analysis?.moments.length}
            {#if markedKeys.length}<p class="sfx-cloud-note" role="status">{markedKeys.length} planned sounds are marked on the timeline. Delete a marker to drop its sound.</p>{/if}
            <div class="sfx-moment-list">
              {#each order as index (index)}
                {@const moment = analysis.moments[index]}
                {@const row = rows[index]}
                {@const frozen = !!busy || Boolean(row.locked)}
                {@const choices = choicesByMoment[index] || []}
                {@const chosen = soundsById.get(row.soundId || "")}
                {@const fit = chosen && heard?.(chosen, moment.type)}
                {@const usedPart = chosen && usedParts[partKey(chosen, moment.type)]}
                <article class:disabled={!row.on} class:is-approved={Boolean(chosen) && row.on} class:is-selected={ai.mode !== "off" && selectedRow === index} class="sfx-moment" onfocusin={() => selectedRow = index}>
                  <input aria-label={`Include suggestion at ${moment.time.toFixed(2)} seconds`} type="checkbox" disabled={frozen} checked={row.on} onchange={(event) => row.on = event.currentTarget.checked} />
                  <div class="sfx-moment-main">
                    <div class="sfx-moment-title">{#if ai.mode !== "off"}<button type="button" aria-pressed={selectedRow === index} title="Select this sound for the chat" onclick={() => selectedRow = index}><b>{moment.time.toFixed(2)}s</b><span>{moment.type}</span></button>{:else}<b>{moment.time.toFixed(2)}s</b><span>{moment.type}</span>{/if}<small title={moment.reason}>{moment.layer}</small></div>
                    {#if choices.length}
                      <div class="sfx-moment-choice">
                        <select aria-label={`Sound for ${moment.type} at ${moment.time.toFixed(2)} seconds`} title="Replace suggested sound" disabled={frozen} value={row.soundId || ""} onchange={(event) => { row.soundId = event.currentTarget.value || null; row.why = ""; }}>
                          <option value="">Skip sound</option>
                          {#if chosen && !choices.some(choice => choice.id === chosen.id)}<option value={chosen.id}>{!chosen.path ? "☁ " : ""}{chosen.name}</option>{/if}
                          {#each choices as choice}<option value={choice.id}>{!choice.path ? "☁ " : ""}{choice.name}</option>{/each}
                        </select>
                        {#if chosen && !chosen.path}<span class="sfx-cloud-indicator" title="Cloud sound"><Icon name="cloud" size={14} /></span>{/if}
                        <button class="sfx-icon-button" class:is-playing={Boolean(previewId) && previewId === row.soundId} aria-pressed={Boolean(previewId) && previewId === row.soundId} type="button" title={previewId === row.soundId ? "Stop preview" : "Preview selected sound"} aria-label={`Preview sound for ${moment.type}`} disabled={!row.soundId} onclick={() => { if (chosen) preview(chosen); }}><Icon name={previewId === row.soundId ? "stop" : "play"} size={14} /></button>
                      </div>
                      <div class="sfx-moment-fine">
                        <label>Peak dB<input type="number" min="-48" max="0" step="0.5" aria-label={`Peak level for ${moment.type} at ${moment.time.toFixed(2)} seconds`} disabled={frozen} value={momentLevel(index)} onchange={(event) => {
                          const value = event.currentTarget.valueAsNumber;
                          if (validSfxLevel(value)) row.gainDb = value - Number(levels[moment.type]);
                          event.currentTarget.value = String(momentLevel(index));
                        }} /></label>
                        <label>Shift, frames<input type="number" min={-MAX_ROW_NUDGE} max={MAX_ROW_NUDGE} step="1" aria-label={`Shift ${moment.type} at ${moment.time.toFixed(2)} seconds in frames`} disabled={frozen} value={row.nudgeFrames} onchange={(event) => {
                          const value = event.currentTarget.valueAsNumber;
                          if (Number.isInteger(value) && Math.abs(value) <= MAX_ROW_NUDGE) row.nudgeFrames = value;
                          event.currentTarget.value = String(row.nudgeFrames);
                        }} /></label>
                        {#if row.locked}<small>{row.locked === "moved" ? "Moved by hand, left alone" : "On the timeline, cannot be changed from here"}</small>{:else if row.placed}<small>{isPending(index) ? "Changed, not updated yet" : "On the timeline"}</small>{/if}
                      </div>
                      {#if fit !== undefined}<small class="sfx-ai-note">Listened: {fit >= 3 ? "strong" : fit >= 2 ? "fair" : "poor"} match for {moment.type}</small>{/if}
                      {#if usedPart}<small class="sfx-ai-note">{usedPart}</small>{/if}
                      {#if row.why}<small class="sfx-ai-note">{row.why === COVERED ? "" : "AI: "}{row.why}</small>{/if}
                    {:else}<small class="sfx-no-match">No indexed {moment.type} sounds. Import a matching folder or disable this moment.</small>{#if canCreate}<button class="ghost-button sfx-create" type="button" disabled={frozen} onclick={() => createForRow(index)}>{busy === "creating" ? "Creating…" : "Create a sound"}</button>{/if}{/if}
                  </div>
                </article>
              {/each}
            </div>
          {:else if !analysis && !error}
            <div class="sfx-empty"><span class="sfx-empty-icon"><Icon name="waveform" size={18} /></span><div><strong>Ready to analyze</strong><small>Scan the active {isResolve ? "timeline" : isPremiere ? "sequence" : "composition"} to preview sound placements.</small></div></div>
          {/if}
        </section>
      </div>
      <footer class="sheet-footer sfx-sheet-footer">
        <button class="ghost-button" type="button" disabled={!!busy || !kinds.length} onclick={() => analyze()}>{busy === "analyzing" ? "Analyzing…" : "Analyze"}</button>
        {#if busy === "listening" || (busy === "preparing" && stoppers.length)}<button class="ghost-button" type="button" onclick={stopWaiting}>Skip listening</button>
        {:else if busy === "planning"}<button class="ghost-button" type="button" onclick={() => void platform().ai.cancel(planId)}>Cancel AI</button>
        {:else if ai.mode !== "off" && analysis?.moments.length && !markedKeys.length && !anyPlaced}<button class="ghost-button" type="button" disabled={!!busy} title="Plan again with the current brief. Changes made to the rows are replaced" onclick={() => refine()}>Ask AI again</button>{/if}
        {#if lastPass}<button class="ghost-button" type="button" disabled={!!busy} title={`Remove the ${lastPass.items.length} sounds last added to ${lastPass.compositionName}, also those you moved`} onclick={undoPass}>{busy === "undoing" ? "Undoing…" : `Undo ${lastPass.items.length} SFX`}</button>{/if}
        {#if analysis?.moments.length && !anyPlaced}<button class="ghost-button" type="button" disabled={!!busy || !approvedCount || !settingsValid} title="Put a marker on the timeline for each planned sound" onclick={markPlan}>{busy === "marking" ? "Marking…" : "Mark plan"}</button>{/if}
        <button class="primary-button" type="button" disabled={!!busy || !(approvedCount || anyPlaced) || !settingsValid} onclick={add}>{busy === "preparing" ? "Preparing…" : busy === "placing" ? "Adding…" : busy === "listening" ? "Listening…" : busy === "planning" ? "AI is planning…" : !anyPlaced ? `Add ${approvedCount} SFX` : pendingCount ? `Update ${pendingCount} SFX` : "Check timeline"}</button>
      </footer>
    </div>
  </div>
{/if}
