import type * as ChildProcess from "child_process";
import type * as FileSystem from "fs";
import type * as Https from "https";
import type * as OperatingSystem from "os";
import type * as Path from "path";
import { SFX_CHAT_SCHEMA } from "../main/sfxEdits";
import { SFX_PLAN_SCHEMA } from "../main/sfxPlanner";
import { AI_APPS, AI_PROVIDERS, isAiProvider, normalizeAiSettings, type AiAppId, type AiPlanRequest, type AiProviderId, type AiSettings, type AiStatus } from "./aiSettings";

export class AiError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Node modules of the host process: CEP's Node or Electron main. */
export type AiNode = {
  childProcess: typeof ChildProcess;
  fs: typeof FileSystem;
  https: typeof Https;
  os: typeof OperatingSystem;
  path: typeof Path;
  process: Pick<NodeJS.Process, "platform" | "env" | "kill">;
};

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_PROMPT = 1024 * 1024;
const KEYCHAIN_SERVICE = "SoundDesigner AI";

type Operation = { cancelled: boolean; stop?: () => void };
type ProcessResult = { code: number | null; stdout: string; stderr: string };

const cancelled = () => new AiError("AI_CANCELLED", "The AI request was cancelled.");
const timedOut = () => new AiError("AI_TIMEOUT", "The AI did not answer in time.");
const badAnswer = () => new AiError("AI_BAD_ANSWER", "The AI answer could not be read.");
const short = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim().slice(0, 300);

const parseObject = (value: string): any => {
  // Some apps wrap the JSON in a code fence or print notices around it.
  try { return JSON.parse(value.slice(value.indexOf("{"), value.lastIndexOf("}") + 1)); }
  catch { throw badAnswer(); }
};
const jsonLines = (value: string): any[] => value.split(/\r?\n/).flatMap(line => {
  if (!line.startsWith("{")) return [];
  try { return [JSON.parse(line)]; } catch { return []; }
});

/** Reads the plan out of an app's output, or throws the app's own error. Exported for the recorded-output tests. */
export const readAiAppOutput = (app: AiAppId, { code, stdout, stderr }: ProcessResult): unknown => {
  const fail = (detail: unknown): never => {
    const message = short(detail);
    const { name, command } = AI_APPS[app];
    if (/not logged in|\/login|login required|auth method|not authenticated/i.test(message)) {
      throw new AiError("AI_SIGNED_OUT", `${name} is not signed in. Open a terminal, run ${command} once and sign in.`);
    }
    throw new AiError("AI_APP_FAILED", message ? `${name}: ${message}` : `${name} stopped without an answer.`);
  };
  // The real error is on the last lines; warnings come before it.
  const lastError = () => stderr.trim().split(/\r?\n/).slice(-3).join(" ");
  if (app === "claude") {
    const result = jsonLines(stdout).find(item => item.type === "result");
    if (!result || result.is_error || code) return fail(result?.result || lastError());
    return result.structured_output || parseObject(String(result.result || ""));
  }
  if (app === "codex") {
    const events = jsonLines(stdout);
    const failure = events.find(item => item.type === "turn.failed");
    if (failure || code) return fail(failure?.error?.message || events.find(item => item.type === "error")?.message || lastError());
    const messages = events.filter(item => item.type === "item.completed" && item.item?.type === "agent_message");
    if (!messages.length) return fail("");
    return parseObject(String(messages[messages.length - 1].item.text));
  }
  const output = stdout.includes("{") ? parseObject(stdout) : null;
  if (!output || output.error || code) return fail(output?.error?.message || lastError());
  if (!output.response) return fail("");
  return parseObject(String(output.response));
};

/** Every tool, extension and saved project setting is off: the apps only turn the prompt into JSON. */
export const aiAppArguments = (app: AiAppId, model: string, schema: object, schemaFile: string, policyFile: string): string[] => {
  if (app === "claude") return [
    "-p", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--tools", "", "--strict-mcp-config", "--safe-mode", "--no-session-persistence",
    ...(model ? ["--model", model] : []),
  ];
  if (app === "codex") return [
    "exec", "-", "--json", "--output-schema", schemaFile, "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--web-search", "disabled", "--no-subagents",
    ...["shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use", "image_generation"].flatMap(feature => ["--disable", feature]),
    ...(model ? ["-m", model] : []),
  ];
  return ["-p", "", "-o", "json", "--approval-mode", "plan", "--skip-trust", "-e", "none", "--policy", policyFile, ...(model ? ["-m", model] : [])];
};

