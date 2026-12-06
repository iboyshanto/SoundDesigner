// Input is already resolved by the host. POSIX backslashes are filename characters.
export const nativePathKey = (value: string, windows: boolean): string => {
  const normalized = (value.replace(windows ? /[\\/]+$/ : /\/+$/, "") || value).normalize("NFC");
  return windows ? normalized.toLocaleLowerCase("en-US") : normalized;
};

// 53-bit hash (cyrb53): ~1e-6 collision odds at 100k sounds, where 32 bits gave ~69%.
export const pathId = (key: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};
