<script lang="ts">
  import { AI_APPS, AI_PROVIDERS, normalizeAiSettings, type AiAppId, type AiProviderId, type AiSettings, type AiStatus, type EarsStatus } from "../../platform/aiSettings";
  import { platform } from "../../platform/client";
  import { onDestroy, onMount } from "svelte";

  let { value = $bindable() }: { value: AiSettings } = $props();

  const TEST_ID = "settings-test";
  const appIds = Object.keys(AI_APPS) as AiAppId[];
  const providerIds = Object.keys(AI_PROVIDERS) as AiProviderId[];
  let status = $state<AiStatus | null>(null);
  let ears = $state<EarsStatus | null>(null);
  let earsNote = $state("");
  let key = $state("");
  let busy = $state<"checking" | "testing" | "saving" | "">("");
  let note = $state("");
  let failed = $state(false);
  let found = $derived(status?.apps.find(app => app.id === value.local.app));
  let keyHint = $derived(status?.keys[value.api.provider]);

  const report = (message: string, isError: boolean) => { note = message; failed = isError; };

  let scans = 0;
  // Set when the editor turns local AI on: the first app that is installed is then chosen for them.
  let pickInstalled = false;
  const pick = () => {
    if (!pickInstalled || !status) return;
    pickInstalled = false;
    if (value.mode === "local" && !value.local.path && !found && status.apps[0]) value.local = { app: status.apps[0].id, path: "", model: "" };
  };
  const refresh = async () => {
    const scan = ++scans;
    const result = await platform().ai.status(value.local.path ? { [value.local.app]: value.local.path } : {});
    if (scan !== scans) return;
    if (result.ok) { status = result.data; pick(); }
    else report(result.error.message, true);
  };
  const check = async () => {
    busy = "checking";
    report("", false);
    await refresh();
    busy = "";
  };
  const saveKey = async (next: string) => {
    busy = "saving";
    const { provider } = value.api;
    const result = await platform().ai.saveKey(provider, next);
    if (result.ok) {
      key = "";
      await refresh();
      report(next ? `${AI_PROVIDERS[provider].name} key saved.` : `${AI_PROVIDERS[provider].name} key removed.`, false);
    } else report(result.error.message, true);
    busy = "";
  };
  // A real request with made-up data, so it proves sign-in, model and answer format together.
  const test = async () => {
    busy = "testing";
    report("Waiting for an answer…", false);
    const result = await platform().ai.plan({
      operationId: TEST_ID, settings: normalizeAiSettings($state.snapshot(value)),
      prompt: 'This is a connection test. Answer with only this JSON object: {"placements":[],"skipped":[],"searches":[]}',
    });
    if (result.ok) report("Connected.", false);
    else report(result.error.message, true);
    busy = "";
  };
  const setMode = (mode: AiSettings["mode"]) => {
    value.mode = mode;
    report("", false);
    pickInstalled = mode === "local";
    if (mode !== "off" && !status) void check();
    else pick();
  };

  // A found location is shown but not stored, so an app that moves in an update is found again.
  const editPath = (input: HTMLInputElement, setting: { path: string }, foundPath = "") => {
    const typed = input.value.trim();
    setting.path = typed === foundPath && !setting.path ? "" : typed;
    input.value = typed || foundPath;
  };

  // Starts earshot once, which takes a few seconds, so only when the switch is on.
  const checkEars = async () => {
    ears = null;
    earsNote = "";
    if (!value.ears.on) return;
    earsNote = "Looking for earshot…";
    const path = value.ears.path;
    const result = await platform().ears.status(path);
    if (!value.ears.on || value.ears.path !== path) return;
    if (!result.ok) { earsNote = result.error.message; return; }
    ears = result.data;
    earsNote = [
      ears.listening ? `earshot ${ears.version} is ready.` : ears.problem,
      ears.creating ? "It can also create sounds." : "Creating sounds needs earshot 1.0.0 or newer.",
    ].join(" ");
  };

  // Nothing is started or looked up while AI is off.
  onMount(() => { if (value.mode !== "off") void check(); if (value.ears.on) void checkEars(); });
  onDestroy(() => { if (busy === "testing") void platform().ai.cancel(TEST_ID); });
</script>

