import type { RecordsReader } from './projection-contract.js';
import { deliveryRetryDelay } from './delivery-retry.js';
/**
 * Notifications from serve: the VAPID keys, the subscribed devices, and the events
 * sent to them. serve is the only writer of
 * `<root>/.alpacawork/push.json`.
 *
 * An event is written before it is sent, and every device has its own delivery
 * record, so a restart never repeats a sent event and one failing device never
 * holds back another. Browsers use their vendors' push services. Desktop
 * apps receive notices over their current live feed without replay.
 */
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { buildPushPayload } from '@block65/webcrypto-web-push';
import { digestBytes, hasCode, platform, PROBLEM_CODE, Problem, faultReason } from '@alpacawork/core';
import { META_DIRECTORY } from '@alpacawork/raw';
import { endpointAllowed, pushPayloadSchema, notificationSubscriptionSchema, userTurn, type Ball, type NotificationSubscription, type PushDevice, type PushPayload, type PushSubscriptionInput, type SettingValues } from '@alpacawork/contract';
import { noticeStateSchema, type ScopedSettingKey } from '@alpacawork/contract';
import { isFinished } from '@alpacawork/contract/branch';
import { serverText, type ServerLocale, type ServerText } from '@alpacawork/i18n/server';
import { defaultUiLocale, uiLocaleOrDefault } from '@alpacawork/core/ui-language';
import type { PresenceStatus } from './presence.js';
import { isAutomationPushKey } from '../automations/push.js';
import type { ControlTaskDTO, ControlTreeDTO } from '@alpacawork/contract/control';

const PUSH_FILE = 'push.json';
/** Delivered events are kept this long so a restart cannot repeat them. */
const EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** After this, an undelivered event is stale: the person has moved on or read the screen. */
const DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const SEND_TIMEOUT_MS = 10_000;
export { endpointAllowed } from '@alpacawork/contract';

const deliverySchema = z.union([
  z.object({ sent_at: z.string() }).strict(),
  z.object({ closed_at: z.string() }).strict(),
  z.object({ attempts: z.number().int().nonnegative(), next_at: z.string(), error: z.string() }).strict(),
]);
const eventSchema = z.object({
  key: z.string().min(1),
  payload: pushPayloadSchema,
  urgency: z.enum(['normal', 'high']),
  created_at: z.string(),
  log_count: z.number().int().nonnegative(),
  pending: z.boolean(),
  deliveries: z.record(z.string(), deliverySchema),
}).strict();
const deviceSchema = z.object({
  id: z.string().min(1), label: z.string(), created_at: z.string(), subscription: notificationSubscriptionSchema,
}).strict();
/** push.json names each Task by its ID (`T42`). */
const PUSH_VERSION = 4;
const fileSchema = z.object({
  version: z.literal(PUSH_VERSION),
  vapid: z.object({ publicKey: z.string().min(1), privateKey: z.string().min(1) }).strict(),
  subscriptions: z.array(deviceSchema),
  events: z.array(eventSchema),
  /** Current Task transition keys and the initialization marker, persisted across restarts. */
  seen: z.array(z.string()),
}).strict();
type PushFile = z.infer<typeof fileSchema>;
type PushEvent = z.infer<typeof eventSchema>;
type Device = z.infer<typeof deviceSchema>;
type NoticeSnapshot = z.infer<typeof noticeStateSchema> | null;

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
async function generateVapid(): Promise<PushFile['vapid']> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey));
  if (!jwk.d || raw.length !== 65) throw new Error('Unexpected VAPID key shape');
  return { publicKey: base64url(raw), privateKey: jwk.d };
}
/** Opaque device IDs let a screen manage registrations without exposing desktop feed tokens. */
const browserDeviceId = (endpoint: string) => digestBytes(endpoint).slice(0, 16);
const desktopDeviceId = (token: string) => digestBytes(token);

export type DesktopPushConnection = {
  openedAt: number;
  /** False if this feed can no longer accept a notice. */
  send: (payload: PushPayload) => boolean;
};
type FindDesktopConnection = (token: string) => DesktopPushConnection | undefined;

