declare const __APP_VERSION__: string | undefined;
declare const __APP_BUILD_ID__: string | undefined;
declare const __APP_BUILT_AT__: string | undefined;

export interface AppVersionInfo {
  version: string;
  buildId: string;
  builtAt: string;
}

export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '1.2.0';

export const APP_BUILD_ID =
  typeof __APP_BUILD_ID__ !== 'undefined' && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : APP_VERSION;

export const APP_BUILT_AT =
  typeof __APP_BUILT_AT__ !== 'undefined' && __APP_BUILT_AT__ ? __APP_BUILT_AT__ : '';

export function formatShortBuildTag(buildId: string): string {
  const plusIdx = buildId.indexOf('+');
  if (plusIdx === -1) return buildId;
  const suffix = buildId.slice(plusIdx + 1);
  // Show compact date-time build code (e.g. 20261209-1418)
  return suffix.slice(0, 13);
}

export const APP_DISPLAY_VERSION = `v${APP_VERSION} (${formatShortBuildTag(APP_BUILD_ID)})`;

export async function fetchLatestAppVersion(): Promise<AppVersionInfo | null> {
  if (typeof window === 'undefined') return null;

  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const candidates = Array.from(
    new Set([`${normalizedBase}version.json`, '/version.json'])
  );

  for (const baseUrl of candidates) {
    try {
      const res = await fetch(`${baseUrl}?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
        },
      });
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json') && !contentType.includes('text/plain')) {
        continue;
      }
      const data = (await res.json()) as Partial<AppVersionInfo>;
      if (data && typeof data.buildId === 'string' && data.buildId.trim()) {
        return {
          version: typeof data.version === 'string' && data.version ? data.version : APP_VERSION,
          buildId: data.buildId.trim(),
          builtAt: typeof data.builtAt === 'string' ? data.builtAt : '',
        };
      }
    } catch {
      // Ignore network/offline errors silently
    }
  }
  return null;
}

export async function reloadToLatestAppVersion(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map(async (reg) => {
          try {
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
            await reg.update();
            await reg.unregister();
          } catch {
            // Ignore SW cleanup failure
          }
        })
      );
    }
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch {
    // Proceed to reload even if cache cleanup fails
  }
  window.location.reload();
}
