// Load only used built-ins: every require runs before the CEP panel can mount.

//@ts-ignore
export const crypto = (
  typeof window.cep !== "undefined" ? require("crypto") : {}
) as typeof import("crypto");
export const fs = (
  typeof window.cep !== "undefined" ? require("fs") : {}
) as typeof import("fs");
export const https = (
  typeof window.cep !== "undefined" ? require("https") : {}
) as typeof import("https");
export const os = (
  typeof window.cep !== "undefined" ? require("os") : {}
) as typeof import("os");
export const path = (
  typeof window.cep !== "undefined" ? require("path") : {}
) as typeof import("path");
