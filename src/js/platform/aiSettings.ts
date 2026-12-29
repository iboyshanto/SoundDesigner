export const AI_APPS = {
  claude: { name: "Claude Code", command: "claude" },
  codex: { name: "Codex", command: "codex" },
  gemini: { name: "Gemini CLI", command: "gemini" },
} as const;
export const AI_PROVIDERS = {
  anthropic: { name: "Anthropic", model: "claude-sonnet-5-6" },
  openai: { name: "OpenAI", model: "gpt-6.2-sol" },
  google: { name: "Google", model: "gemini-3.8-flash" },
} as const;

export type AiAppId = keyof typeof AI_APPS;
export type AiProviderId = keyof typeof AI_PROVIDERS;
export type AiSettings = {
  mode: "off" | "local" | "api";
  /** Empty path: find the app. Empty model: the app's own default. */
  local: { app: AiAppId; path: string; model: string };
  api: { provider: AiProviderId; model: string };
  redactLayerNames: boolean;
  /** The optional listening add-on: the user's own earshot. Works with AI off. Empty path: find it. */
  ears: { on: boolean; path: string };
};
export type AiStatus = {
  apps: { id: AiAppId; path: string; version: string }[];
  /** Last characters of each saved key; the key itself never reaches the panel UI. */
  keys: Partial<Record<AiProviderId, string>>;
};
/** `chat` asks for a reply with edits instead of a whole plan. */
export type AiPlanRequest = { operationId: string; settings: AiSettings; prompt: string; chat?: boolean };

export type EarsStatus = {
  path: string;
  version: string;
  /** Can judge sounds now; otherwise `problem` says what is missing. */
  listening: boolean;
  /** Can make new sounds, which needs earshot 1.0.0. */
  creating: boolean;
  problem: string;
};
/** Seconds into the file. */
export type FoundPart = { start: number; end: number };
export type CreatedSound = { path: string; size: number; modifiedAt: number; duration: number; note: string };

export const isAiApp = (value: unknown): value is AiAppId => typeof value === "string" && Object.prototype.hasOwnProperty.call(AI_APPS, value);
export const isAiProvider = (value: unknown): value is AiProviderId => typeof value === "string" && Object.prototype.hasOwnProperty.call(AI_PROVIDERS, value);

// A model name becomes a command-line value, so it may not look like an option.
const modelName = (value: unknown): string =>
  typeof value === "string" && /^\w[\w.:/@[\]-]{0,99}$/.test(value.trim()) ? value.trim() : "";

const filePath = (value: unknown): string =>
  typeof value === "string" && value.length <= 1024 && !/[\x00-\x1f]/.test(value) ? value.trim() : "";

/** Anything unknown or damaged turns AI off or falls back to a default. */
export const normalizeAiSettings = (value: unknown): AiSettings => {
  const stored = (value && typeof value === "object" ? value : {}) as Partial<AiSettings>;
  const local = (stored.local || {}) as Partial<AiSettings["local"]>;
  const api = (stored.api || {}) as Partial<AiSettings["api"]>;
  const ears = (stored.ears || {}) as Partial<AiSettings["ears"]>;
  const provider = isAiProvider(api.provider) ? api.provider : "anthropic";
  return {
    mode: stored.mode === "local" || stored.mode === "api" ? stored.mode : "off",
    local: {
      app: isAiApp(local.app) ? local.app : "claude",
      path: filePath(local.path),
      model: modelName(local.model),
    },
    api: { provider, model: modelName(api.model) || AI_PROVIDERS[provider].model },
    redactLayerNames: stored.redactLayerNames === true,
    ears: { on: ears.on === true, path: filePath(ears.path) },
  };
};
