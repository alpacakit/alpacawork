import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { indexPeople } from "@/domain/people";
import { useWorkspace } from "./feed";
import { useReadError } from "./queries";
import { createWorkspaceStore, publishWorkspace, WorkspaceContext, type WorkspaceData, type WorkspaceStore } from "./workspace-store";
import { mapWorkspace } from "./map";
import { receiveServerFacts, useReadStore } from "../state/read-store";
import { usePersonalSettings } from "./personal-settings";
import { readState, resources } from "./resources";
import { desktopShell } from "@/lib/desktop-shell";
import { useApplyTheme } from "@/state/theme";
import { useServerReadFacts, useDisplayReadFacts } from "./use-read-facts";
import { conversationHeldByRelease, useConversation } from "@/features/coordinator/coordinator";
import { Message } from "@/components/ui/message";
import { readFailureReason } from "@/components/ui/loadable";
import { HeldPage, HeldUpdateOverlay, UpdateCard, UpdateConfirmDialog } from "@/features/update/UpdateView";
import { desktopWorkAtRisk, reloadByRequest, useReloadWhenUpdated, useUpdateCompletion, useUpdateStatus } from "@/features/update/update-state";
import { holdsWorkspaceForUpdate } from "@/features/update/update-presentation";
import { fromOtherVersion, heldByRelease, unreachable } from "./client";

