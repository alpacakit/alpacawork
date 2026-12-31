import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { skillInstallRequestSchema, skillInstallResponseSchema, skillJobSchema, skillsLatestResponseSchema, skillsResponseSchema,
  type SkillInstallRequest, type SkillJob, type SkillName, type SkillPress } from "@alpacawork/contract";
import { ApiError, retryOf } from "./client";
import { workspaceWriteBasis } from "./connection";
import { useWorkspaceInfo } from "./queries";
import { api } from "./resources";

/** The offered skills on this PC (which are installed), where they go, and the install the server is running. */
export function useSkills() {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: ["skills", root] as const,
    queryFn: ({ signal }) => api.request("skills", skillsResponseSchema, signal),
    // What is installed changes outside this screen: each opening reads it afresh.
    staleTime: 0,
  });
}

/**
 * The latest version of each skill fetched from GitHub (the day its folder there last changed), read as Settings opens
 * apart from the list, so the list never waits on GitHub; a day not read is null.
 */
export function useSkillLatest() {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: ["skills-latest", root] as const,
    queryFn: ({ signal }) => api.request("skills/latest", skillsLatestResponseSchema, signal),
    staleTime: 0,
  });
}

/** Where an install stands: not asked; running or finished (its rows); or a request whose answer did not come. */
export type SkillInstall =
  | { phase: "idle" }
  /** Asked, its answer not come yet: nothing else is asked meanwhile. */
  | { phase: "sending"; asked: SkillInstallRequest }
  | { phase: "running" | "finished"; job: SkillJob }
  | { phase: "failed"; error: unknown; asked: SkillInstallRequest };

/** The skills whose last press did not reach the server, until one on them has run: a press on another does not settle it. */
export type SkillsMissed = Partial<Record<SkillName, { error: unknown; press: SkillPress }>>;

const POLL_MS = 1000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Installs the skills named, as one job at the server, and follows it to its end by reading the skills each second
 * (each read is what `useSkills` shows, so a row reads installed as soon as it is). A job already running (answered busy,
 * or found on opening) is followed rather than started over. A request whose answer was lost is sent again with its
 * operation ID, so the server answers it with the job it started; one that was refused is let go.
 */
export function useSkillInstall() {
  const client = useQueryClient();
  const root = useWorkspaceInfo((info) => info.root);
  const [install, setInstall] = useState<SkillInstall>({ phase: "idle" });
  const [missed, setMissed] = useState<SkillsMissed>({});
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const sent = useRef<{ asked: SkillInstallRequest; opId: string } | null>(null);

  const follow = async (first: SkillJob) => {
    let job = first;
    let refreshed = false;
    while (live.current && !job.finished) {
      setInstall({ phase: "running", job });
      await wait(POLL_MS);
      if (!live.current) return;
      try {
        const read = await api.request("skills", skillsResponseSchema);
        client.setQueryData(["skills", root], read);
        refreshed = true;
        // The job is gone (the server restarted): what it had done stands, the rest did not finish.
        job = read.job?.id === job.id ? read.job : { ...job, finished: true, items: job.items.map(item => item.state === "done" || item.state === "failed"
          ? item : { name: item.name, state: "failed" as const, reason: "other" as const }) };
      } catch { /* The server not answering does not end what it was asked for: the next read says how it went. */ }
    }
    if (live.current && !refreshed) {
      try {
        const read = await api.request("skills", skillsResponseSchema);
        client.setQueryData(["skills", root], read);
      } catch { /* Keep the finished job state; the next opening will read fresh skills. */ }
    }
    if (!live.current) return;
    setInstall({ phase: "finished", job });
    setMissed(before => ({ ...before, ...Object.fromEntries(job.items.map(item => [item.name, undefined])) }));
  };
  const start = async (asked: SkillInstallRequest) => {
    const same = sent.current && JSON.stringify(sent.current.asked) === JSON.stringify(asked) ? sent.current : null;
    const request = same ?? { asked, opId: crypto.randomUUID() };
    sent.current = request;
    setInstall({ phase: "sending", asked });
    let job: SkillJob;
    try {
      ({ job } = await api.request("skills/install", skillInstallResponseSchema, undefined,
        skillInstallRequestSchema.parse(request.asked), request.opId, workspaceWriteBasis()));
    } catch (error) {
      const running = error instanceof ApiError && error.code === "busy"
        && skillJobSchema.safeParse((error.detail as { job?: unknown } | undefined)?.job);
      if (!running || !running.success) {
        // Only an answer that never came is sent again as it was; a refusal starts afresh.
        if (retryOf(error) !== "check") sent.current = null;
        if (!live.current) return;
        setInstall({ phase: "failed", error, asked });
        setMissed(before => ({ ...before, ...Object.fromEntries(asked.names.map(name => [name, { error, press: asked.press }])) }));
        return;
      }
      job = running.data;
    }
    sent.current = null;
    await follow(job);
  };
  return { install, missed, start, follow };
}
