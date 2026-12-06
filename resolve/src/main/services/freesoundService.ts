import { ContractError } from "../../shared/contracts";
import { AUDIO_INPUT_EXTENSIONS } from "../../shared/audioFormats";

const FREESOUND_HOSTS = new Set(["freesound.org", "www.freesound.org", "cdn.freesound.org"]);
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_BYTES = 128 * 1024 * 1024;

const trustedUrl = (value: string): URL => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ContractError("INVALID_FREESOUND_URL", "The Freesound URL is invalid.");
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !FREESOUND_HOSTS.has(url.hostname)) {
    throw new ContractError("INVALID_FREESOUND_URL", "The remote audio source is not trusted.");
  }
  return url;
};

export const validateFreesoundSearchUrl = (value: string): string => {
  const url = trustedUrl(value);
  if ((url.hostname !== "freesound.org" && url.hostname !== "www.freesound.org") || url.pathname !== "/apiv2/search/") {
    throw new ContractError("INVALID_FREESOUND_URL", "Only the Freesound search API can be queried.");
  }
  url.searchParams.delete("token");
  return url.toString();
};

export const validateFreesoundAudioUrl = (value: string): string => trustedUrl(value).toString();

export const extensionFromFreesoundUrl = (value: string): string => {
  const extension = new URL(validateFreesoundAudioUrl(value)).pathname.split(".").pop()?.toLowerCase() || "mp3";
  return AUDIO_INPUT_EXTENSIONS.has(extension)
    ? extension
    : "mp3";
};

export const responseBytes = async (
  response: Response,
  limit: number,
  source = "Freesound",
  onProgress?: (receivedBytes: number, totalBytes?: number) => void,
): Promise<Uint8Array> => {
  const total = Number(response.headers.get("content-length") || 0) || undefined;
  if (total && total > limit) throw new ContractError("REMOTE_RESPONSE_TOO_LARGE", `${source} returned more data than SoundDesigner can safely process.`);
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > limit) throw new ContractError("REMOTE_RESPONSE_TOO_LARGE", `${source} returned an empty or oversized response.`);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new ContractError("REMOTE_RESPONSE_TOO_LARGE", `${source} returned an empty or oversized response.`);
    }
    chunks.push(value);
    onProgress?.(length, total);
  }
  if (!length) throw new ContractError("REMOTE_RESPONSE_EMPTY", `${source} returned an empty response.`);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  onProgress?.(length, total || length);
  return bytes;
};

const assertResponse = (response: Response, action: string): void => {
  if (response.status === 401 || response.status === 403) {
    throw new ContractError("FREESOUND_AUTH_FAILED", "The Freesound API key is invalid. Update it in Settings.");
  }
  if (response.status === 429) {
    throw new ContractError("FREESOUND_RATE_LIMITED", "Freesound request limit reached. Please try again later.");
  }
  if (!response.ok) throw new ContractError("FREESOUND_REQUEST_FAILED", `${action} failed (HTTP ${response.status}).`);
};

export const searchFreesoundApi = async (url: string, apiKey: string, signal: AbortSignal): Promise<unknown> => {
  const response = await fetch(validateFreesoundSearchUrl(url), {
    headers: { Accept: "application/json", Authorization: `Token ${apiKey}` },
    redirect: "error",
    signal,
  });
  assertResponse(response, "Freesound search");
  const bytes = await responseBytes(response, MAX_JSON_BYTES);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ContractError("FREESOUND_INVALID_RESPONSE", "Freesound returned an invalid search response.");
  }
};

export const downloadFreesoundAudio = async (
  url: string,
  signal: AbortSignal,
  onProgress: (receivedBytes: number, totalBytes?: number) => void,
  maximumBytes = MAX_AUDIO_BYTES,
): Promise<Uint8Array> => {
  let source = validateFreesoundAudioUrl(url);
  let response: Response;
  for (let redirects = 0; ; redirects++) {
    response = await fetch(source, { headers: { Accept: "audio/*" }, signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || redirects >= 4) throw new ContractError("INVALID_FREESOUND_URL", "Freesound redirected the download too many times or omitted its address.");
    source = validateFreesoundAudioUrl(new URL(location, source).toString());
  }
  assertResponse(response, "Freesound download");
  return responseBytes(response, maximumBytes, "Freesound", onProgress);
};
