import type { ChildProcess } from "child_process";
import { AiError, type AiNode, type AiService } from "./ai";
import type { CreatedSound, EarsStatus, FoundPart } from "./aiSettings";

const EARSHOT = { name: "earshot", command: "earshot" };
const IDLE_MS = 10 * 60_000;
/** The first question loads the listening models, which can take a minute on a busy computer. */
const CALL_MS = 180_000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_FILES = 200;
const KEEP_CREATED_MS = 3 * 24 * 60 * 60_000;

type Waiting = { resolve: (value: any) => void; reject: (error: Error) => void };
type Session = {
  child: ChildProcess;
  /** Closing its input ends earshot. */
  close: () => void;
  status: EarsStatus;
  waiting: Map<number, Waiting>;
  idle?: ReturnType<typeof setTimeout>;
};

const invalid = () => new AiError("EARS_INVALID", "The listening request is invalid.");
const failed = (detail: unknown) => new AiError("EARS_FAILED", `earshot: ${String(detail || "").replace(/\s+/g, " ").trim().slice(0, 300) || "stopped without an answer."}`);
const wordsOf = (value: unknown): string => {
  const words = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!words || words.length > 200) throw invalid();
  return words;
};

/**
 * Talks to the user's own earshot over MCP. One process stays open between questions, because loading
 * its models takes far longer than using them.
 */
export class EarsService {
  private session: Promise<Session> | null = null;
  private path = "";
  private nextId = 1;
  constructor(private readonly node: AiNode, private readonly apps: Pick<AiService, "locate" | "launch" | "killTree">) {}

  async status(path: unknown): Promise<EarsStatus> { return (await this.open(path)).status; }

  /** How strongly each file sounds like the words, in standard scores: 3 is strong, below 2 is no match. Null: silent or unreadable. */
  async rank(path: unknown, query: unknown, files: unknown): Promise<Record<string, number | null>> {
    const words = wordsOf(query);
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw invalid();
    // One missing file would fail the whole question.
    const present = files.filter(file => this.isFile(file)) as string[];
    const scores: Record<string, number | null> = Object.fromEntries(files.map(file => [String(file), null]));
    if (!present.length) return scores;
    const byPath = new Map(present.map(file => [this.node.path.normalize(file), file]));
    const answer = await this.listen(path, "rank", { paths: present, query: words, top: null });
    for (const item of Array.isArray(answer.results) ? answer.results : []) {
      const file = byPath.get(this.node.path.normalize(String(item?.path)));
      if (file && !item.near_silent && Number.isFinite(item.z)) scores[file] = item.z;
    }
    return scores;
  }

  /** The best clean moment of a long file, or null when nothing in it matches. */
  async find(path: unknown, query: unknown, file: unknown): Promise<FoundPart | null> {
    const words = wordsOf(query);
    if (!this.isFile(file)) throw invalid();
    const answer = await this.listen(path, "find", { path: file, query: words, top: 5 });
    const part = (Array.isArray(answer.segments) ? answer.segments : [])
      .find((item: any) => !item?.cut?.length && item?.z >= 2 && item.start >= 0 && item.end > item.start);
    return part ? { start: part.start, end: part.end } : null;
  }

