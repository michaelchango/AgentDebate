import { getStoredLocale, LOCALE_HEADER } from './i18n';

const TOKEN_STORAGE_KEY = 'agent-debate-access-token';

/**
 * Browser-side helpers for talking to the local API. Keeps the access token
 * in one place so every request carries it, and lets the UI prompt for it
 * when AGENT_DEBATE_ACCESS_TOKEN is enabled.
 */

export function getStoredToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const value = token.trim();
    if (value) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable in private mode; the token stays in memory only.
  }
}

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getStoredToken();
  if (token) {
    headers.set('x-agent-debate-token', token);
  }
  // 服务端据此生成对应语言的提示与错误信息。
  headers.set(LOCALE_HEADER, getStoredLocale());
  return fetch(input, {
    ...init,
    headers,
    cache: init.cache ?? 'no-store',
  });
}

/**
 * Returns the URL only when it is safe to put in an href. Model output and
 * search results are untrusted, so `javascript:` and other schemes are dropped.
 */
export function toSafeExternalUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}
