<script lang="ts" module>
  import type { SfxRowChange } from "../sfxEdits";

  export type SfxChatMessage = {
    id: string;
    role: "editor" | "assistant";
    text: string;
    failed?: boolean;
    /** What was done, edits that were refused, and sounds that were left alone. */
    notes: string[];
    changes: SfxRowChange[];
    undone?: boolean;
  };
  export type SfxChatOptions = {
    /** Off: "add them" prepares the plan and leaves the last click to the editor. */
    autoAdd: boolean;
    wide: boolean;
  };

  const STORE = "sounddesigner.ai-chat.v1";
  const KEPT = 40;

  /** The last talk, without what is needed to undo it: that belongs to a plan that is gone. */
  export const loadChat = (): { messages: SfxChatMessage[]; options: SfxChatOptions } => {
    let stored: any = null;
    try { stored = JSON.parse(localStorage.getItem(STORE) || "null"); } catch (_error) { /* A damaged entry starts a new chat. */ }
    const messages = (Array.isArray(stored?.messages) ? stored.messages : []).filter((item: any) => item && typeof item.text === "string" && (item.role === "editor" || item.role === "assistant"));
    return {
      messages: messages.slice(-KEPT).map((item: any, index: number) => ({
        id: `stored-${index}`, role: item.role, text: item.text, failed: item.failed === true, undone: item.undone === true, changes: [],
        notes: Array.isArray(item.notes) ? item.notes.filter((note: unknown) => typeof note === "string") : [],
      })),
      options: { autoAdd: stored?.options?.autoAdd !== false, wide: stored?.options?.wide === true },
    };
  };
  export const saveChat = (messages: SfxChatMessage[], options: SfxChatOptions) => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ messages: messages.slice(-KEPT).map(({ role, text, failed, notes, undone }) => ({ role, text, failed, notes, undone })), options }));
    } catch (_error) { /* The chat works without being kept. */ }
  };
</script>

<script lang="ts">
  import Icon from "./Icon.svelte";
  import SfxChatModels from "./SfxChatModels.svelte";
  import ToolbarPopover from "./ToolbarPopover.svelte";
  import { onMount, type Snippet } from "svelte";
  import { MAX_CHAT_MESSAGE } from "../sfxEdits";
  import type { SoundFile } from "../types";
  import { AI_APPS, AI_PROVIDERS, type AiSettings } from "../../platform/aiSettings";

  let { draft = $bindable(), options = $bindable(), attached = $bindable(), messages, ai, canUndo, disabled, status, canStop, place, about, picked, followUps, playingId, children, settings, describe, onPreview, onSelect, onForget, onSend, onRetry, onStop, onUndo, onAi, onConnect, onNew, onClose }: {
    draft: string;
    options: SfxChatOptions;
    /** A library sound the message is about. */
    attached: SoundFile | null;
    messages: SfxChatMessage[];
    ai: AiSettings;
    /** The plan that the messages changed is still there. */
    canUndo: boolean;
    disabled: boolean;
    /** What is being done now, or empty. */
    status: string;
    canStop: boolean;
    place: string;
    /** The sound that "this one" means, or empty. */
    about: string;
    /** The sound selected in the library. */
    picked: SoundFile | null;
    followUps: string[];
    playingId: string;
    children?: Snippet;
    /** What to look at and how, inside the options menu. */
    settings: Snippet;
    describe: (change: SfxRowChange) => { title: string; text: string; sound?: SoundFile };
    onPreview: (sound: SoundFile) => void;
    onSelect: (index: number) => void;
    onForget: () => void;
    onSend: (text: string) => void;
    onRetry: () => void;
    onStop: () => void;
    onUndo: (id: string) => void;
    onAi: (value: AiSettings) => void;
    onConnect: () => void;
    onNew: () => void;
    onClose: () => void;
  } = $props();

  let connected = $derived(ai.mode !== "off");
  let model = $derived(ai.mode === "api" ? ai.api.model || AI_PROVIDERS[ai.api.provider].name : ai.local.model || AI_APPS[ai.local.app].name);
  let ideas = $derived([`Add fitting sound effects to my ${place}`, "What sounds would you use here, and why?", "It feels too busy. Remove the weakest sounds", "Make every whoosh quieter"]);
  let working = $derived(Boolean(status));
  let last = $derived(messages[messages.length - 1]);
  let log = $state<HTMLDivElement | null>(null);
  let input = $state<HTMLTextAreaElement | null>(null);
  let connect = $state<HTMLButtonElement | null>(null);
  let seconds = $state(0);
  let copied = $state("");
  // Someone reading an older answer is not pulled down by a new one.
  let atEnd = true;

  const ask = (text: string) => {
    atEnd = true;
    onSend(text);
    input?.focus(); // The clicked button goes away, and Escape must still reach the chat.
  };
  const send = () => {
    if (!draft.trim() || disabled) return;
    ask(draft.trim());
    draft = "";
  };
  const copy = (message: SfxChatMessage) => {
    // The Adobe panel has no clipboard API, so a hidden text box is copied.
    const box = document.createElement("textarea");
    box.value = message.text;
    box.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(box);
    box.select();
    if (document.execCommand("copy")) {
      copied = message.id;
      window.setTimeout(() => { if (copied === message.id) copied = ""; }, 1500);
    }
    box.remove();
    input?.focus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); }
    else if (event.key === "Escape" && canStop) { event.preventDefault(); event.stopPropagation(); onStop(); }
    else if (event.key === "ArrowUp" && !draft) {
      const before = messages.filter(message => message.role === "editor").pop();
      if (before) { event.preventDefault(); draft = before.text; }
    }
  };
  $effect(() => {
    void messages.length; void status;
    if (log && atEnd) log.scrollTop = log.scrollHeight;
  });
  $effect(() => {
    if (!working) return;
    seconds = 0;
    const timer = window.setInterval(() => seconds += 1, 1000);
    return () => window.clearInterval(timer);
  });
  $effect(() => {
    void draft; void options.wide;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  });
  onMount(() => { window.setTimeout(() => (input || connect)?.focus(), 0); });