/** How the sender reaches a push service; tests replace it. `retryAfter` is the service's Retry-After in seconds. */
export type PushSender = (device: PushSubscriptionInput, payload: PushPayload, options: { urgency: 'normal' | 'high'; ttl: number; vapid: { subject: string; publicKey: string; privateKey: string } }) => Promise<{ status: number; retryAfter?: number }>;
const defaultSender: PushSender = async (subscription, payload, options) => {
  if (!endpointAllowed(subscription.endpoint)) return { status: 0 };
  const request = await buildPushPayload(
    { data: payload, options: { ttl: options.ttl, urgency: options.urgency } },
    { endpoint: subscription.endpoint, expirationTime: subscription.expirationTime ?? null, keys: subscription.keys },
    options.vapid,
  );
  const response = await fetch(subscription.endpoint, {
    method: 'POST', headers: request.headers, body: request.body as BodyInit,
    redirect: 'error', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  await response.arrayBuffer().catch(() => undefined);
  const retryAfter = Number(response.headers.get('retry-after'));
  return { status: response.status, ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}) };
};

function pushUnavailable(cause: unknown): Problem {
  return new Problem(PROBLEM_CODE.unavailable, `Push notifications are unavailable: ${cause instanceof Error ? cause.message : String(cause)}`, undefined,
    { reason: { kind: 'push_unavailable', cause: faultReason(cause) }, cause });
}

/** A Task of the screen's tree, opened by its ID as the screen's URL names it. */
type Task = Pick<ControlTaskDTO, 'id' | 'kind' | 'parentId' | 'title' | 'state' | 'lifecycle' | 'userRequested' | 'log'>;
type Tasks = readonly Task[];
export type Derived = { key: string; payload: PushPayload; urgency: 'normal' | 'high'; occurredAt: string; logCount?: number };
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text;
const titleOf = (task: Pick<Task, 'id' | 'title'>) => clip(`${task.id} ${task.title}`, 80);
const taskUrl = (task: string) => `/?task=${encodeURIComponent(task)}`;
const INITIALIZED = 'tasks:initialized';
/** Host episode events are keyed by their start, so each episode is recorded once. */
const HOST_PUSH_PREFIX = 'host:';
export const hostPushKey = (start: number) => `${HOST_PUSH_PREFIX}${start}`;
type Balls = ControlTreeDTO['balls'];
type NoticeState = 'error' | 'review' | 'question' | 'followup' | 'done' | 'stopped';
type NoticeReason = Extract<Ball, { holder: 'user' }>['reason'] | 'done' | 'stopped';
export type HeldNotice = { task: Pick<Task, 'id' | 'title' | 'state'>; state: NoticeState; reason: NoticeReason; at: string;
  logCount: number; reportTitle?: string };
/** The one table from why the user holds the ball to the notice it is. */
const TURN_NOTICES: Record<Extract<Ball, { holder: 'user' }>['reason'], NoticeState> = {
  review: 'review', question: 'question', limit: 'followup', unconfirmed: 'followup', blocked: 'followup', failed: 'error',
};
/** The entry the Task's current state began with; repeated reports in the same state do not begin it again. */
function transition(task: Task): Task['log'][number] | null {
  let previous: string | null = null, began: Task['log'][number] | null = null;
  for (const entry of task.log) {
    if (entry.toState === null || entry.toState === previous) continue;
    began = entry;
    previous = entry.toState;
  }
  return began;
}
type PushRecords = Pick<RecordsReader, 'summary' | 'children'>;

/** A change to the parent's notice inputs can change the notices its children qualify for. */
export function pushReevaluationTasks(ids: Iterable<string>, records: PushRecords, previous?: PushRecords): Set<string> {
  const tasks = new Set<string>();
  for (const id of ids) {
    tasks.add(id);
    if (!previous) continue;
    const before = previous.summary(id), after = records.summary(id);
    if (before?.kind !== after?.kind || before?.lifecycle !== after?.lifecycle)
      for (const child of [...previous.children(id), ...records.children(id)]) tasks.add(child);
  }
  return tasks;
}

/**
 * The notices each Task holds now, by key: the user's turn, under its ball's key (a hold keeps the ball's key and time,
 * so holding and returning never notify again), and the end (done or stopped) of a Task the home list shows, under the
 * entry that ended it.
 */