export const aiApiRequest = (provider: AiProviderId, model: string, key: string, prompt: string, schema: object) => {
  if (provider === "anthropic") return {
    hostname: "api.anthropic.com", path: "/v1/messages",
    headers: { "x-api-key": key, "anthropic-version": "2026-10-21" },
    body: { model, max_tokens: 16000, output_config: { format: { type: "json_schema", schema } }, messages: [{ role: "user", content: prompt }] },
  };
  if (provider === "openai") return {
    hostname: "api.openai.com", path: "/v1/responses",
    headers: { authorization: `Bearer ${key}` },
    body: { model, input: prompt, store: false, max_output_tokens: 16000, text: { format: { type: "json_schema", name: "sfx_answer", strict: true, schema } } },
  };
  return {
    hostname: "generativelanguage.googleapis.com", path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "x-goog-api-key": key },
    body: { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema } } } },
  };
};

export const readAiApiAnswer = (provider: AiProviderId, answer: any): unknown => {
  const refused = () => new AiError("AI_REFUSED", "The AI declined this request.");
  const cutOff = () => new AiError("AI_BAD_ANSWER", "The AI answer was cut off. Try a lower density or a shorter scope.");
  if (provider === "anthropic") {
    if (answer?.stop_reason === "refusal") throw refused();
    if (answer?.stop_reason === "max_tokens") throw cutOff();
    if (answer?.stop_reason !== "end_turn") throw badAnswer();
    return parseObject(String((answer.content || []).filter((block: any) => block.type === "text").pop()?.text || ""));
  }
  if (provider === "openai") {
    const content = (answer?.output || []).flatMap((item: any) => item.type === "message" ? item.content || [] : []);
    if (content.some((part: any) => part.type === "refusal")) throw refused();
    if (answer?.status === "incomplete") throw answer.incomplete_details?.reason === "content_filter" ? refused() : cutOff();
    return parseObject(content.filter((part: any) => part.type === "output_text").map((part: any) => part.text).join(""));
  }
  const candidate = answer?.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") throw cutOff();
  if (!candidate || (candidate.finishReason && candidate.finishReason !== "STOP")) throw refused();
  return parseObject((candidate.content?.parts || []).filter((part: any) => part.text && !part.thought).map((part: any) => part.text).join(""));
};

export class AiService {
  private readonly operations = new Map<string, Operation>();
  constructor(private readonly node: AiNode, private readonly directory: string) {}

  private get windows() { return this.node.process.platform === "win32"; }

  /** `customPaths` are locations the user typed in; they are checked like any other. */
  async status(customPaths: Partial<Record<AiAppId, string>> = {}): Promise<AiStatus> {
    const apps = await Promise.all((Object.keys(AI_APPS) as AiAppId[]).map(async id => {
      try {
        const path = await this.locate(AI_APPS[id], customPaths[id] || "");
        const { file, args } = this.launch(path);
        const result = await this.run(file, [...args, "--version"], "", { timeout: 15_000 });
        return result.code === 0 ? [{ id, path, version: /\d+(\.\d+)+/.exec(result.stdout)?.[0] || "" }] : [];
      } catch { return []; }
    }));
    const keys: AiStatus["keys"] = {};
    for (const [provider, entry] of Object.entries(this.readKeys())) if (isAiProvider(provider)) keys[provider] = entry.hint;
    return { apps: apps.flat(), keys };
  }

