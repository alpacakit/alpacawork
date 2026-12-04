import { expect, test } from "vitest";
import { serverDraftActions } from "../src/features/panels/server-draft-actions";
type ServerDraftState = Parameters<typeof serverDraftActions>[0];
type ServerDraftActions = ReturnType<typeof serverDraftActions>;

/** Unchanged, writable, nothing out: each row says only what differs. */
const writes = { pending: false, busy: false, blocked: false };
const settled: ServerDraftState = { dirty: false, writeDisabled: false, awaited: false, writes };
const none: ServerDraftActions = { edit: false, discard: false, save: false, reread: false };

// The settings' rule from when the draft had one place, with its additions for two: the limits hold with the AI fields,
// nothing saves or reads again while an answer is awaited, and a save that is out keeps its draft from being discarded.
const table: [string, Partial<ServerDraftState>, Partial<ServerDraftActions>][] = [
  ["unchanged", {}, { edit: true, reread: true }],
  ["unsaved changes", { dirty: true }, { edit: true, discard: true, save: true, reread: true }],
  ["save out", { dirty: true, writes: { ...writes, pending: true, busy: true } }, {}],
  ["save being checked", { dirty: true, awaited: true }, { edit: true, discard: true }],
  ["reading again", { dirty: true, awaited: true }, { edit: true, discard: true }],
  ["save not confirmed", { dirty: true, writes: { ...writes, busy: true } }, { discard: true, reread: true }],
  ["another write on it out", { dirty: true, writes: { ...writes, blocked: true } }, { discard: true, reread: true }],
  ["cannot write, unchanged", { writeDisabled: true }, { reread: true }],
  ["cannot write, unsaved changes", { dirty: true, writeDisabled: true }, { discard: true, reread: true }],
];

for (const [name, state, allowed] of table) test(`draft controls: ${name}`, () => {
  expect(serverDraftActions({ ...settled, ...state })).toEqual({ ...none, ...allowed });
});
