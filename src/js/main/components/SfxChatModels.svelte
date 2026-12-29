<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import { platform } from "../../platform/client";
  import { AI_APPS, AI_PROVIDERS, normalizeAiSettings, type AiAppId, type AiProviderId, type AiSettings, type AiStatus } from "../../platform/aiSettings";

  let { ai, onAi, onConnect }: { ai: AiSettings; onAi: (value: AiSettings) => void; onConnect: () => void } = $props();
  let status = $state<AiStatus | null>(null);
  const appIds = Object.keys(AI_APPS) as AiAppId[];
  const providerIds = Object.keys(AI_PROVIDERS) as AiProviderId[];
  let active = $derived(ai.mode === "local" ? ai.local.app : ai.api.provider);
  let model = $derived(ai.mode === "local" ? ai.local.model : ai.api.model);

  onMount(() => {
    void platform().ai.status(ai.local.path ? { [ai.local.app]: ai.local.path } : {}).then(result => { if (result.ok) status = result.data; }, () => undefined);
  });

  // What is not set up yet leads to the settings, where it can be.
  const useApp = (app: AiAppId) => {
    if (!status?.apps.some(item => item.id === app)) onConnect();
    else if (ai.mode !== "local" || ai.local.app !== app) onAi({ ...ai, mode: "local", local: ai.local.app === app ? ai.local : { app, path: "", model: "" } });
  };
  const useProvider = (provider: AiProviderId) => {
    if (!status?.keys[provider]) onConnect();
    else if (ai.mode !== "api" || ai.api.provider !== provider) onAi({ ...ai, mode: "api", api: ai.api.provider === provider ? ai.api : { provider, model: AI_PROVIDERS[provider].model } });
  };
  const useModel = (name: string) => onAi(normalizeAiSettings(ai.mode === "local" ? { ...ai, local: { ...ai.local, model: name } } : { ...ai, api: { ...ai.api, model: name } }));
</script>

{#snippet choice(id: string, name: string, ready: boolean, missing: string, use: () => void)}
  <button type="button" aria-pressed={active === id} disabled={!status} onclick={use}><span>{name}</span>{#if active === id}<Icon name="check" size={13} />{:else if status && !ready}<small>{missing}</small>{/if}</button>
{/snippet}

<div class="ai-chat-menu">
  <span class="section-label">ON THIS COMPUTER</span>
  {#each appIds as id}{@render choice(id, AI_APPS[id].name, !!status?.apps.some(app => app.id === id), "Set up", () => useApp(id))}{/each}
  <span class="section-label">WITH YOUR API KEY</span>
  {#each providerIds as id}{@render choice(id, AI_PROVIDERS[id].name, !!status?.keys[id], "Add key", () => useProvider(id))}{/each}
  <label class="ai-chat-field"><span>Model</span><input type="text" value={model} maxlength="100" spellcheck="false" placeholder="The app's default" onchange={(event) => { useModel(event.currentTarget.value); event.currentTarget.value = model; }} /></label>
  <button type="button" onclick={onConnect}><span>All AI settings</span><Icon name="settings" size={13} /></button>
</div>