export function holdingKeys(tasks: Tasks, balls: Balls, parentLookup?: (id: string) => Pick<Task, 'kind' | 'lifecycle'> | undefined): Map<string, HeldNotice> {
  const byId = parentLookup ? undefined : new Map(tasks.map(task => [task.id, task]));
  const parent = parentLookup ?? ((id: string) => byId!.get(id));
  const keys = new Map<string, HeldNotice>();
  for (const task of tasks) {
    if (task.lifecycle !== 'active' || task.kind !== 'task') continue;
    const hold = (key: string, state: NoticeState, reason: NoticeReason, at: string) =>
      keys.set(`${task.id}:${key}`, { task: { id: task.id, title: task.title, state: task.state }, state, reason, at,
        logCount: task.log.length, reportTitle: task.log.find(entry => entry.id === key)?.title ?? undefined });
    const turn = userTurn(balls[task.id] ?? null);
    if (turn) hold(turn.key, TURN_NOTICES[turn.reason], turn.reason, turn.at);
    else if (isFinished(task.state)) {
      const parentTask = task.parentId ? parent(task.parentId) : undefined;
      if (parentTask?.kind === 'task' && parentTask.lifecycle === 'active') continue;
      const ended = transition(task);
      if (ended) hold(ended.id, task.state, task.state, ended.at);
    }
  }
  return keys;
}
/** Display reasons stay distinct even when they share a delivery setting. */
const noticeWords = (t: ServerText): Record<NoticeReason, { body: string; short: string }> => ({
  review: { body: t('server:push.reason.review.body'), short: t('server:push.reason.review.short') },
  question: { body: t('server:push.reason.question.body'), short: t('server:push.reason.question.short') },
  limit: { body: t('server:push.reason.limit.body'), short: t('server:push.reason.limit.short') },
  unconfirmed: { body: t('server:push.reason.unconfirmed.body'), short: t('server:push.reason.unconfirmed.short') },
  blocked: { body: t('server:push.reason.blocked.body'), short: t('server:push.reason.blocked.short') },
  failed: { body: t('server:push.reason.failed.body'), short: t('server:push.reason.failed.short') },
  done: { body: t('server:push.reason.done.body'), short: t('server:push.reason.done.short') },
  stopped: { body: t('server:push.reason.stopped.body'), short: t('server:push.reason.stopped.short') },
});
/** The notice kinds a project can turn on or off; a failure notifies as a follow-up. */
export type PushKind = Extract<ScopedSettingKey, `push.${string}`>;
/** What decides a Task notice: the language it is written in and whether the Task's project notifies of that kind. */
export type PushSettings = { language: SettingValues['language']; notifies(task: string, kind: PushKind): boolean };
/** Only newly observed Task notices of a kind the Task's project notifies of. */
export function deriveHeldEvents(seen: ReadonlySet<string>, holding: Iterable<readonly [string, HeldNotice]>, settings: PushSettings): Derived[] {
  const events: Derived[] = [];
  const t = serverText(uiLocaleOrDefault(settings.language));
  for (const [key, { task, state, reason, at: occurredAt, reportTitle, logCount }] of holding) {
    if (seen.has(key) || !settings.notifies(task.id, state === 'error' ? 'push.followup' : `push.${state}`)) continue;
    const label = noticeWords(t)[reason].body;
    events.push({ key, urgency: state === 'done' ? 'normal' : 'high', occurredAt, logCount,
      payload: { title: titleOf(task), body: reportTitle ? t('server:push.withReport', { label, reportTitle }) : label,
        url: taskUrl(task.id), tag: key } });
  }
  return events;
}

/** Replace one complete push snapshot atomically; the store serializes calls. */
export type PushFileWriter = (file: string, contents: string) => Promise<void>;
const replacePushFile: PushFileWriter = async (file, contents) => {
  platform.files.writePrivate(file, contents);
};

