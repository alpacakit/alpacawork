import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { AutomationSignalData } from '@alpacawork/contract/automation';
import { automationEventSource } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { acceptSignal } from './signals.js';
import { readBundleAutomation } from './bundle-store.js';

const hookNamespace = '/hooks';
const hookPath = new RegExp(`^${hookNamespace}/([A-Za-z0-9_-]{43})$`);
const hookCandidates = `SELECT a.external_id AS id,s.hook_token,json_extract(v.config,'$.on.event') AS event
  FROM automation_secrets s JOIN automations a ON a.id=s.automation_id
  JOIN automation_versions v ON v.automation_id=a.id AND v.digest=coalesce(a.live_digest,a.latest_digest)
  WHERE a.deleted=0 AND s.hook_token IS NOT NULL`;

export function isHookIngressPath(pathname: string): boolean {
  return pathname === hookNamespace || pathname.startsWith(`${hookNamespace}/`);
}

export function missingHook(): never {
  throw new Problem(PROBLEM_CODE.notFound, 'HTTP hook does not exist');
}

function hookSeed(row: Record<string, SQLOutputValue> | undefined): string | undefined {
  return typeof row?.hook_token === 'string' && automationEventSource(row.event) === 'signal' ? row.hook_token : undefined;
}

// A restored database can contain an older seed and lack receipts for later deliveries.
function deliveryToken(seed: string, generation: string): string {
  return createHmac('sha256', Buffer.from(seed, 'base64url')).update(generation).digest('base64url');
}

export function readHookUrl(db: DatabaseSync, id: string, origin: string, generation: string): string {
  const seed = hookSeed(db.prepare(`${hookCandidates} AND a.external_id=?`).get(id));
  if (seed === undefined) missingHook();
  const token = deliveryToken(seed, generation);
  return new URL(`${hookNamespace}/${token}`, origin).href;
}

export function hookAddress(pathname: string): string {
  const token = hookPath.exec(pathname)?.[1];
  if (token === undefined) missingHook();
  return token;
}

export function readHookTarget(db: DatabaseSync, token: string, generation: string) {
  const presented = Buffer.from(token);
  let id: string | undefined;
  // Compare every issued hook so a match cannot shorten the scan.
  for (const row of db.prepare(hookCandidates).iterate()) {
    const seed = hookSeed(row);
    if (seed === undefined) continue;
    if (timingSafeEqual(presented, Buffer.from(deliveryToken(seed, generation)))) id = String(row.id);
  }
  if (id === undefined) missingHook();
  return readBundleAutomation(db, id);
}

export function receiveHook(db: DatabaseSync, token: string, delivery: { key: string; publicKey: string | null; data: AutomationSignalData[string] }, generation: string, now: Date) {
  // Check again in the write in case the hook changed while the body arrived.
  const automation = readHookTarget(db, token, generation);
  if (!automation.enabled) return;
  return acceptSignal(db, automation, delivery.data, { kind: 'webhook' }, delivery.key, now, delivery.publicKey);
}
