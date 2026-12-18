import { checkListScopeOf } from "@alpacawork/contract";
import type { TFunction } from "i18next";

/** A project as the workspace index names it, enough to tell where a check registered in it stands from this project. */
export type ProjectName = { id: string; title: string; parentId: string | null };

/** Where a check is registered, seen from the project the list is open for. */
export type CheckRegistration =
  | { kind: "global" }
  | { kind: "current" | "parent" | "ancestor"; project: string };

/**
 * The one reading of a check's registration for the screen: null is global, the current project or a project above it.
 * A project's name is used unless another project shares it; then its ID stands beside the name so the two still tell apart.
 */
export function checkRegistration(owner: string | null, current: string | null, projects: readonly ProjectName[]): CheckRegistration {
  if (checkListScopeOf(owner) === "global") return { kind: "global" };
  const named = projects.find(project => project.id === owner);
  const title = named?.title ?? owner!;
  const name = named && projects.filter(project => project.title === title).length > 1 ? `${title} (${owner})` : title;
  if (current !== null && owner === current) return { kind: "current", project: name };
  const parentOf = (id: string) => projects.find(project => project.id === id)?.parentId ?? null;
  const seen = new Set<string>();
  let at = current === null ? null : parentOf(current), depth = 0;
  while (at && !seen.has(at)) {
    seen.add(at);
    if (at === owner) return { kind: depth === 0 ? "parent" : "ancestor", project: name };
    at = parentOf(at);
    depth++;
  }
  return { kind: "ancestor", project: name };
}

/** How a registration reads under a check or in its details. */
export function registrationWords(registration: CheckRegistration, t: TFunction<"reader">): string {
  switch (registration.kind) {
    case "global": return t("checkCatalog.scopeGlobal");
    case "current": return t("checkCatalog.scopeCurrent", { project: registration.project });
    case "parent": return t("checkCatalog.scopeParent", { project: registration.project });
    case "ancestor": return t("checkCatalog.scopeAncestor", { project: registration.project });
  }
}

/**
 * The global check a project check follows, when that is a different check from the row's own number. A global check
 * carries a global reference to itself; that one does not follow another.
 */
export function followingGlobal(project: string | null, id: string, global?: { check: string }): string | undefined {
  return project !== null && global && global.check !== id ? global.check : undefined;
}
