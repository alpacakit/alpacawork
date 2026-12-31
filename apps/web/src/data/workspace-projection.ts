import type { QueryClient } from "@tanstack/react-query";
import { indexPeople } from "@/domain/people";
import { useReadStore } from "@/state/read-store";
import { mapWorkspace } from "./map";
import { usePersonalSettings } from "./personal-settings";
import { serverReadFacts } from "./read-model";
import { displayReads } from "./use-read-facts";
import { createWorkspaceStore, publishWorkspace, type WorkspaceData, type WorkspaceStore } from "./workspace-store";

/** `make` again only when something it is made from changed; given what it made last. */
function remade<Inputs extends readonly unknown[], T>(make: (inputs: Inputs, previous: T | undefined) => T) {
  let held: { inputs: Inputs; value: T } | undefined;
  return (...inputs: Inputs) => {
    if (!held || inputs.some((input, i) => !Object.is(input, held!.inputs[i]))) held = { inputs, value: make(inputs, held?.value) };
    return held.value;
  };
}
type Index = NonNullable<ReturnType<typeof serverReadFacts>>;

/**
 * The workspace as the screens read it, made where what it is made from changes and not while drawing: a reader of the
 * index and a reader of this hear one update together, and the screen is drawn once for it.
 */
export function createWorkspaceProjection(client: QueryClient) {
  const display = displayReads(client);
  const people = remade(([tasks, placements, runs]: [Index["tasks"], Index["placements"], Index["runs"]], previous: ReturnType<typeof indexPeople> | undefined) =>
    indexPeople({ tasks, placements, runs }, previous));
  // Without the server's current facts, what was known to be read stays so.
  let readIds: WorkspaceData["readIds"] | null = null;
  type Reads = ReturnType<typeof useReadStore.getState>;
  const mapped = remade(([tasks, staleIds, checkpoint, reads, server]: [Index["tasks"], Index["staleIds"], NonNullable<Reads["checkpoint"]>, Reads["reads"], Index["tasks"] | undefined]) => {
    const made = mapWorkspace({ tasks, staleIds }, { checkpoint, reads }, server && { tasks: server });
    if (server || !readIds) readIds = made.readIds;
    return { ...made, readIds };
  });
  const whole = remade(([index, restoredAt, rows, checkpoint, who]: [Index, number | null, ReturnType<typeof mapped>, NonNullable<Reads["checkpoint"]>, ReturnType<typeof people>]): WorkspaceData => ({ ...rows,
    people: who, drawing: { root: index.root, restoredAt },
    finishedMarksVersion: `${index.generation}:${index.finishedMarksPv}`,
    info: { root: index.root, rev: index.rev, writable: index.writable, migrationVerify: index.migrationVerify, errors: index.errors, staleIds: index.staleIds, runs: index.runs, profiles: index.profiles, attachmentBytes: index.attachmentBytes, practice: index.person.practice,
      projects: index.projects, presence: index.presence, host: index.host, coordinatorWork: index.coordinatorWork,
      counts: index.counts, home: index.home, checkpointAt: checkpoint.at, automationsVersion: index.automationsVersion, scopedSettingsRevisions: index.scopedSettingsRevisions, policyRevisions: index.policyRevisions } }));
  const project = () => {
    const { index, restoredAt } = display.snapshot(), { root, checkpoint, reads } = useReadStore.getState();
    if (!index || !checkpoint || root !== index.root || usePersonalSettings.getState().status !== "ready") return null;
    return whole(index, restoredAt, mapped(index.tasks, index.staleIds, checkpoint, reads, serverReadFacts(client)?.tasks), checkpoint,
      people(index.tasks, index.placements, index.runs));
  };
  let store: WorkspaceStore | null = null, current: WorkspaceData | null = null;
  const follow = () => {
    const next = project();
    if (next === current) return;
    current = next;
    if (next && store) publishWorkspace(store, next);
    else if (next) store = createWorkspaceStore(next);
  };
  follow();
  return {
    subscribe(changed: () => void) {
      const hear = () => { follow(); changed(); };
      const stops = [display.subscribe(hear), useReadStore.subscribe(hear), usePersonalSettings.subscribe(hear)];
      follow();
      return () => { for (const stop of stops) stop(); };
    },
    /** The latest projection; null while something it needs is not known. */
    current: () => current,
    /** Made with the first projection and the same one from then on; it keeps the last projection while there is none. */
    store: () => store,
  };
}
