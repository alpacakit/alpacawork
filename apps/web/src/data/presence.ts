import { trackedFetch } from './request-activity';
import { problemSchema } from '@alpacawork/contract/problem';
import { apiError, mutationHeaders, requireWriteAccess } from './client';
import { recordFailure } from '@/lib/notify';
import { desktopShell } from '@/lib/desktop-shell';
import { isAgentView } from '@/lib/agent-view';
import { canSendWrites, useConnection, workspaceWriteBasis } from './connection';
import { useEffect, useState } from 'react';
import type { PresenceReport } from '@alpacawork/contract/inputs';

/**
 * Activity and durable pause/resume share the JSON API's send boundary; no offline intent is queued. A `?agent=1` page
 * is an agent checking the screen, not the person: its activity would hold back the person's notifications and count
 * as a day of use, so it is not sent.
 */
export async function postPresence(path: string, body?: object, acceptUnconfirmed = false, keepalive = false) {
  if (path === '' && isAgentView()) return;
  // A refused send never reached serve and must not be reported as an uncertain committed operation.
  requireWriteAccess();
  const headers=mutationHeaders(undefined,undefined,body?{'Content-Type':'application/json'}:{});
  let response: Response;
  try {
    response = await trackedFetch(`/api/presence${path}`, { method: 'POST', headers, keepalive,
      ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch (error) {
    if (acceptUnconfirmed) { recordFailure(error, `presence ${path}`); return; }
    throw error;
  }
  if (!response.ok) {
    const problem = problemSchema.safeParse(await response.json().catch(() => null));
    throw problem.success ? apiError(problem.data.error) : new Error(`Presence request failed: HTTP ${response.status}`);
  }
}

const REPORT_INTERVAL = 15_000;
/** What counts as the person touching the page. */
export const INPUT_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/**
 * One page owns its event times and reports its current state. A report that could not be sent is not queued: the next
 * report, or the one sent when write access recovers, carries the state as it is then.
 */
class ScreenPresence {
  private readonly screen = crypto.randomUUID();
  private seq = 0;
  private touchSeq = 0;
  private revision = 0;
  private confirmed = 0;
  private sentGeneration: string | undefined;
  private touchedAt: number | null = null;
  private readonly desktop = !!desktopShell();
  private hidden = () => document.visibilityState === 'hidden' || (this.desktop && !document.hasFocus());
  private hiddenAt: number | null = this.hidden() ? performance.now() : null;
  private lastSent = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private send = (keepalive = false): Promise<void> => {
    clearTimeout(this.timer); this.timer = undefined;
    const now = performance.now();
    this.lastSent = now;
    const { generation } = workspaceWriteBasis();
    if (this.sentGeneration !== generation) this.confirmed = -1;
    this.sentGeneration = generation;
    const report: PresenceReport = { screen: this.screen, seq: ++this.seq, touchSeq: this.touchSeq,
      touchedAgo: this.touchedAt === null ? null : now - this.touchedAt,
      hiddenAgo: this.hiddenAt === null ? null : now - this.hiddenAt };
    const revision = this.revision;
    return postPresence('', report, false, keepalive).then(() => {
      // A delayed answer confirms only the state it sent, never a newer touch or leave.
      if (this.sentGeneration === generation) this.confirmed = Math.max(this.confirmed, revision);
    });
  };
  /** Sends the current state when writes are allowed; otherwise it stays unconfirmed until they are. */
  private report = (keepalive = false) => {
    if (canSendWrites()) void this.send(keepalive).catch((error: unknown) => recordFailure(error, 'presence activity'));
  };
  private touched = () => {
    this.touchedAt = performance.now();
    this.touchSeq++;
    this.hiddenAt = null;
    this.revision++;
  };
  /** The first touch is reported at once; later ones within the interval share one trailing report. */
  private input = () => {
    if (this.hidden()) return;
    this.touched();
    const remaining = REPORT_INTERVAL - (performance.now() - this.lastSent);
    if (remaining <= 0) this.report();
    else this.timer ??= setTimeout(() => { this.timer = undefined; this.report(); }, remaining);
  };
  private hide = () => {
    this.hiddenAt ??= performance.now();
    this.revision++;
    this.report(true);
  };
  /** Bringing the page back to the front is a touch; loading it is not. */
  private show = () => {
    if (this.hiddenAt === null || this.hidden()) return;
    this.touched();
    this.report();
  };
  private visibility = () => { if (this.hidden()) this.hide(); else this.show(); };
  /** The person says they are here: a touch whose refusal they must see. */
  present = (): Promise<void> => {
    this.touched();
    return this.send();
  };
  start = () => {
    let writable = canSendWrites();
    if (writable) this.sentGeneration ??= workspaceWriteBasis().generation;
    const stopConnection = useConnection.subscribe(() => {
      const next = canSendWrites(), recovered = next && !writable;
      writable = next;
      const generationChanged = next && this.sentGeneration !== undefined && workspaceWriteBasis().generation !== this.sentGeneration;
      if (generationChanged || recovered && this.revision > this.confirmed) this.report(this.hiddenAt !== null);
      else if (next) this.sentGeneration ??= workspaceWriteBasis().generation;
    });
    for (const event of INPUT_EVENTS) document.addEventListener(event, this.input, { passive: true });
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.hide);
    window.addEventListener('pageshow', this.show);
    if (this.desktop) {
      window.addEventListener('focus', this.visibility);
      window.addEventListener('blur', this.visibility);
    }
    return () => {
      clearTimeout(this.timer); this.timer = undefined;
      stopConnection();
      for (const event of INPUT_EVENTS) document.removeEventListener(event, this.input);
      document.removeEventListener('visibilitychange', this.visibility);
      window.removeEventListener('pagehide', this.hide);
      window.removeEventListener('pageshow', this.show);
      if (this.desktop) {
        window.removeEventListener('focus', this.visibility);
        window.removeEventListener('blur', this.visibility);
      }
    };
  };
}

/** Reports this page's presence while mounted; returns the menu's "Present" action. */
export function usePresenceActivity() {
  const [screen] = useState(() => new ScreenPresence());
  useEffect(screen.start, [screen]);
  return screen.present;
}
