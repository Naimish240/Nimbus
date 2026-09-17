// ============================================================
// API Configuration
// Edit DEFAULT_API_BASE_URL below to set default backend server.
// You can also change it live on your phone via the in-app Debug screen!
// ============================================================

export const DEFAULT_API_BASE_URL =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_URL
    ? (import.meta.env.VITE_API_URL as string).trim()
    : "") || "https://nimbus-server.wayhike.com";

export const STORAGE_KEY = "nimbus_api_base_url";

export function getApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && saved.trim()) {
        return saved.trim().replace(/\/+$/, "");
      }
    } catch {
      // ignore storage errors
    }
  }
  return DEFAULT_API_BASE_URL.replace(/\/+$/, "");
}

export function setApiBaseUrl(url: string): void {
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, url.trim().replace(/\/+$/, ""));
    } catch {
      // ignore storage errors
    }
  }
}

export function resetApiBaseUrl(): void {
  if (typeof window !== "undefined") {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }
}

// Backward-compatible constant
export const API_BASE_URL = getApiBaseUrl();