  async plan({ operationId, settings: value, prompt, chat }: AiPlanRequest): Promise<unknown> {
    const settings = normalizeAiSettings(value);
    if (settings.mode === "off") throw new AiError("AI_OFF", "AI is turned off in Settings.");
    if (typeof operationId !== "string" || !operationId || this.operations.has(operationId)) throw new AiError("AI_INVALID", "The AI request is invalid.");
    if (typeof prompt !== "string" || !prompt || prompt.length > MAX_PROMPT) throw new AiError("AI_INVALID", "The AI request is empty or too large.");
    const schema = chat === true ? SFX_CHAT_SCHEMA : SFX_PLAN_SCHEMA;
    const operation: Operation = { cancelled: false };
    this.operations.set(operationId, operation);
    try {
      return settings.mode === "local" ? await this.askApp(settings.local, prompt, schema, operation) : await this.askApi(settings.api, prompt, schema, operation);
    } finally { this.operations.delete(operationId); }
  }

  cancel(operationId: string): boolean {
    const operation = this.operations.get(operationId);
    if (!operation) return false;
    operation.cancelled = true;
    operation.stop?.();
    return true;
  }

  private async askApp({ app, path: customPath, model }: AiSettings["local"], prompt: string, schema: object, operation: Operation): Promise<unknown> {
    const { fs, os, path } = this.node;
    const { file, args } = this.launch(await this.locate(AI_APPS[app], customPath));
    // The app starts in a folder of its own, so it never sees the user's project.
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sounddesigner-ai-"));
    try {
      const schemaFile = path.join(folder, "schema.json");
      const policyFile = path.join(folder, "policy.toml");
      fs.writeFileSync(schemaFile, JSON.stringify(schema));
      fs.writeFileSync(policyFile, '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n');
      return readAiAppOutput(app, await this.run(file, [...args, ...aiAppArguments(app, model, schema, schemaFile, policyFile)], prompt, { cwd: folder, operation }));
    } finally {
      try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* The system clears its temp folder. */ }
    }
  }

  async locate({ name, command }: { name: string; command: string }, customPath: string): Promise<string> {
    const { fs, os, path, process } = this.node;
    const isFile = (file: string) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
    if (customPath) {
      // Only the chosen app may be started from a typed-in path.
      const base = path.basename(customPath).toLowerCase();
      const allowed = this.windows ? [`${command}.exe`, `${command}.cmd`] : [command];
      if (!path.isAbsolute(customPath) || !allowed.includes(base) || !isFile(customPath)) {
        throw new AiError("AI_APP_MISSING", `The ${name} location must be the full path of ${allowed.join(" or ")}.`);
      }
      return customPath;
    }
    const { env } = process;
    const home = os.homedir();
    const folders = (this.windows ? [
      path.join(home, ".local", "bin"),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"),
      env.APPDATA && path.join(env.APPDATA, "npm"),
    ] : [path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".npm-global/bin")])
      .concat((env.PATH || env.Path || "").split(path.delimiter))
      .filter((folder): folder is string => Boolean(folder) && path.isAbsolute(folder!));
    for (const folder of folders) {
      for (const extension of this.windows ? [".exe", ".cmd"] : [""]) {
        const file = path.join(folder, command + extension);
        if (isFile(file)) return file;
      }
    }
    if (!this.windows) {
      // Apps started from the Dock do not get the PATH of the user's terminal.
      const found = await this.run("/bin/zsh", ["-lc", `command -v ${command}`], "", { timeout: 10_000 }).catch(() => null);
      const file = found?.stdout.trim().split("\n").pop() || "";
      if (path.isAbsolute(file) && isFile(file)) return file;
    }
    throw new AiError("AI_APP_MISSING", `${name} was not found on this computer. Install it or enter its location in Settings.`);
  }

  /** npm's .cmd launchers need a shell, which would re-read the arguments, so their target is started directly. */
  launch(file: string): { file: string; args: string[] } {
    const { fs, path, process } = this.node;
    if (!/\.cmd$/i.test(file)) return { file, args: [] };
    const target = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(fs.readFileSync(file, "utf8"))?.[1];
    if (!target) throw new AiError("AI_APP_MISSING", `${path.basename(file)} is not a launcher SoundDesigner can start.`);
    const entry = path.join(path.dirname(file), target);
    if (/\.exe$/i.test(entry)) return { file: entry, args: [] };
    const node = [path.dirname(file), process.env.ProgramFiles && path.join(process.env.ProgramFiles, "nodejs")]
      .map(folder => folder && path.join(folder, "node.exe")).find(item => item && fs.existsSync(item));
    return { file: node || "node.exe", args: [entry] };
  }

  /** Also stops what the app started itself. Off Windows it must have been started as its own group. */
  killTree(child: ChildProcess.ChildProcess): void {
    const { childProcess, process } = this.node;
    if (!child.pid || child.exitCode !== null) return;
    if (this.windows) {
      const killer = childProcess.spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", () => child.kill());
    } else {
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }
  }

  private run(file: string, args: string[], input: string, { cwd, timeout = TIMEOUT_MS, operation }: { cwd?: string; timeout?: number; operation?: Operation } = {}): Promise<ProcessResult> {
    const { childProcess, os, path, process } = this.node;
    if (operation?.cancelled) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const env = this.windows ? process.env : {
        ...process.env,
        // Scripts installed with npm look for `node` on the PATH.
        PATH: [path.dirname(file), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH || "/usr/bin:/bin"].join(":"),
      };
      const child = childProcess.spawn(file, args, { cwd: cwd || os.tmpdir(), env, windowsHide: true, detached: !this.windows, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (operation) operation.stop = undefined;
        action();
      };
      const kill = (error: AiError) => finish(() => {
        this.killTree(child);
        // Its folder can only be removed once the app is gone.
        const fallback = setTimeout(() => reject(error), 3000);
        child.once("close", () => { clearTimeout(fallback); reject(error); });
      });
      const timer = setTimeout(() => kill(timedOut()), timeout);
      if (operation) operation.stop = () => kill(cancelled());
      const collect = (chunk: string, add: () => void) => {
        add();
        if (stdout.length + stderr.length > MAX_OUTPUT) kill(badAnswer());
      };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => collect(chunk, () => stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => collect(chunk, () => stderr += chunk));
      child.once("error", () => finish(() => reject(new AiError("AI_APP_FAILED", `${path.basename(file)} could not be started.`))));
      child.once("close", code => finish(() => resolve({ code, stdout, stderr })));
      // An app that exits early closes its input; its exit code says why.
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    });
  }

  private async askApi({ provider, model }: AiSettings["api"], prompt: string, schema: object, operation: Operation): Promise<unknown> {
    const { name } = AI_PROVIDERS[provider];
    const request = aiApiRequest(provider, model, await this.readKey(provider), prompt, schema);
    const deadline = Date.now() + TIMEOUT_MS;
    for (let attempt = 0; ; attempt += 1) {
      const { status, retryAfter, body } = await this.post(request, deadline - Date.now(), operation);
      let answer: any = null;
      try { answer = JSON.parse(body); } catch { /* Reported below. */ }
      if (status === 200) return readAiApiAnswer(provider, answer);
      const wait = Math.max(1, retryAfter || 2 ** attempt * 2) * 1000;
      if ([429, 500, 502, 503, 529].includes(status) && attempt < 2 && Date.now() + wait < deadline) {
        await this.sleep(wait, operation);
        continue;
      }
      if (status === 401 || status === 403) throw new AiError("AI_KEY_REJECTED", `${name} did not accept the API key.`);
      if (status === 429) throw new AiError("AI_RATE_LIMIT", `${name} is limiting requests on this key. Try again later or check its usage limit.`);
      throw new AiError("AI_API_FAILED", `${name}: ${short(answer?.error?.message) || `request failed (${status}).`}`);
    }
  }

  private sleep(milliseconds: number, operation: Operation): Promise<void> {
    if (operation.cancelled) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { operation.stop = undefined; resolve(); }, milliseconds);
      operation.stop = () => { clearTimeout(timer); reject(cancelled()); };
    });
  }

  private post({ hostname, path, headers, body }: ReturnType<typeof aiApiRequest>, timeout: number, operation: Operation): Promise<{ status: number; retryAfter: number; body: string }> {
    if (operation.cancelled) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const finish = (action: () => void) => { clearTimeout(timer); operation.stop = undefined; action(); };
      const request = this.node.https.request({ hostname, path, method: "POST", headers: { ...headers, "content-type": "application/json" } }, response => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > MAX_OUTPUT) stop(badAnswer());
        });
        response.once("error", () => stop(new AiError("AI_OFFLINE", "The connection to the AI service was lost.")));
        response.once("end", () => finish(() => resolve({ status: response.statusCode || 0, retryAfter: Number(response.headers["retry-after"]) || 0, body: text })));
      });
      const stop = (error: AiError) => finish(() => { request.destroy(); reject(error); });
      const timer = setTimeout(() => stop(timedOut()), timeout);
      operation.stop = () => stop(cancelled());
      request.once("error", () => finish(() => reject(new AiError("AI_OFFLINE", "The AI service could not be reached. Check the internet connection."))));
      request.end(JSON.stringify(body));
    });
  }

  /** An empty value removes the key. */
  async saveKey(provider: unknown, value: unknown): Promise<void> {
    const key = typeof value === "string" ? value.trim() : "";
    if (!isAiProvider(provider) || (key && !/^[\w.-]{8,512}$/.test(key))) throw new AiError("AI_INVALID", "The API key is invalid.");
    let secret = "";
    if (this.windows) {
      if (key) secret = await this.protect("Protect", btoa(key));
    } else if (key) {
      // Sent on stdin: arguments are visible to other processes.
      await this.run("/usr/bin/security", ["-i"], `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a ${provider} -w ${key}\n`, { timeout: 30_000 });
      if (await this.readKeychain(provider) !== key) throw new AiError("AI_KEY_STORE", "The API key could not be saved in the macOS Keychain.");
    } else {
      await this.run("/usr/bin/security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", provider], "", { timeout: 30_000 });
    }
    const { fs, path } = this.node;
    const keys = this.readKeys();
    if (key) keys[provider] = { secret, hint: `…${key.slice(-4)}` };
    else delete keys[provider];
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, "ai-keys.json");
    const temporary = `${file}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, keys }), { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }

  private readKeys(): Partial<Record<AiProviderId, { secret: string; hint: string }>> {
    try {
      const stored = JSON.parse(this.node.fs.readFileSync(this.node.path.join(this.directory, "ai-keys.json"), "utf8"));
      return stored?.version === 1 && stored.keys && typeof stored.keys === "object" ? stored.keys : {};
    } catch { return {}; }
  }

  private async readKey(provider: AiProviderId): Promise<string> {
    const entry = this.readKeys()[provider];
    if (!entry) throw new AiError("AI_KEY_MISSING", `Add your ${AI_PROVIDERS[provider].name} API key in Settings.`);
    const key = this.windows ? atob(await this.protect("Unprotect", entry.secret)) : await this.readKeychain(provider);
    if (!key) throw new AiError("AI_KEY_STORE", `The ${AI_PROVIDERS[provider].name} API key could not be read. Save it again in Settings.`);
    return key;
  }

  private async readKeychain(provider: AiProviderId): Promise<string> {
    const result = await this.run("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", provider, "-w"], "", { timeout: 60_000 });
    return result.code === 0 ? result.stdout.trim() : "";
  }

  /** Windows DPAPI: only this Windows user can decrypt the result. Base64 in, base64 out. */
  private async protect(action: "Protect" | "Unprotect", base64: string): Promise<string> {
    const { path, process } = this.node;
    // Never fall back to a relative path: whatever runs here receives the API key.
    if (!process.env.SystemRoot) throw new AiError("AI_KEY_STORE", "Windows did not report its system folder, so the API key cannot be protected.");
    const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $data=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${action}($data,$null,'CurrentUser')))`;
    const result = await this.run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], base64, { timeout: 30_000 });
    if (result.code !== 0 || !result.stdout.trim()) throw new AiError("AI_KEY_STORE", `Windows could not ${action === "Protect" ? "protect" : "read"} the API key.${action === "Unprotect" ? " Save it again in Settings." : ""}`);
    return result.stdout.trim();
  }
}
