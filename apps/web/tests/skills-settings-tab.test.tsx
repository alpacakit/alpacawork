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
  overrides: Partial<Record<SkillName, Partial<SkillsResponse["skills"][number]>>> = {},
  job: SkillJob | null = null,
): SkillsResponse {
  return {
    place: "/home/user/.agents/skills",
    job,
    skills: SKILL_OFFERS.map(offer => ({
      name: offer.name,
      installed: overrides[offer.name]?.installed ?? true,
      available: offer.from.kind === "bundled" ? "yes" : "unknown",
      claudeLink: overrides[offer.name]?.claudeLink ?? "ok",
      updatesWithApp: overrides[offer.name]?.updatesWithApp ?? offer.from.kind === "bundled",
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

test("Update all sends only behind installed repository skills, tracks progress, and retries only the failed one", async () => {
  let currentSkills = skillsPayload({
    "agent-browser": { installed: true, installedAt: OLD },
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
        // First run: partial failure (agent-browser succeeds, agent-desktop fails).
        const runningJob: SkillJob = {
          id: "bulk-1",
          press: "update",
          finished: false,
          items: [
            { name: "agent-browser", state: "installing" },
            { name: "agent-desktop", state: "waiting" },
          ],
        };
        currentSkills = skillsPayload({
          "agent-browser": { installed: true, installedAt: NEW },
          "agent-desktop": { installed: true, installedAt: null },
          "alpacawork-betterquality": { installed: true },
          "alpacawork-modelpickoptimizer": { installed: false },
        }, {
          id: "bulk-1",
          press: "update",
          finished: true,
          items: [
            { name: "agent-browser", state: "done" },
            { name: "agent-desktop", state: "failed", reason: "npm" },
          ],
        });
        return json({ job: runningJob });
      }
      // Second run (retry failed): succeeds.
      const finishedJob: SkillJob = {
        id: "bulk-2",
          press: "update",
        finished: true,
        items: [{ name: "agent-desktop", state: "done" }],
      };
      currentSkills = skillsPayload({
        "agent-browser": { installed: true, installedAt: NEW },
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

  const updateAll = await screen.findByRole("button", { name: i18n.t("panels:settings.skills.updateAll") });
  const desktopRow = container.querySelector<HTMLElement>('[data-settings-skill="agent-desktop"]')!;

  // Click Update all -> POST includes ONLY agent-browser and agent-desktop.
  fireEvent.click(updateAll);
  await waitFor(() => expect(postedBodies).toHaveLength(1));
  expect(postedBodies[0]).toEqual({ press: "update", names: ["agent-browser", "agent-desktop"] });

  // While running, agent-browser is updating and agent-desktop is waiting.
  await waitFor(() => {
    expect(container.querySelector("[data-skills-bulk]")?.getAttribute("data-skills-bulk")).toBe("busy");
  });
  expect(container.querySelector("[data-skills-bulk]")?.textContent).toContain(
    i18n.t("panels:settings.skills.bulk.updating", { done: 0, total: 2 }),
  );
  expect(desktopRow.querySelector("[data-skill-waiting]")?.textContent).toBe(i18n.t("panels:settings.skills.waiting"));

  // Poll resolves to partial failure: the bar counts, and the row right under it says why and has the one retry.
  await waitFor(() => {
    expect(container.querySelector("[data-skills-bulk]")?.getAttribute("data-skills-bulk")).toBe("failed");
  }, { timeout: 3000 });
  const failedBulk = container.querySelector<HTMLElement>("[data-skills-bulk]")!;
  expect(failedBulk.textContent).toContain(i18n.t("panels:settings.skills.bulk.partialFailed", { done: 1, failed: 1 }));
  expect(within(failedBulk).queryByRole("button")).toBeNull();
  expect(desktopRow.textContent).toContain(
    i18n.t("panels:settings.skills.updateFailedIncomplete", { reason: i18n.t("panels:settings.skills.updateReason.npm") }),
  );
  expect(desktopRow.textContent).toContain(i18n.t("panels:settings.skills.versions.incomplete"));
  expect(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") })).toBeTruthy();
  expect(successSpy).not.toHaveBeenCalled();

  // Retry posts only the failed skill; done, no update is left and its row says it is up to date.
  fireEvent.click(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") }));
  await waitFor(() => expect(postedBodies).toHaveLength(2));
  expect(postedBodies[1]).toEqual({ press: "update", names: ["agent-desktop"] });
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-desktop"]')!.textContent).toContain(i18n.t("panels:settings.skills.upToDate")));
  expect(successSpy.mock.calls).toEqual([[i18n.t("panels:settings.skills.press.update.finished", { name: i18n.t("setup:skills.items.agent-desktop.title") })]]);
  expect(container.querySelector("[data-skills-bulk]")).toBeNull();
  expect(container.querySelector("[data-skills-update-all]")).toBeNull();
  expect(fetchMock).toHaveBeenCalled();
});

test("leaves a single update to its row, and shows update-specific failure text if starting it fails", async () => {
  const onlyOneUpdatable = skillsPayload({
    "agent-browser": { installed: true, installedAt: OLD },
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
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-settings-skill="agent-browser"][data-skill-state="behind"]');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(container.querySelector("[data-skills-update-all]")).toBeNull();
  const btn = within(row).getByRole("button", { name: i18n.t("panels:settings.skills.press.update.label") });
  await act(async () => { fireEvent.click(btn); });
  await waitFor(() => {
    expect(screen.getByText(i18n.t("panels:settings.skills.press.update.notStarted"))).toBeTruthy();
  });
});

test("says before the press that installing a skill also puts a tool on the PC, and announces the install when it is in", async () => {
  let payload = skillsPayload({ "agent-browser": { installed: false }, "agent-desktop": { installedAt: NEW } });
  const successSpy = vi.spyOn(notify, "success").mockImplementation(() => "");
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const job: SkillJob = { id: "single-1", press: "install", finished: true, items: [{ name: "agent-browser", state: "done" }] };
      payload = skillsPayload({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: NEW } }, job);
      return json({ job });
    }
    if (url.endsWith("/api/skills")) return json(payload);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const install = await screen.findByRole("button", { name: i18n.t("panels:settings.skills.press.install.label") });
  expect(container.querySelector('[data-settings-skill="agent-browser"]')!.textContent).toContain(i18n.t("setup:skills.from.tool"));
  fireEvent.click(install);
  await waitFor(() => expect(successSpy.mock.calls).toEqual([
    [i18n.t("panels:settings.skills.press.install.finished", { name: i18n.t("setup:skills.items.agent-browser.title") })],
  ]));
});

test("asks before replacing a skill placed by hand, and sends the take-over only once confirmed", async () => {
  const posted: unknown[] = [];
  vi.spyOn(notify, "success").mockImplementation(() => "");
  let payload = skillsPayload({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: NEW }, "alpacawork-modelpickoptimizer": { updatesWithApp: false } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      posted.push(JSON.parse(String(init!.body)));
      const job: SkillJob = { id: "take-1", press: "takeOver", finished: true, items: [{ name: "alpacawork-modelpickoptimizer", state: "done" }] };
      payload = skillsPayload({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: NEW } }, job);
      return json({ job });
    }
    if (url.endsWith("/api/skills")) return json(payload);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const press = () => screen.findByRole("button", { name: i18n.t("panels:settings.skills.press.takeOver.label") });
  fireEvent.click(await press());
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("/home/user/.agents/skills/alpacawork-modelpickoptimizer");
  fireEvent.click(within(dialog).getByRole("button", { name: i18n.t("panels:settings.skills.replace.cancel") }));
  expect(posted).toEqual([]);
  fireEvent.click(await press());
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("panels:settings.skills.replace.takeOver.confirm") }));
  await waitFor(() => expect(posted).toEqual([{ press: "takeOver", names: ["alpacawork-modelpickoptimizer"] }]));
  await waitFor(() => expect(screen.queryByRole("button", { name: i18n.t("panels:settings.skills.press.takeOver.label") })).toBeNull());
});

test("does not call the installed day unrecorded while an update has it cleared", async () => {
  const job: SkillJob = { id: "run-1", press: "update", finished: false, items: [{ name: "agent-browser", state: "installing" }] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return json(url.endsWith("/api/skills/latest") ? latestPayload
      : skillsPayload({ "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: NEW } }, job));
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector('[data-skill-state="undated"] [data-skill-working]')).not.toBeNull());
  expect(container.textContent).not.toContain(i18n.t("panels:settings.skills.standing.undated"));
});
