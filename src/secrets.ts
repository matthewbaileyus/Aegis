import { invoke } from "@tauri-apps/api/core";

const cache = new Map<string, string>();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;

const KEY_NAMES = ["key_gemini", "key_claude", "key_chatgpt"] as const;

export function getCachedSecret(name: string): string {
  const mem = cache.get(name);
  if (mem !== undefined) return mem;
  return (localStorage.getItem(name) || "").trim();
}

export function setCachedSecret(name: string, value: string): void {
  cache.set(name, value.trim());
}

export async function loadSecret(name: string): Promise<string> {
  try {
    const stored = (await invoke<string>("secret_get", { name })).trim();
    if (stored) {
      cache.set(name, stored);
      // Clean up any legacy plaintext copy in localStorage once confirmed in Windows Credential Manager
      if (localStorage.getItem(name)) localStorage.removeItem(name);
      return stored;
    }
    const legacy = (localStorage.getItem(name) || "").trim();
    if (legacy) {
      cache.set(name, legacy);
      await invoke("secret_set", { name, value: legacy }).catch(() => {});
      localStorage.removeItem(name);
      return legacy;
    }
    cache.set(name, "");
    return "";
  } catch {
    const fallback = (localStorage.getItem(name) || "").trim();
    cache.set(name, fallback);
    return fallback;
  }
}

export async function saveSecret(name: string, value: string): Promise<void> {
  const clean = value.trim();
  cache.set(name, clean);
  try {
    await invoke("secret_set", { name, value: clean });
    localStorage.removeItem(name);
  } catch {
    // Fallback if keyring is unavailable
    if (clean) localStorage.setItem(name, clean);
    else localStorage.removeItem(name);
  }
}

export async function hydrateSecrets(): Promise<void> {
  if (hydrated) return;
  if (!hydratePromise) {
    hydratePromise = Promise.all(KEY_NAMES.map((k) => loadSecret(k)))
      .then(() => {
        hydrated = true;
      })
      .catch(() => {
        hydrated = true;
      });
  }
  await hydratePromise;
}
