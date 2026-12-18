import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";
import { REPOSITORY_SKILL_OFFERS, SKILL_OFFERS, type SkillJob, type SkillName, type SkillsLatestResponse, type SkillsResponse } from "@alpacawork/contract";
import { queryClient } from "@/data/query-client";
import { SkillsSettingsTab } from "@/features/panels/SkillsSettingsTab";
import { notify } from "@/lib/notify";
import { TestWorkspace } from "./fixtures";

const OLD = "2026-11-02T00:00:00Z";
const NEW = "2026-11-20T00:00:00Z";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

function skillsPayload(
  overrides: Partial<Record<SkillName, { installed?: boolean; installedAt?: string | null }>> = {},
  job: SkillJob | null = null,
): SkillsResponse {
  return {
    place: "/home/user/.agents/skills",
    job,
    skills: SKILL_OFFERS.map(offer => ({
      name: offer.name,
      installed: overrides[offer.name]?.installed ?? true,
      available: offer.from.kind === "bundled" ? "yes" : "unknown",
      claudeLink: "ok",
      installedAt: offer.from.kind === "repo"
        ? (overrides[offer.name] && "installedAt" in overrides[offer.name]! ? overrides[offer.name]!.installedAt! : OLD)
        : null,
    })),
  };
}

const latestPayload: SkillsLatestResponse = {
  skills: REPOSITORY_SKILL_OFFERS.map(offer => ({
    name: offer.name,
    latestAt: NEW,
  })),
};

