// Tiny data layer: fetch JSON from the API, cache per path, refetch after mutations and on a slow poll.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public data?: unknown) { super(message); }
}

const devUser = () => localStorage.getItem('noor-dev-user') || '';

export async function postMedia(path: string, body: unknown, signal: AbortSignal): Promise<Blob> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (devUser()) headers['x-noor-user'] = devUser();
  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error ?? 'The preview could not be created.');
  }
  return res.blob();
}

export async function request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (devUser()) headers['x-noor-user'] = devUser();
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  const res = await fetch(path, { method, headers, body: payload });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new ApiError(res.status, (data && (data.error || data.message)) || res.statusText, data?.code, data);
  return data as T;
}

export const get = <T = any>(p: string) => request<T>('GET', p);
export const post = <T = any>(p: string, b?: unknown) => request<T>('POST', p, b ?? {});
export const patch = <T = any>(p: string, b: unknown) => request<T>('PATCH', p, b);
export const put = <T = any>(p: string, b: unknown) => request<T>('PUT', p, b);
export const del = <T = any>(p: string) => request<T>('DELETE', p);

// ---- cache + revalidation

let version = 0;
const listeners = new Set<() => void>();
const cache = new Map<string, unknown>();
export function invalidate() { version++; listeners.forEach(l => l()); }
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
const getVersion = () => version;

setInterval(() => { if (document.visibilityState === 'visible') invalidate(); }, 8000);

export function useApi<T = any>(path: string | null): { data: T | undefined; error: ApiError | null; loading: boolean } {
  const v = useSyncExternalStore(subscribe, getVersion);
  const [state, setState] = useState<{ data: T | undefined; error: ApiError | null; path: string | null }>(
    () => ({ data: path ? (cache.get(path) as T | undefined) : undefined, error: null, path }));
  useEffect(() => {
    if (!path) return;
    let live = true;
    get<T>(path).then(
      d => { cache.set(path, d); if (live) setState({ data: d, error: null, path }); },
      e => { if (live) setState(s => ({ data: s.path === path ? s.data : undefined, error: e as ApiError, path })); });
    return () => { live = false; };
  }, [path, v]);
  const data = state.path === path ? state.data : (path ? (cache.get(path) as T | undefined) : undefined);
  return { data, error: state.path === path ? state.error : null, loading: !!path && data === undefined && !state.error };
}

/**
 * A value the person edits in place: a change shows at once and is sent to the server, one after another, and the
 * server's copy takes over again when it arrives. A change the server refuses is undone.
 */
export function useSaved<T>(server: T, send: (v: T) => Promise<unknown>, failed: (e: ApiError) => void): [T, (v: T) => void] {
  const [local, setLocal] = useState<{ value: T } | null>(null);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { if (!pending.current) setLocal(null); }, [server]);
  const set = (value: T) => {
    setLocal({ value });
    pending.current++;
    queue.current = queue.current.then(() => send(value))
      .catch(e => { failed(e as ApiError); setLocal(null); })
      .finally(() => { if (!--pending.current) invalidate(); });
  };
  return [local ? local.value : server, set];
}

export const mediaUrl = (assetId: string) => `/api/assets/${assetId}/file`;
