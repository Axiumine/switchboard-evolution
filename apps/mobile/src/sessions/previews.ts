// The last message of the closed sessions on screen, as the desktop's closed
// cards show it (public/session-overview-closed.js): asked of the computer a
// batch at a time, kept until the session changes. An empty text means the
// computer has not read the session yet, so it is asked again later.

import { useEffect, useRef, useState } from 'react';

import { request, useCapability, useConnection } from '@/store/connection';
import type { Session } from './model';

export const PREVIEW_BATCH = 40;
export const EMPTY_RETRY_MS = 60_000;

export type PreviewCache = ReadonlyMap<string, { modified: string; text: string; at: number }>;
type Asked = { id: string; modified: string };

/** The sessions to ask about: none kept for how they are now, or "none yet" said long enough ago. */
export function previewsToAsk(cache: PreviewCache, sessions: readonly Session[], asking: ReadonlySet<string>, now: number): Asked[] {
  const wanted: Asked[] = [];
  for (const session of sessions) {
    const id = session.sessionId;
    const modified = session.modified || '';
    const kept = cache.get(id);
    if (asking.has(id)) continue;
    if (kept && kept.modified === modified && (kept.text || now - kept.at < EMPTY_RETRY_MS)) continue;
    wanted.push({ id, modified });
  }
  return wanted;
}

export function keepPreviews(cache: PreviewCache, asked: readonly Asked[], answer: unknown, now: number): PreviewCache {
  const texts = (answer && typeof answer === 'object' ? answer : {}) as Record<string, unknown>;
  const next = new Map(cache);
  for (const { id, modified } of asked) {
    const text = Object.hasOwn(texts, id) && typeof texts[id] === 'string' ? texts[id] : '';
    next.set(id, { modified, text, at: now });
  }
  return next;
}

export function previewText(cache: PreviewCache, session: Session): string | null {
  const kept = cache.get(session.sessionId);
  return kept && kept.modified === (session.modified || '') && kept.text ? kept.text : null;
}

/** The previews of `sessions` (the closed ones on screen), while the computer offers them. */
export function useSessionPreviews(sessions: readonly Session[]): PreviewCache {
  const online = useConnection((s) => s.status.state === 'online');
  const supported = useCapability('get-session-previews');
  const [cache, setCache] = useState<PreviewCache>(() => new Map());
  const asking = useRef(new Set<string>());

  useEffect(() => {
    if (!online || !supported) return;
    const wanted = previewsToAsk(cache, sessions, asking.current, Date.now()).slice(0, PREVIEW_BATCH);
    if (!wanted.length) return;
    const inFlight = asking.current;
    for (const { id } of wanted) inFlight.add(id);
    const keep = (answer: unknown) => {
      for (const { id } of wanted) inFlight.delete(id);
      setCache((prev) => keepPreviews(prev, wanted, answer, Date.now()));
    };
    request('get-session-previews', [wanted.map((w) => w.id)]).then(keep, () => keep(null));
  }, [online, supported, sessions, cache]);

  return cache;
}