</script>

<section class="ai-chat" aria-label="Chat with the AI">
  <header class="ai-chat-header">
    <strong><Icon name="chat" size={15} /> AI Chat</strong>
    {#if messages.length}<button class="sfx-icon-button" type="button" aria-label="New chat" title="New chat. This one is deleted" {disabled} onclick={onNew}><Icon name="add" size={15} /></button>{/if}
    <button class="sfx-icon-button ai-chat-widen" type="button" aria-label={options.wide ? "Narrow chat" : "Wide chat"} title={options.wide ? "Narrow chat" : "Wide chat"} aria-pressed={options.wide} onclick={() => options.wide = !options.wide}><Icon name="expand" size={14} /></button>
    <button class="sfx-icon-button" type="button" aria-label="Close AI Chat" title="Close AI Chat" onclick={onClose}><Icon name="close" size={15} /></button>
  </header>
  <div class="ai-chat-log" role="log" bind:this={log} onscroll={() => { if (log) atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40; }}>
    {#if !connected}
      <div class="ai-chat-start"><strong>Connect an AI to chat</strong><p>Use Claude Code, Codex or Gemini on this computer, or your own API key.</p><button bind:this={connect} class="primary-button" type="button" onclick={onConnect}>Connect an AI</button></div>
    {:else if !messages.length}
      <div class="ai-chat-start">
        <strong>What should it sound like?</strong>
        <p>Ask anything about sound for this edit, or tell me what to do. I can look at your {place}, choose and create sounds, add them, change them and take them back.</p>
        <div class="ai-chat-ideas">{#each ideas as idea}<button type="button" {disabled} onclick={() => ask(idea)}>{idea}</button>{/each}</div>
      </div>
    {/if}
    {#each messages as message (message.id)}
      <div class="ai-chat-message" class:is-editor={message.role === "editor"} class:is-failed={message.failed}>
        <p>{message.text}</p>
        {#each message.notes as note}<small>{note}</small>{/each}
        {#if message.undone}<small>Undone.</small>
        {:else if message.changes.length && canUndo}
          <details class="ai-chat-changes" open={message.changes.length < 5}>
            <summary><span>Changed {message.changes.length} {message.changes.length === 1 ? "sound" : "sounds"}</span><button class="ghost-button" type="button" {disabled} title="Take back only this message's changes" onclick={(event) => { event.preventDefault(); onUndo(message.id); }}>Undo</button></summary>
            <ul>
              {#each message.changes as change (change.index)}
                {@const { title, text, sound } = describe(change)}
                <li>
                  <button class="sfx-icon-button" class:is-playing={!!sound && playingId === sound.id} type="button" disabled={!sound} aria-label={`${sound && playingId === sound.id ? "Stop" : "Play"} ${sound?.name || "sound"}`} onclick={() => { if (sound) onPreview(sound); }}><Icon name={sound && playingId === sound.id ? "stop" : "play"} size={12} /></button>
                  <button class="ai-chat-change" type="button" title="Talk about this sound" onclick={() => { onSelect(change.index); input?.focus(); }}><b>{title}</b><span>{text}</span></button>
                </li>
              {/each}
            </ul>
          </details>
        {/if}
        {#if message.role === "assistant"}
          <div class="ai-chat-actions">
            {#if message.failed && message === last}<button type="button" {disabled} onclick={() => { atEnd = true; onRetry(); input?.focus(); }}><Icon name="refresh" size={12} />Try again</button>
            {:else if !message.failed}<button type="button" aria-label="Copy answer" onclick={() => copy(message)}><Icon name={copied === message.id ? "check" : "copy"} size={12} />{copied === message.id ? "Copied" : "Copy"}</button>{/if}
          </div>
        {/if}
      </div>
    {/each}
    {#if status}<p class="ai-chat-status"><i></i><span role="status">{status}</span>{#if seconds > 2}<span aria-hidden="true">{seconds} s</span>{/if}</p>
    {:else if connected && !disabled && !draft && last?.role === "assistant" && !last.failed}
      <div class="ai-chat-follow">{#each followUps as idea}<button type="button" onclick={() => ask(idea)}>{idea}</button>{/each}</div>
    {/if}
  </div>
  {#if connected}
    <div class="ai-chat-foot">
      {@render children?.()}
      <form class="ai-chat-input" onsubmit={(event) => { event.preventDefault(); send(); }}>
        {#if about || attached}
          <div class="ai-chat-context">
            {#if about}<button class="ai-chat-about" type="button" title="“This one” in your message means this sound. Click to forget it" onclick={onForget}>{about} ×</button>{/if}
            {#if attached}<button class="ai-chat-about" type="button" title="The AI can use this library sound. Click to take it away" onclick={() => attached = null}>♪ {attached.name} ×</button>{/if}
          </div>
        {/if}
        <textarea bind:this={input} bind:value={draft} rows="1" maxlength={MAX_CHAT_MESSAGE} aria-label="Message to the AI" placeholder="Message the AI…" title="Enter sends, Shift+Enter starts a new line, ↑ brings back your last message" onkeydown={onKey}></textarea>
        <div class="ai-chat-tools">
          <ToolbarPopover label="Choose the AI" icon="sparkles" caption={model}><SfxChatModels {ai} {onAi} {onConnect} /></ToolbarPopover>
          <ToolbarPopover label="Chat options" icon="sliders">
            <div class="ai-chat-menu">
              <label class="ai-chat-check"><input type="checkbox" bind:checked={options.autoAdd} /><span>Let the AI add sounds<small>Off: new sounds wait until you click Add.</small></span></label>
              {@render settings()}
            </div>
          </ToolbarPopover>
          {#if picked && picked.id !== attached?.id}<button class="ai-chat-attach" type="button" aria-label={`Attach ${picked.name}`} title={`Attach the selected sound: ${picked.name}`} onclick={() => { attached = picked; input?.focus(); }}><Icon name="attach" size={14} /></button>{/if}
          {#if draft.length > MAX_CHAT_MESSAGE * 0.8}<small>{MAX_CHAT_MESSAGE - draft.length} left</small>{/if}
          {#if canStop}<button class="ai-chat-send" type="button" aria-label="Stop" title="Stop (Esc)" onclick={onStop}><Icon name="stop" size={14} /></button>
          {:else}<button class="ai-chat-send" type="submit" aria-label="Send" title="Send (Enter)" disabled={disabled || !draft.trim()}><Icon name="send" size={15} /></button>{/if}
        </div>
      </form>
    </div>
  {/if}
</section>
