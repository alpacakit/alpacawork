/**
 * The times an agent reads. Records keep UTC; what an agent is given (a prompt, a command's answer) says the same
 * moments in the workspace's time zone with their offset, so that it never converts a time itself.
 */
/** The response header naming the workspace's time zone to a CLI. */
export const TIME_ZONE_HEADER = 'X-Alpacawork-Time-Zone';

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const noneAsZ = (offset: string) => offset === '+00:00' ? 'Z' : offset;
const offsets = new Map<string, Intl.DateTimeFormat>();
/** The zone's offset at a moment as ISO 8601 writes it; `Z` for none. */
function offsetAt(ms: number, timeZone: string): string {
  let format = offsets.get(timeZone);
  if (!format) offsets.set(timeZone, format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }));
  const name = format.formatToParts(ms).find(part => part.type === 'timeZoneName')!.value;
  return noneAsZ(/[+-]\d\d:\d\d/.exec(name)?.[0] ?? 'Z');
}

/** The same moment in a time zone, its fraction of a second as written; one already told so, and a text that is no moment, stay as they are. */
export function zonedTime(at: string, timeZone: string): string {
  const matched = INSTANT.exec(at), ms = matched ? Date.parse(at) : NaN;
  if (!matched || Number.isNaN(ms)) return at;
  const offset = offsetAt(ms, timeZone);
  if (noneAsZ(matched[2]!) === offset) return at;
  const minutes = offset === 'Z' ? 0 : Number(offset[0] + '1') * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4)));
  return new Date(ms + minutes * 60_000).toISOString().slice(0, 19) + (matched[1] ?? '') + offset;
}

/** A record's time as a prompt's sentence says it: in the time zone, to the second. */
export const promptTime = (at: string, timeZone: string): string => zonedTime(at.replace(/\.\d+(?=Z$)/, ''), timeZone);

/**
 * What is handed on exactly as recorded: an event's `ref` can be a scheduled time but names the event, and `data` is
 * whatever JSON a sender gave.
 */
const VERBATIM = new Set(['ref', 'data']);
/** A JSON value with every moment in it in a time zone, but for what is handed on as recorded. */
export function zonedTimes(value: unknown, timeZone: string): unknown {
  if (typeof value === 'string') return zonedTime(value, timeZone);
  if (Array.isArray(value)) return value.map(item => zonedTimes(item, timeZone));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, VERBATIM.has(key) ? item : zonedTimes(item, timeZone)]));
}
