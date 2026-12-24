import type { Policy } from "@alpacawork/contract";
import { problemResponse } from "./problem";
import { PROJECT_TASK } from "./fixtures";

/**
 * The server's side of the policies: answers `policy/list` with the global one and each of `texts`, by project, and
 * takes `policy/set`, refusing a revision it no longer has. `lose` answers the next save as lost: before it is written,
 * or after. `reply` is undefined for any other URL.
 */
export function policyServer(texts: Readonly<Record<string, string>> = { [PROJECT_TASK]: "" }) {
  const policies = new Map<string | null, Policy>([null, ...Object.keys(texts).filter(key => key !== "global")].map(project => {
    const text = texts[project ?? "global"] ?? "";
    return [project, { project, revision: text ? 1 : 0, text, savedAt: text ? "2026-12-01T00:00:00.000Z" : null }];
  }));
  const sets: { project?: string; text: string; expectedRevision: number; reason?: string }[] = [];
  const write = (project: string | null, text: string) => {
    const saved = { project, revision: policies.get(project)!.revision + 1, text: text.trim(), savedAt: "2026-12-02T00:00:00.000Z" };
    policies.set(project, saved);
    return saved;
  };
  const server = {
    sets, write, add: (project: string) => { policies.set(project, { project, revision: 0, text: "", savedAt: null }); },
    lose: null as "before" | "after" | null,
    reply(url: unknown, init?: RequestInit): Response | undefined {
      const at = new URL(String(url), "http://screen").pathname;
      if (at.endsWith("/api/commands/policy/list")) return Response.json({ policies: [...policies.values()]
        .map(policy => ({ ...policy, title: policy.project })) });
      if (!at.endsWith("/api/commands/policy/set")) return undefined;
      const sent = JSON.parse(String(init?.body)) as (typeof sets)[number], project = sent.project ?? null;
      sets.push(sent);
      const lost = server.lose;
      server.lose = null;
      if (lost === "before") return problemResponse("save_unconfirmed");
      if (sent.expectedRevision !== policies.get(project)!.revision) return problemResponse("conflict");
      const saved = write(project, sent.text);
      return lost === "after" ? problemResponse("save_unconfirmed") : Response.json(saved);
    },
  };
  return server;
}