  /** Makes a new sound from words. The file goes to the system's temporary folder; placing it copies it into the project. */
  async create(path: unknown, want: unknown): Promise<CreatedSound> {
    const words = wordsOf(want);
    const { fs, os, path: paths } = this.node;
    const session = await this.open(path);
    if (!session.status.creating) throw new AiError("EARS_TOO_OLD", `Creating sounds needs earshot 1.0.0 or newer. Installed: ${session.status.version || "an older version"}.`);
    const folder = paths.join(os.tmpdir(), "sounddesigner-created");
    fs.mkdirSync(folder, { recursive: true });
    // A placed sound was copied into its project, so old files here are leftovers.
    for (const entry of fs.readdirSync(folder)) {
      try { if (Date.now() - fs.statSync(paths.join(folder, entry)).mtimeMs > KEEP_CREATED_MS) fs.unlinkSync(paths.join(folder, entry)); } catch { /* In use. */ }
    }
    const name = words.replace(/[^\w -]/g, "").trim().slice(0, 60) || "sound";
    const out = paths.join(folder, `${name}-${Date.now()}-${this.nextId}.wav`);
    const answer = await this.call(session, "make", { want: words, out, full: true });
    const take = Array.isArray(answer.takes) ? answer.takes[0] : null;
    // Only a file in our own folder is handed on, whatever the answer says.
    const file = take && paths.dirname(paths.resolve(String(take.file))) === folder ? paths.resolve(String(take.file)) : "";
    const duration = Number(take?.dur_s);
    if (!this.isFile(file) || !(duration > 0)) throw failed(answer.summary || "no sound was written.");
    const summary = String(answer.summary || "");
    // earshot always writes a file; without one word it knows, that is a random thump.
    const unknown = new Set(Array.isArray(answer.unknown) ? answer.unknown : []);
    if (summary.includes("no job or sound word matched") || words.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).every(word => unknown.has(word))) {
      fs.unlinkSync(file);
      throw new AiError("EARS_NOT_UNDERSTOOD", `earshot does not know "${words}". Describe the sound in simple English words.`);
    }
    const { size, mtimeMs } = fs.statSync(file);
    return {
      path: file, size, modifiedAt: mtimeMs, duration,
      note: /earshot makes no .+?; \S+ is only the nearest sound it has/.exec(summary)?.[0].slice(0, 200) || "",
    };
  }

  stop(): void {
    const session = this.session;
    this.session = null;
    void session?.then(({ close, idle }) => { clearTimeout(idle); close(); }, () => undefined);
  }

  private isFile(file: unknown): file is string {
    try { return typeof file === "string" && this.node.path.isAbsolute(file) && this.node.fs.statSync(file).isFile(); }
    catch { return false; }
  }

  private async listen(path: unknown, tool: string, values: object): Promise<any> {
    const session = await this.open(path);
    if (!session.status.listening) throw new AiError("EARS_NOT_READY", session.status.problem);
    return this.call(session, tool, { ...values, full: true });
  }

  private open(value: unknown): Promise<Session> {
    const path = typeof value === "string" ? value.trim() : "";
    if (this.session && this.path === path) return this.session;
    this.stop();
    this.path = path;
    const session = this.start(path);
    this.session = session;
    session.catch(() => { if (this.session === session) this.session = null; });
    return session;
  }

  private async start(customPath: string): Promise<Session> {
    const { childProcess, os, path, process } = this.node;
    const location = await this.apps.locate(EARSHOT, customPath);
    const { file, args } = this.apps.launch(location);
    const windows = process.platform === "win32";
    const child = childProcess.spawn(file, [...args, "mcp"], {
      cwd: os.tmpdir(), windowsHide: true, detached: !windows, stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        // Without this, a first question would silently download over 1 GB of models.
        EARSHOT_OFFLINE: "1",
        // Apps started from the Dock do not get the PATH where ffmpeg usually is.
        ...(windows ? {} : { PATH: [path.dirname(file), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH || "/usr/bin:/bin"].join(":") }),
      },
    });
    const session: Session = { child, close: () => { forget(); child.stdin!.end(); }, waiting: new Map(), status: { path: location, version: "", listening: false, creating: false, problem: "" } };
    let stderr = "";
    let buffer = "";
    const forget = () => void this.session?.then(current => { if (current === session) this.session = null; }, () => undefined);
    const end = (error: Error) => {
      session.waiting.forEach(({ reject }) => reject(error));
      session.waiting.clear();
      clearTimeout(session.idle);
      forget();
    };
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_OUTPUT) { this.apps.killTree(child); return; }
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        let message: any;
        try { message = JSON.parse(line); } catch { continue; }
        const waiting = session.waiting.get(message?.id);
        if (!waiting) continue;
        session.waiting.delete(message.id);
        if (message.error) waiting.reject(failed(message.error.message));
        else waiting.resolve(message.result);
      }
    });
    child.stdin!.on("error", () => undefined);
    child.once("error", () => end(new AiError("EARS_FAILED", "earshot could not be started.")));
    // The real error is on the last line; notices come before it.
    child.once("close", () => end(failed(stderr.trim().split(/\r?\n/).pop())));
    try {
      const info = await this.request(session, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "SoundDesigner", version: "1" } }, 60_000);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const tools = (await this.request(session, "tools/list", {}, 30_000))?.tools;
      const names = new Set((Array.isArray(tools) ? tools : []).map((tool: any) => tool?.name));
      const report = await this.call(session, "doctor", { full: true });
      const models = Object.values(report.models_cached || {});
      const listening = names.has("rank") && names.has("find") && report.extras?.listen !== false && models.length > 0 && models.every(Boolean);
      session.status = {
        ...session.status, listening, creating: names.has("make"),
        version: String(report.earshot || info?.serverInfo?.version || "").slice(0, 40),
        problem: listening ? "" : report.extras?.listen === false
          ? "earshot was installed without its listening part."
          : "earshot's listening models are not downloaded yet. Open a terminal and run: earshot doctor --fetch",
      };
      return session;
    } catch (error) {
      this.apps.killTree(child);
      throw error;
    }
  }

  private async call(session: Session, name: string, values: object): Promise<any> {
    const result = await this.request(session, "tools/call", { name, arguments: values }, CALL_MS);
    const text = String(result?.content?.find((item: any) => item?.type === "text")?.text || "");
    if (result?.isError) throw failed(text);
    // The answer is a plain summary, then one line of JSON.
    const start = text.lastIndexOf("\n\nJSON");
    try { return JSON.parse(text.slice(text.indexOf("{", Math.max(0, start)))); }
    catch { throw failed("the answer could not be read."); }
  }

  private request(session: Session, method: string, params: object, timeout: number): Promise<any> {
    const { child, waiting } = session;
    if (child.exitCode !== null || child.killed) return Promise.reject(failed(""));
    clearTimeout(session.idle);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new AiError("EARS_TIMEOUT", "earshot did not answer in time."));
        // It works on one question at a time, so later ones would wait behind this one.
        this.apps.killTree(child);
      }, timeout);
      const settle = <T>(action: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        // The loaded models hold over 2 GB of memory.
        if (!waiting.size) session.idle = setTimeout(session.close, IDLE_MS);
        action(value);
      };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
}