const HELD_RETRY_MS = 10_000;
/** The frame is drawn as soon as language and theme are known; what it shows from the index follows the projection. */
export function Workspace({ children }: { children: ReactNode }) {
  useApplyTheme();
  useEffect(() => desktopShell()?.registerLeaveCheck(desktopWorkAtRisk), []);
  const client = useQueryClient();
  const { t } = useTranslation("panels");
  const feed = useWorkspace();
  const server = useServerReadFacts();
  const { index, restoredAt } = useDisplayReadFacts();
  useEffect(() => {
    if (index) useReadStore.getState().bind(index.root);
    if (server) receiveServerFacts(server);
  }, [index?.root, server]);
  // Only what the projection reads, so a periodic reload that finds nothing new does not redraw the workbench.
  const baseline = useReadStore(useShallow(({ root, status, checkpoint, reads, firstSeen }) => ({ root, status, checkpoint, reads, firstSeen })));
  const root = feed.data?.root ?? null;
  const personStatus = usePersonalSettings((state) => state.status);
  const personError = usePersonalSettings((state) => state.loadError);
  const noticeKey = resources.notices(root ?? "").queryKey;
  const noticeError = useReadError(noticeKey);
  const loadPerson = usePersonalSettings((state) => state.load);
  const update = useUpdateStatus();
  useUpdateCompletion(root, update);
  const updatePhase = update?.kind === "managed" ? update.phase.kind : update?.kind;
  const needsUpdateRecovery = holdsWorkspaceForUpdate(update);
  // The coordinator's conversation is read again when the index says it changed (a turn queued, started or answered,
  // here or on another screen), once it has been read: opened, or still followed for its unread answer.
  // Its workspace is set before its first read: an answer is shown only in the workspace it was asked in.
  const coordinator = feed.data?.person.coordinator;
  useEffect(() => { if (root) useConversation.setState({ root, wanted: false }); }, [root]);
  useEffect(() => { if (root) useConversation.getState().follow(); }, [root, feed.data?.generation, coordinator?.id, coordinator?.revision]);
  const previousPeople = useRef<ReturnType<typeof indexPeople> | null>(null);
  const rows = index?.tasks, placements = index?.placements, runs = index?.runs;
  const people = useMemo(() => {
    if (!rows || !placements || !runs) return null;
    return previousPeople.current = indexPeople({ tasks: rows, placements, runs }, previousPeople.current ?? undefined);
  }, [rows, placements, runs]);
  const news = useRef<Pick<WorkspaceData, 'events' | 'readIds'> | null>(null);
  const staleIds = index?.staleIds, indexRoot = index?.root, serverRows = server?.tasks;
  const { checkpoint, reads, firstSeen } = baseline;
  const mapped = useMemo(() => {
    if (!rows || !staleIds || !checkpoint || baseline.root !== indexRoot || personStatus !== "ready") return null;
    const mapped = mapWorkspace({ tasks: rows, staleIds }, { checkpoint, reads, firstSeen }, serverRows && { tasks: serverRows }, news.current ?? undefined);
    if (serverRows || !news.current) news.current = { events: mapped.events, readIds: mapped.readIds };
    return { ...mapped, ...news.current };
  }, [rows, staleIds, indexRoot, serverRows, baseline.root, checkpoint, reads, firstSeen, personStatus]);
  const data = useMemo(() => {
    if (!index || !people || !mapped || !checkpoint) return null;
    return { ...mapped,
      people, liveTurnStarts: index.liveTurnStarts, drawing: { root: index.root, restoredAt },
      finishedMarksVersion: `${index.generation}:${index.finishedMarksPv}`,
      info: { root: index.root, rev: index.rev, writable: index.writable, migrationVerify: index.migrationVerify, errors: index.errors, staleIds: index.staleIds, runs: index.runs, profiles: index.profiles, attachmentBytes: index.attachmentBytes,
        projects: index.projects, presence: index.presence, host: index.host, coordinatorWork: index.coordinatorWork,
        counts: index.counts, home: index.home, checkpointAt: checkpoint.at, automationsVersion: index.automationsVersion } };
  }, [index, restoredAt, mapped, checkpoint, people]);
  // What the screen cannot be drawn without, not read at first: the whole screen says so.
  // An update whose switch has not ended holds the workspace: nothing else is read until it goes on, so its line (and
  // the one press it offers) is shown here, the only place left; with no update under way the line is empty.
  const failed = personStatus === "error" || baseline.status === "error";
  // Refused because an update's switch holds the workspace: the page is that update's, whether or not its status has
  // been read yet (the serve may be restarting in the switch), and whether or not earlier reads are still shown.
  const refused = { person: heldByRelease(personError), reads: heldByRelease(noticeError) };
  const held = refused.person || refused.reads;
  // Why the page cannot be drawn, by its one way back: serve is another version (the page is opened again), serve does
  // not answer yet (it is asked again until it does), or a failure the person may retry.
  const failures = [personStatus === "error" ? personError : undefined, baseline.status === "error" ? noticeError : undefined]
    .filter((error) => error !== undefined);
  const stop: Stop = failures.some(fromOtherVersion) ? "version" : failures.length && failures.every(unreachable) ? "unreachable" : "failed";
  const waiting = held || failed && stop === "unreachable";
  const reloading = useReloadWhenUpdated({ serverBuild: feed.serverBuild, status: update, incompatible: failed && stop === "version", held });
  /** What keeps this page up, or was refused for the update, read again: the person's settings and the reads. */
  const retryReads = () => {
    if (root && (personStatus === "error" || refused.person)) void loadPerson(root);
    if (baseline.status === "error") void useReadStore.getState().reload();
    else if (refused.reads) void readState(client, noticeKey).retry?.().catch(() => {});
  };
  // After a hold: once the switch ended with what it refused still failing, that is read again by itself, once; once
  // the page reads again (not while its reads are only being asked again), the conversation it refused is read again
  // too, once (it has its own retries meanwhile).
  const afterHold = useRef<"none" | "held" | "retried">("none");
  const endedKind = useRef<string | null>(null);
  useEffect(() => {
    // Held, and the status now says the switch ended (read as anything but under way or needing the person): what it
    // refused is read again at once, once per such status.
    if (held && updatePhase && !needsUpdateRecovery && endedKind.current !== updatePhase) { endedKind.current = updatePhase; retryReads(); }
    if (needsUpdateRecovery) endedKind.current = null;
    if (held) { afterHold.current = "held"; return; }
    if (afterHold.current === "none") return;
    if (afterHold.current === "held" && failed && !needsUpdateRecovery) { afterHold.current = "retried"; retryReads(); return; }
    if (!failed && !held && personStatus === "ready") {
      afterHold.current = "none";
      if (conversationHeldByRelease()) useConversation.getState().retry();
    }
  });
  // The switch may end without the status saying how (put back, it still asks for the person): while held, what keeps
  // this page up is asked again now and then, so the workspace comes back as soon as the release lets it be read.
  const latestRetry = useRef(retryReads);
  latestRetry.current = retryReads;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => latestRetry.current(), HELD_RETRY_MS);
    return () => clearInterval(timer);
  }, [waiting]);
  const displayed = useRef<WorkspaceData | null>(null);
  const keepDuringUpdate = held || !data && needsUpdateRecovery
    || failed && (stop === "version" || stop === "unreachable" && (needsUpdateRecovery || afterHold.current !== "none"));
  // A restarted server's values are read again from the start: the same workspace stays drawn until they arrive.
  const sameWorkspace = root !== null && root === displayed.current?.info.root;
  const retained = keepDuringUpdate && (!root || sameWorkspace) || !data && !failed && sameWorkspace ? displayed.current : null;
  useLayoutEffect(() => {
    if (!held && !failed && data) displayed.current = data;
    else if (!retained) displayed.current = null;
  }, [data, held, failed, retained]);

  const resume = update?.kind === "managed" && update.completion?.requiresNoRuns ? t("update.resumeHint") : "";
  const stopMessage = !held && (stop === "version" ? <Message size="page" tone="info" live title={t("workspaceStop.updated")}
      description={reloading ? t("workspaceStop.reloading") : [t("workspaceStop.reloadHint"), resume].filter(Boolean).join(" ")}
      action={reloading ? undefined : { label: t("update.reload"), run: () => reloadByRequest() }} />
    : stop === "unreachable" ? <Message size="page" tone="waiting" live title={t("workspaceStop.unreachable")} description={t("workspaceStop.unreachableWait")} />
    : <Message size="page" tone="error" title={t("workspaceStop.failed")} description={readFailureReason(failures[0]) || t("workspaceStop.failedHint")}
      action={{ label: t("translation:retry"), run: retryReads }} />);
  if ((failed || held) && !retained) return <main className="min-h-screen grid place-items-center px-6">
    <div className="flex w-full max-w-md flex-col items-center gap-4">
      {held ? <HeldPage /> : stop !== "version" && <div className="w-full"><UpdateCard quiet /></div>}
      <UpdateConfirmDialog />
      {stopMessage}
    </div>
  </main>;
  return <>
    <WorkspaceProvider data={retained ?? data}>{children}</WorkspaceProvider>
    {retained && keepDuringUpdate && (held || !failed || stop === "unreachable" ? <HeldUpdateOverlay /> : <aside className="fixed inset-x-4 bottom-4 z-40 mx-auto max-w-md rounded-box border border-line bg-surface p-4 shadow-float">{stopMessage}</aside>)}
  </>;
}

type Stop = "version" | "unreachable" | "failed";

/** The store is made with the first projection and follows it; while there is none the frame waits without it. */
function WorkspaceProvider({ data, children }: { data: WorkspaceData | null; children: ReactNode }) {
  const [store, setStore] = useState<WorkspaceStore | null>(null);
  if (!data !== !store) setStore(data ? createWorkspaceStore(data) : null);
  useLayoutEffect(() => { if (store && data) publishWorkspace(store, data); }, [store, data]);
  return <WorkspaceContext value={store}>{children}</WorkspaceContext>;
}
