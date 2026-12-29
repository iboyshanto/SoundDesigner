import path from "node:path";
import { createReadStream } from "node:fs";
import { AUDIO_INPUT_EXTENSIONS } from "../shared/audioFormats";

const SCHEME = "sounddesigner:";
const OPTIONAL_HOST_PREFIX = "app/";

const UI_PAGE = "sounddesigner://app/index.html";

export const isTrustedUiSender = (event: { sender?: { mainFrame?: unknown; getURL?(): string }; senderFrame?: { url?: string } | null }): boolean => {
  // Electron 8/9 has no frame objects; there the preload, and so IPC, exists only in the main frame.
  if (event.sender && !("mainFrame" in event.sender) && !("senderFrame" in event)) return event.sender.getURL?.() === UI_PAGE;
  return Boolean(event.senderFrame && event.senderFrame === event.sender?.mainFrame && event.senderFrame.url === UI_PAGE);
};

export const isSupportedMediaPath = (filePath: string): boolean =>
  path.isAbsolute(filePath) && AUDIO_INPUT_EXTENSIONS.has(path.extname(filePath).slice(1).toLocaleLowerCase("en-US"));

export const resolveUiAssetPath = (requestUrl: string, uiRoot: string): string | null => {
  let parsed: URL;
  let relativePath: string;
  try {
    parsed = new URL(requestUrl);
    relativePath = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  } catch { return null; }
  if (parsed.protocol !== SCHEME || (parsed.host && parsed.host !== "app") || parsed.username || parsed.password) return null;
  // Some embedded Electron builds expose the custom URL as an opaque path and
  // include the nominal host in pathname instead of URL.host.
  if (relativePath.startsWith(OPTIONAL_HOST_PREFIX)) {
    relativePath = relativePath.slice(OPTIONAL_HOST_PREFIX.length);
  }
  if (!relativePath) relativePath = "index.html";

  const absoluteRoot = path.resolve(uiRoot);
  const filePath = path.resolve(absoluteRoot, relativePath);
  const relativeToRoot = path.relative(absoluteRoot, filePath);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) return null;
  return filePath;
};

export const resolveMediaRange = (header: string | null, size: number): { start: number; end: number } | null => {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0 || (!match[1] && !match[2])) return null;
  if ([match[1], match[2]].some(value => value && !Number.isSafeInteger(Number(value)))) return null;
  const requestedStart = match[1] ? Number(match[1]) : Number.NaN;
  const requestedEnd = match[2] ? Number(match[2]) : Number.NaN;
  const start = Number.isFinite(requestedStart)
    ? requestedStart
    : Number.isFinite(requestedEnd) ? Math.max(0, size - requestedEnd) : 0;
  const requestedLastByte = Number.isFinite(requestedEnd) && match[1] ? Math.min(size - 1, requestedEnd) : size - 1;
  const end = requestedLastByte;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) return null;
  return { start, end };
};

export const createMediaResponse = (request: Request, filePath: string, size: number, contentType: string): Response => {
  const rangeHeader = request.headers.get("range");
  const range = resolveMediaRange(rangeHeader, size);
  if (rangeHeader && !range) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const headers = {
    "content-type": contentType,
    "content-length": String(Math.max(0, end - start + 1)),
    "accept-ranges": "bytes",
    ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    "x-content-type-options": "nosniff",
  };
  if (!size || request.method === "HEAD") return new Response(null, { status: range ? 206 : 200, headers });
  // Limit each disk read, not the response: Chromium treats a shortened WAV response as the whole clip.
  const source = createReadStream(filePath, { start, end, highWaterMark: 64 * 1024 });
  const iterator = source[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await iterator.next();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (error) { controller.error(error); }
    },
    cancel() { source.destroy(); },
  });
  return new Response(body, { status: range ? 206 : 200, headers });
};