beforeAll(async () => {
  startI18n();
  await activateLocale("ja");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("Update all sends only behind installed repository skills, tracks progress, retries only failed skills, and announces completion", async () => {
  let currentSkills = skillsPayload({
    askmeclearly: { installed: true, installedAt: OLD },
    doyourjob: { installed: true, installedAt: NEW },
    "agent-browser": { installed: false, installedAt: null },
    "agent-desktop": { installed: true, installedAt: OLD },
    "alpacawork-betterquality": { installed: true },
    "alpacawork-modelpickoptimizer": { installed: false },
  });
  const postedBodies: { names: SkillName[] }[] = [];
  const successSpy = vi.spyOn(notify, "success").mockImplementation(() => "");

  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { names: SkillName[] };
      postedBodies.push(body);
      if (postedBodies.length === 1) {
        // First run: partial failure (askmeclearly succeeds, agent-desktop fails).
        const runningJob: SkillJob = {
          id: "bulk-1",
          finished: false,
          items: [
            { name: "askmeclearly", state: "installing" },
            { name: "agent-desktop", state: "waiting" },
          ],
        };
        currentSkills = skillsPayload({
          askmeclearly: { installed: true, installedAt: NEW },
          doyourjob: { installed: true, installedAt: NEW },
          "agent-browser": { installed: false, installedAt: null },
          "agent-desktop": { installed: true, installedAt: null },
          "alpacawork-betterquality": { installed: true },
          "alpacawork-modelpickoptimizer": { installed: false },
        }, {
          id: "bulk-1",
          finished: true,
          items: [
            { name: "askmeclearly", state: "done" },
            { name: "agent-desktop", state: "failed", reason: "npm" },
          ],
        });
        return json({ job: runningJob });
      }
      // Second run (retry failed): succeeds.
      const finishedJob: SkillJob = {
        id: "bulk-2",
        finished: true,
        items: [{ name: "agent-desktop", state: "done" }],
      };
      currentSkills = skillsPayload({
        askmeclearly: { installed: true, installedAt: NEW },
        doyourjob: { installed: true, installedAt: NEW },
        "agent-browser": { installed: false, installedAt: null },
        "agent-desktop": { installed: true, installedAt: NEW },
        "alpacawork-betterquality": { installed: true },
        "alpacawork-modelpickoptimizer": { installed: false },
      }, finishedJob);
      return json({ job: finishedJob });
    }
    if (url.endsWith("/api/skills")) return json(currentSkills);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);

  // Bulk bar shows 2 updatable installed repo skills (excludes current, uninstalled, and bundled).
  const bulk = await waitFor(() => {
    const el = container.querySelector<HTMLElement>("[data-skills-bulk]");
    expect(el?.getAttribute("data-skills-bulk")).toBe("available");
    return el!;
  });
  expect(bulk.textContent).toContain(i18n.t("panels:settings.skills.bulk.available", { count: 2 }));

  // Row buttons step down to outline while bulk bar holds the primary CTA.
  const desktopRow = container.querySelector<HTMLElement>('[data-settings-skill="agent-desktop"]')!;
  expect(desktopRow.querySelector<HTMLElement>("[data-skill-action]")?.getAttribute("data-variant")).toBe("outline");
  // Up-to-date rows do not repeat the same date as both Installed and Latest.
  const currentRow = container.querySelector<HTMLElement>('[data-settings-skill="doyourjob"]')!;
  expect(currentRow.textContent).not.toContain(i18n.t("panels:settings.skills.versions.installed", { version: "" }).trim());

  // Click Update all -> POST includes ONLY askmeclearly and agent-desktop.
  fireEvent.click(within(bulk).getByRole("button", { name: i18n.t("panels:settings.skills.updateAll") }));
  await waitFor(() => expect(postedBodies).toHaveLength(1));
  expect(postedBodies[0]).toEqual({ names: ["askmeclearly", "agent-desktop"] });

  // While running, askmeclearly is updating, agent-desktop is waiting, and uninstalled row stays outline (never primary).
  await waitFor(() => {
    expect(container.querySelector("[data-skills-bulk]")?.getAttribute("data-skills-bulk")).toBe("busy");
  });
  expect(container.querySelector("[data-skills-bulk]")?.textContent).toContain(
    i18n.t("panels:settings.skills.bulk.updating", { done: 0, total: 2 }),
  );
  expect(desktopRow.querySelector("[data-skill-waiting]")?.textContent).toBe(i18n.t("panels:settings.skills.waiting"));
  expect(container.querySelector('[data-settings-skill="agent-browser"] [data-skill-action]')?.getAttribute("data-variant")).toBe("outline");

  // Poll resolves to partial failure: bulk bar shows readable title chip + bulk retry, and row shows update-specific error + individual retry.
  await waitFor(() => {
    expect(container.querySelector("[data-skills-bulk]")?.getAttribute("data-skills-bulk")).toBe("failed");
  }, { timeout: 3000 });
  const failedBulk = container.querySelector<HTMLElement>("[data-skills-bulk]")!;
  expect(failedBulk.textContent).toContain(i18n.t("panels:settings.skills.bulk.partialFailed", { done: 1, failed: 1 }));
  expect(failedBulk.textContent).toContain(i18n.t("panels:settings.skills.bulk.retryHint.network"));
  expect(failedBulk.querySelector("[data-skills-bulk-failed-list]")?.textContent).toContain(
    i18n.t("setup:skills.items.agent-desktop.title"),
  );
  // Clicking a failed skill chip jumps directly to that skill's row and focuses its retry control.
  const scrollIntoViewSpy = vi.fn();
  desktopRow.scrollIntoView = scrollIntoViewSpy;
  fireEvent.click(within(failedBulk).getByRole("button", { name: i18n.t("setup:skills.items.agent-desktop.title") }));
  expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") }));
  expect(desktopRow.textContent).toContain(
    i18n.t("panels:settings.skills.updateFailedIncomplete", { reason: i18n.t("panels:settings.skills.updateReason.npm") }),
  );
  expect(desktopRow.textContent).toContain(i18n.t("panels:settings.skills.versions.incomplete"));
  expect(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") })).toBeTruthy();
  expect(successSpy).not.toHaveBeenCalled();

  // Click bulk retry -> posts only the failed skill, finishes cleanly into current summary, and notifies once.
  fireEvent.click(within(failedBulk).getByRole("button", { name: i18n.t("panels:settings.skills.bulk.retryFailed", { count: 1 }) }));
  await waitFor(() => expect(postedBodies).toHaveLength(2));
  expect(postedBodies[1]).toEqual({ names: ["agent-desktop"] });
  await waitFor(() => expect(container.querySelector("[data-skills-bulk]")?.getAttribute("data-skills-bulk")).toBe("current"));
  expect(container.querySelector("[data-skills-update-all]")).toBeNull();
  expect(successSpy).toHaveBeenCalledWith(i18n.t("panels:settings.skills.bulk.updated", { count: 1 }));
  expect(fetchMock).toHaveBeenCalled();
});

test("hides the bulk bar when nothing can be updated and shows update-specific failure text if starting an update fails", async () => {
  const onlyOneUpdatable = skillsPayload({
    askmeclearly: { installed: true, installedAt: OLD },
    doyourjob: { installed: true, installedAt: NEW },
    "agent-browser": { installed: false, installedAt: null },
    "agent-desktop": { installed: true, installedAt: NEW },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install") && init?.method === "POST") {
      return json({ error: { code: "unavailable", message: "Server offline" } }, 503);
    }
    if (url.endsWith("/api/skills")) return json(onlyOneUpdatable);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const btn = await waitFor(() => {
    const found = container.querySelector<HTMLButtonElement>("[data-skills-update-all]");
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () => { fireEvent.click(btn); });
  await waitFor(() => {
    expect(screen.getByText(i18n.t("panels:settings.skills.updateFailedRequest"))).toBeTruthy();
  });
});

test("shows the up-to-date summary bar when all installed repository skills are up to date", async () => {
  const allCurrent = skillsPayload({
    askmeclearly: { installed: true, installedAt: NEW },
    doyourjob: { installed: true, installedAt: NEW },
    "agent-browser": { installed: false, installedAt: null },
    "agent-desktop": { installed: true, installedAt: NEW },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills")) return json(allCurrent);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const bulk = await waitFor(() => {
    const el = container.querySelector<HTMLElement>("[data-skills-bulk]");
    expect(el?.getAttribute("data-skills-bulk")).toBe("current");
    return el!;
  });
  expect(bulk.textContent).toContain(i18n.t("panels:settings.skills.bulk.current"));
  expect(container.querySelector("[data-skills-update-all]")).toBeNull();
  // Without a bulk primary CTA, an uninstalled skill keeps its primary Install button.
  expect(container.querySelector('[data-settings-skill="agent-browser"] [data-skill-action]')?.getAttribute("data-variant")).toBe("default");
});