export class PushStore {
  private readonly file: string;
  private data!: PushFile;
  private sending: Promise<void> | undefined;
  private holding: ReturnType<typeof holdingKeys> = new Map();
  private hostHolding: string | null = null;
  private automationHolding = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly taskKeys = new Map<string, ReadonlySet<string>>();
  private writes: Promise<void> = Promise.resolve();
  private seenVersion = 0;
  private savedSeenVersion = 0;
  private seenTimer: ReturnType<typeof setTimeout> | undefined;
  private closing = false;
  private closed: Promise<void> | undefined;
  private constructor(root: string, private readonly subject: string, private readonly sender: PushSender, private readonly desktopConnection: FindDesktopConnection, private readonly log: (line: string) => void, private readonly writer: PushFileWriter) {
    this.file = join(root, META_DIRECTORY, PUSH_FILE);
  }
  /** Reads or creates `push.json`; a file that cannot be read or parsed is a start-up failure. */
  static async open(root: string, options: { subject: string; sender?: PushSender; desktopConnection?: FindDesktopConnection; log?: (line: string) => void; writer?: PushFileWriter; readOnly?: boolean }): Promise<PushStore> {
    const store = new PushStore(root, options.subject, options.sender ?? defaultSender, options.desktopConnection ?? (() => undefined), options.log ?? (line => console.error(line)), options.writer ?? replacePushFile);
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(store.file, 'utf8')); }
    catch (error) {
      if (!hasCode(error, 'ENOENT')) throw pushUnavailable(error);
      store.data = { version: PUSH_VERSION, vapid: await generateVapid(), subscriptions: [], events: [], seen: [] };
      if (!options.readOnly) await store.persist(store.data);
      return store;
    }
    try { store.data = fileSchema.parse(raw); }
    catch (error) { throw pushUnavailable(error); }
    for (const key of store.data.seen) {
      store.seen.add(key);
      if (key === INITIALIZED) continue;
      const task = key.slice(0, key.indexOf(':'));
      const keys = new Set(store.taskKeys.get(task));
      keys.add(key); store.taskKeys.set(task, keys);
    }
    return store;
  }
  /** All durable mutations and seen snapshots share this queue, including after a failed write. */
  private enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    const result = this.writes.then(work);
    this.writes = result.then(() => undefined, () => undefined);
    return result;
  }
  private ensureOpen(): void {
    if (this.closing) throw pushUnavailable(new Error('Push store is closing'));
  }
  private stopSeenTimer(): void {
    if (this.seenTimer) clearTimeout(this.seenTimer);
    this.seenTimer = undefined;
  }
  private scheduleSeen(): void {
    if (this.closing || this.seenTimer || this.seenVersion === this.savedSeenVersion) return;
    this.seenTimer = setTimeout(() => {
      this.seenTimer = undefined;
      void this.enqueue(() => this.flushSeen()).catch(error => this.log(`Push seen save failed: ${String(error)}`));
    }, 1000);
    this.seenTimer.unref();
  }
  private async persist(next: PushFile, seen: ReadonlySet<string> = this.seen): Promise<void> {
    this.stopSeenTimer();
    const snapshot = { ...next, seen: [...seen] };
    try { await this.writer(this.file, JSON.stringify(snapshot)); }
    catch (error) { throw pushUnavailable(error); }
    this.data = snapshot;
    this.savedSeenVersion = this.seenVersion;
  }
  private async flushSeen(): Promise<void> {
    if (this.seenVersion !== this.savedSeenVersion) await this.persist(this.data);
  }
  /** Commit memory only after file replacement succeeds. Seen-only updates never clone the file. */
  private async commit<T>(change: (draft: PushFile) => T, seen: ReadonlySet<string> = this.seen): Promise<T> {
    const draft = structuredClone(this.data);
    const result = change(draft);
    await this.persist(draft, seen);
    return result;
  }
  private edit<T>(change: (draft: PushFile) => T): Promise<T> {
    return this.enqueue(() => this.commit(change));
  }
  private event(key: string, change: (event: PushEvent) => void): Promise<void> {
    return this.edit(draft => { const event = draft.events.find(event => event.key === key); if (event) change(event); });
  }
  get publicKey(): string { return this.data.vapid.publicKey; }
  devices(): PushDevice[] {
    return this.data.subscriptions.map(({ id, label, created_at, subscription }) => ({
      id, label, created_at, ...('kind' in subscription ? { kind: subscription.kind } : { endpoint: subscription.endpoint }),
    }));
  }
  registeredDesktopDeviceId(token: string | undefined): string | undefined {
    if (!token) return undefined;
    const id = desktopDeviceId(token);
    return this.data.subscriptions.find(item => item.id === id)?.id;
  }
  async subscribe(subscription: NotificationSubscription, label: string): Promise<{ id: string }> {
    this.ensureOpen();
    const id = 'kind' in subscription ? desktopDeviceId(subscription.token) : browserDeviceId(subscription.endpoint);
    const device: Device = { id, label: clip(label.trim(), 80), created_at: new Date().toISOString(), subscription };
    await this.edit(draft => {
      const existing = draft.subscriptions.findIndex(item => item.id === id);
      if (existing >= 0) draft.subscriptions[existing] = { ...device, created_at: draft.subscriptions[existing]!.created_at };
      else draft.subscriptions.push(device);
    });
    return { id };
  }
  async unsubscribe(id: string): Promise<{ removed: boolean }> {
    this.ensureOpen();
    return this.removeDevice(id);
  }
  private removeDevice(id: string): Promise<{ removed: boolean }> {
    return this.enqueue<{ removed: boolean }>(() => {
      if (!this.data.subscriptions.some(item => item.id === id)) return { removed: false };
      return this.commit(draft => {
        draft.subscriptions = draft.subscriptions.filter(item => item.id !== id);
        for (const event of draft.events) delete event.deliveries[id];
        return { removed: true };
      });
    });
  }
  private append(draft: PushFile, event: Derived, now: number): boolean {
    draft.events = draft.events.filter(event => Date.parse(event.created_at) > now - EVENT_RETENTION_MS);
    if (draft.events.some(item => item.key === event.key)) return false;
    const at = new Date(now).toISOString();
    draft.events.push({ key: event.key, payload: pushPayloadSchema.parse(event.payload), urgency: event.urgency,
      created_at: event.occurredAt, log_count: event.logCount ?? 0, pending: false,
      deliveries: Object.fromEntries(draft.subscriptions.map(device => [device.id, { attempts: 0, next_at: at, error: '' }])) });
    return true;
  }
  /** Records an event for every current device unless its key was already recorded. */
  async record(event: Derived, now = Date.now()): Promise<{ event: string; recipients: number; created: boolean }> {
    this.ensureOpen();
    return this.edit(draft => {
      const created = this.append(draft, event, now);
      return { event: event.key, recipients: created ? draft.subscriptions.length : 0, created };
    });
  }
  /**
   * The first successful Task read establishes a baseline. Later reads record
   * selected notices, including one that began while serve was down.
   */
  observe(tasks: Tasks, balls: Balls, settings: PushSettings, now = Date.now()): Promise<Derived[]> {
    this.ensureOpen();
    const holding = holdingKeys(tasks, balls);
    // Full reads are the startup/test adapter; production sends only changed tasks.
    const changes = new Map<string, Map<string, HeldNotice>>(tasks.map(task => [task.id, new Map()]));
    for (const [key, notice] of holding) changes.get(notice.task.id)!.set(key, notice);
    return this.enqueue(() => {
      for (const id of this.taskKeys.keys()) if (!changes.has(id)) changes.set(id, new Map());
      return this.observeChanges(changes, settings, now);
    });
  }
  /** Replace just these tasks' current keys. An empty map removes a task, including its seen keys. */
  observeChanged(changes: ReadonlyMap<string, ReadonlyMap<string, HeldNotice>>, settings: PushSettings, now = Date.now()): Promise<Derived[]> {
    this.ensureOpen();
    const captured = new Map([...changes].map(([id, keys]) => [id, new Map(keys)]));
    return this.enqueue(() => this.observeChanges(captured, settings, now));
  }
  private async observeChanges(changes: ReadonlyMap<string, ReadonlyMap<string, HeldNotice>>, settings: PushSettings, now: number): Promise<Derived[]> {
    const derived = this.seen.has(INITIALIZED)
      ? deriveHeldEvents(this.seen, (function* () { for (const keys of changes.values()) yield* keys; })(), settings)
      : [];
    const fresh = derived.filter(event => !this.data.events.some(existing => existing.key === event.key && Date.parse(existing.created_at) > now - EVENT_RETENTION_MS));
    // A new event requires a durable snapshot before the observation resolves.
    const nextSeen = fresh.length ? new Set(this.seen) : this.seen;
    let changed = !nextSeen.has(INITIALIZED);
    nextSeen.add(INITIALIZED);
    for (const [id, keys] of changes) {
      const previous = this.taskKeys.get(id);
      for (const key of previous ?? []) if (!keys.has(key)) { nextSeen.delete(key); changed = true; }
      for (const key of keys.keys()) if (!nextSeen.has(key)) { nextSeen.add(key); changed = true; }
    }
    if (fresh.length) {
      await this.commit(draft => { for (const event of fresh) this.append(draft, event, now); }, nextSeen);
      this.seen.clear();
      for (const key of nextSeen) this.seen.add(key);
    }
    for (const [id, keys] of changes) {
      for (const key of this.taskKeys.get(id) ?? []) this.holding.delete(key);
      if (keys.size) this.taskKeys.set(id, new Set(keys.keys())); else this.taskKeys.delete(id);
      for (const [key, notice] of keys) this.holding.set(key, notice);
    }
    if (changed) {
      this.seenVersion++;
      if (fresh.length) this.savedSeenVersion = this.seenVersion;
      else this.scheduleSeen();
    }
    return fresh;
  }
  /** Replace the automation notices that may still be delivered and durably record newly held events. */
  observeAutomations(events: readonly Derived[], now: number): Promise<void> {
    this.ensureOpen();
    return this.enqueue(async () => {
      this.automationHolding = new Set(events.map(event => event.key));
      const unseen = events.filter(event => Date.parse(event.occurredAt) >= now - DELIVERY_WINDOW_MS &&
        !this.data.events.some(record => record.key === event.key));
      if (unseen.length) await this.commit(draft => {
        for (const event of unseen) this.append(draft, event, now);
      });
    });
  }
  /** The tight host episode whose event may still be sent (`hostPushKey`); null once the machine is calm again. */
  holdHost(key: string | null): void { this.hostHolding = key; }
  /** Every pending delivery whose turn has come. One pass at a time. */
  tick(now = Date.now(), presence: PresenceStatus = { state: 'away', until: null }, notices: NoticeSnapshot = null, language: ServerLocale = defaultUiLocale): Promise<void> {
    if (this.closing) return Promise.resolve();
    return this.sending ??= this.deliver(now, presence, notices, language).catch(error => this.log(`Push delivery pass failed: ${String(error)}`)).finally(() => { this.sending = undefined; });
  }
  private async deliver(now: number, presence: PresenceStatus, notices: NoticeSnapshot, language: ServerLocale): Promise<void> {
    await this.writes;
    const routes = new Map<string, { kind: 'desktop'; connection?: DesktopPushConnection } |
      { kind: 'web'; subscription: PushSubscriptionInput }>();
    for (const { id, subscription } of this.data.subscriptions) {
      routes.set(id, 'kind' in subscription
        ? { kind: 'desktop', connection: this.desktopConnection(subscription.token) }
        : { kind: 'web', subscription });
    }
    const byDevice = new Map<string, { event: PushEvent; delivery: Extract<PushEvent['deliveries'][string], { attempts: number }> }[]>();
    for (const event of this.data.events) {
      const occurredAt = Date.parse(event.created_at);
      if (occurredAt < now - DELIVERY_WINDOW_MS) {
        let closed = false;
        for (const delivery of Object.values(event.deliveries)) {
          if (!('attempts' in delivery)) continue;
          closed = true;
        }
        if (closed) await this.event(event.key, current => {
          for (const [id, delivery] of Object.entries(current.deliveries))
            if ('attempts' in delivery) current.deliveries[id] = { closed_at: new Date(now).toISOString() };
        });
        continue;
      }
      for (const [id, delivery] of Object.entries(event.deliveries)) {
        if (!('attempts' in delivery) || delivery.attempts >= MAX_ATTEMPTS) continue;
        const current = this.holding.get(event.key);
        const baseline = current && (notices?.reads[current.task.id] ?? notices?.checkpoint.tasks[current.task.id]);
        const opened = !!current && !!baseline && baseline.state === current.task.state &&
          baseline.log >= event.log_count && (!baseline.turnKey || event.key.endsWith(`:${baseline.turnKey}`));
        const held = event.key.startsWith(HOST_PUSH_PREFIX) ? event.key === this.hostHolding
          : isAutomationPushKey(event.key) ? this.automationHolding.has(event.key) : !!current && !opened;
        const route = routes.get(id);
        const connection = route?.kind === 'desktop' ? route.connection : undefined;
        // A new window must not replay events from before it opened.
        if (!held || connection && occurredAt < connection.openedAt) {
          await this.settleDelivery(event.key, id, { closed_at: new Date(now).toISOString() });
          continue;
        }
        if (presence.state !== 'away') {
          if (!event.pending) await this.event(event.key, current => { current.pending = true; });
          continue;
        }
        if (event.pending) await this.event(event.key, current => { current.pending = false; });
        if (Date.parse(delivery.next_at) > now) continue;
        const group = byDevice.get(id) ?? [];
        group.push({ event, delivery });
        byDevice.set(id, group);
      }
    }
    for (const [id, eligible] of byDevice) {
      const route = routes.get(id);
      const device = this.data.subscriptions.find(item => item.id === id);
      if (!device || !route) {
        for (const { event } of eligible) await this.event(event.key, current => { delete current.deliveries[id]; });
        continue;
      }
      // One push request has one TTL. Keep the newest included notice alive.
      const group = eligible;
      const latest = group.reduce((at, { event }) => Math.max(at, Date.parse(event.created_at)), 0);
      const ttl = Math.max(1, Math.floor((latest + DELIVERY_WINDOW_MS - now) / 1000));
      const t = serverText(language), words = noticeWords(t);
      const payload = group.length === 1 ? group[0]!.event.payload : {
        title: t('server:push.groupTitle', { updateCount: group.length }),
        body: clip(group.map(({ event }) => {
          const current = this.holding.get(event.key);
          // Non-task events use their existing title.
          return clip(current ? `${words[current.reason].short} ${event.payload.title}` : event.payload.title, 40);
        }).join('\n'), 180),
        url: '/', tag: `pending:${createHash('sha256').update(group.map(({ event }) => event.key).join(',')).digest('hex').slice(0, 16)}`,
      };
      // A broken or missing feed may return for the same window. Leave the delivery pending until then.
      if (route.kind === 'desktop') {
        if (route.connection?.send(payload)) {
          for (const { event } of group) await this.settleDelivery(event.key, id, { sent_at: new Date(now).toISOString() });
        }
        continue;
      }
      const urgency = group.some(({ event }) => event.urgency === 'high') ? 'high' : 'normal';
      let status: number, retryAfter: number | undefined, error = '';
      try { ({ status, retryAfter } = await this.sender(route.subscription, payload, { urgency, ttl,
        vapid: { subject: this.subject, ...this.data.vapid } })); }
      catch (cause) { status = 0; error = cause instanceof Error ? cause.message : String(cause); }
      if (status === 404 || status === 410) {
        this.log(`Push subscription ${id} is gone (HTTP ${status}); removing it`);
        await this.removeDevice(id);
        continue;
      }
      for (const { event, delivery } of group) {
        if (status >= 200 && status < 300) await this.settleDelivery(event.key, id, { sent_at: new Date(now).toISOString() });
        else {
          const attempts = status >= 400 && status < 500 && status !== 429 ? MAX_ATTEMPTS : delivery.attempts + 1;
          const message = error || `HTTP ${status}`;
          const wait = deliveryRetryDelay(delivery.attempts, retryAfter);
          await this.settleDelivery(event.key, id, { attempts, next_at: new Date(Date.now() + wait).toISOString(), error: message });
          this.log(`Push to ${id} (${device.label}) failed for ${event.key}: ${message}${attempts >= MAX_ATTEMPTS ? '; giving up' : ''}`);
        }
      }
    }
  }
  private settleDelivery(event: string, id: string, result: z.infer<typeof deliverySchema>): Promise<void> {
    return this.event(event, current => {
      if (current.deliveries[id]) current.deliveries[id] = result;
    });
  }
  close(): Promise<void> {
    return this.closed ??= (async () => {
      this.closing = true;
      this.stopSeenTimer();
      await this.sending;
      await this.enqueue(() => this.flushSeen());
    })();
  }
}