<div class="settings-group">
  <span class="field-label">AI for SFX Assistant</span>
  <div class="choice-list" role="radiogroup" aria-label="AI for SFX Assistant">
    <label class="choice-row" class:is-selected={value.mode === "off"}>
      <input checked={value.mode === "off"} name="ai-mode" onchange={() => setMode("off")} type="radio" />
      <span><strong>Off</strong><small>Sounds are chosen on this computer. Nothing is sent to an AI.</small></span>
    </label>
    <label class="choice-row" class:is-selected={value.mode === "local"}>
      <input checked={value.mode === "local"} name="ai-mode" onchange={() => setMode("local")} type="radio" />
      <span><strong>AI app on this computer</strong><small>Uses the account you are signed in to in that app.</small></span>
    </label>
    <label class="choice-row" class:is-selected={value.mode === "api"}>
      <input checked={value.mode === "api"} name="ai-mode" onchange={() => setMode("api")} type="radio" />
      <span><strong>API key</strong><small>The AI company bills each plan to your key.</small></span>
    </label>
  </div>
  {#if value.mode !== "off"}
    <div class="settings-dependent-fields">
      {#if value.mode === "local"}
        <label class="select-field-row">
          <span><strong>App</strong><small>{busy === "checking" ? "Looking for installed apps…" : found ? `Found version ${found.version}` : value.local.path ? "Not found at this location" : "Not found on this computer"}</small></span>
          <select value={value.local.app} onchange={(event) => { const rescan = !!value.local.path; value.local = { app: event.currentTarget.value as AiAppId, path: "", model: "" }; report("", false); if (rescan) void check(); }}>
            {#each appIds as id}<option value={id}>{AI_APPS[id].name}{status && !status.apps.some(app => app.id === id) ? " (not found)" : ""}</option>{/each}
          </select>
        </label>
        <label class="text-field-row">
          <span><strong>Location</strong><small>{value.local.path ? "Entered by you." : found ? "Found automatically. You can edit it." : "Filled in when found, or type it here."}</small></span>
          <input autocomplete="off" value={value.local.path || found?.path || ""} name="ai-app-path" onchange={(event) => { editPath(event.currentTarget, value.local, found?.path); void check(); }} placeholder={`Full path of ${AI_APPS[value.local.app].command}`} spellcheck="false" type="text" />
        </label>
        <div class="settings-inline-buttons">
          <button class="ghost-button" disabled={!!busy} onclick={() => { value.local.path = ""; void check(); }} title="Search this computer again and use what is found" type="button">{busy === "checking" ? "Scanning…" : "Scan for AI apps"}</button>
        </div>
        <label class="text-field-row">
          <span><strong>Model</strong><small>Leave empty for the app's default.</small></span>
          <input autocomplete="off" bind:value={value.local.model} name="ai-app-model" placeholder="App default" spellcheck="false" type="text" />
        </label>
      {:else}
        <label class="select-field-row">
          <span><strong>Provider</strong><small>{keyHint ? `Key saved: ${keyHint}` : "No key saved"}</small></span>
          <select value={value.api.provider} onchange={(event) => { const provider = event.currentTarget.value as AiProviderId; value.api = { provider, model: AI_PROVIDERS[provider].model }; key = ""; report("", false); }}>
            {#each providerIds as id}<option value={id}>{AI_PROVIDERS[id].name}</option>{/each}
          </select>
        </label>
        <label class="text-field-row">
          <span><strong>API key</strong><small>Encrypted by your system. It cannot be shown again.</small></span>
          <input autocomplete="off" bind:value={key} name="ai-api-key" placeholder={keyHint ? "Paste a new key to replace it" : "Paste your API key…"} spellcheck="false" type="password" />
        </label>
        <div class="settings-inline-buttons">
          <button class="ghost-button" disabled={!!busy || !key.trim()} onclick={() => saveKey(key.trim())} type="button">{busy === "saving" ? "Saving…" : "Save key"}</button>
          {#if keyHint}<button class="ghost-button" disabled={!!busy} onclick={() => saveKey("")} type="button">Remove key</button>{/if}
        </div>
        <label class="text-field-row">
          <span><strong>Model</strong><small>Any text model your key can use.</small></span>
          <input autocomplete="off" bind:value={value.api.model} name="ai-api-model" placeholder={AI_PROVIDERS[value.api.provider].model} spellcheck="false" type="text" />
        </label>
      {/if}
      <label class="switch-row">
        <span><strong>Hide layer and clip names</strong><small>Send “Layer 3” instead of the real name.</small></span>
        <input bind:checked={value.redactLayerNames} type="checkbox" />
        <i class="switch"><b></b></i>
      </label>
      <div class="settings-inline-action">
        <p>Sent with each plan: your brief, moment times and types, layer or clip names, and the names, tags and listening scores of matching sounds. Never audio, file paths or your project file.</p>
        <button class="ghost-button" disabled={!!busy || (value.mode === "api" && !keyHint)} onclick={test} type="button">{busy === "testing" ? "Testing…" : "Test connection"}</button>
      </div>
    </div>
  {/if}
  <div class="settings-dependent-fields">
    <label class="switch-row">
      <span><strong>Listen to sounds</strong><small>Uses earshot, a separate free app that SoundDesigner Setup can add for you. It judges how your sounds really sound, on this computer. It needs over 2 GB of memory while in use.</small></span>
      <input bind:checked={value.ears.on} onchange={checkEars} name="ears-on" type="checkbox" />
      <i class="switch"><b></b></i>
    </label>
    {#if value.ears.on}
      <label class="text-field-row">
        <span><strong>earshot location</strong><small>{value.ears.path ? "Entered by you." : ears ? "Found automatically. You can edit it." : "Filled in when found, or type it here."}</small></span>
        <input autocomplete="off" value={value.ears.path || ears?.path || ""} name="ears-path" onchange={(event) => { editPath(event.currentTarget, value.ears, ears?.path); void checkEars(); }} placeholder="Full path of earshot" spellcheck="false" type="text" />
      </label>
      <div class="settings-inline-action">
        <p role="status">{earsNote}</p>
        <button class="ghost-button" onclick={() => { value.ears.path = ""; void checkEars(); }} title="Search this computer again and use what is found" type="button">Scan for earshot</button>
        <button class="ghost-button" onclick={() => void platform().runtime.openExternal("https://github.com/Leonxlnx/earshot")} type="button">Get earshot</button>
      </div>
    {/if}
  </div>
  {#if note}<p class:settings-notice={failed} role={failed ? "alert" : "status"}>{note}</p>{/if}
</div>
