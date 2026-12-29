/**
 * The times an agent reads. Records keep UTC; what an agent is given (a prompt, a command's answer) says the same
 * moments in the workspace's time zone with their offset, so that it never converts a time itself.
 */
/** The response header naming the workspace's time zone to a CLI. */
export const TIME_ZONE_HEADER = 'X-Alpacawork-Time-Zone';

const INSTANT_TEXT = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)`;
const INSTANT = new RegExp(`^${INSTANT_TEXT}$`), INSTANTS = new RegExp(INSTANT_TEXT, 'g');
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

/** The fields that hold moments. Any other text that looks like one is someone's own words. */
const MOMENT = /^(?:at|since|until|from|to|start|end|firstSeen|recordedFrom|editsInHistory|ruleChanges|runs|.*(?:At|_at|Until|Since))$/;
/** Sentences the server writes with moments in them. */
const SENTENCES = new Set(['modelSummary']);
/** A JSON value with the moments its fields hold in a time zone. */
export function zonedTimes(value: unknown, timeZone: string, field = '', underValues = false): unknown {
  if (typeof value === 'string') {
    if (SENTENCES.has(field)) return value.replace(INSTANTS, at => zonedTime(at, timeZone));
    // `values` can be a Task's, named by its fields' IDs. Those have no capital letter, so a name with one is the server's.
    return MOMENT.test(field) && (!underValues || /[A-Z]/.test(field)) ? zonedTime(value, timeZone) : value;
  }
  if (Array.isArray(value)) return value.map(item => zonedTimes(item, timeZone, field, underValues));
  if (value === null || typeof value !== 'object') return value;
  // A signal's `data` is handed on as its sender wrote it.
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, key === 'data' ? item : zonedTimes(item, timeZone, key, underValues || key === 'values')]));
}
