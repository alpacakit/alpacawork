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
      asBundled: overrides[offer.name]?.asBundled ?? offer.from.kind === "bundled",
      installedAt: offer.from.kind === "repo"
        ? (overrides[offer.name] && "installedAt" in overrides[offer.name]! ? overrides[offer.name]!.installedAt! : OLD)
        : null,
      failed: overrides[offer.name]?.failed ?? null,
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
  const errorSpy = vi.spyOn(notify, "error").mockImplementation(() => "");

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

  // Poll resolves to partial failure: the row that failed says why and has the one retry.
  await waitFor(() => expect(within(desktopRow).queryByRole("button", { name: i18n.t("panels:settings.skills.retry") })).not.toBeNull(), { timeout: 3000 });
  expect(container.querySelector("[data-skills-update-all]")).toBeNull();
  expect(desktopRow.textContent).toContain(
    i18n.t("panels:settings.skills.updateFailedIncomplete", { reason: i18n.t("panels:settings.skills.updateReason.npm") }),
  );
  expect(desktopRow.textContent).toContain(i18n.t("panels:settings.skills.versions.incomplete"));
  expect(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") })).toBeTruthy();
  // Its row may be out of sight, so the end says which one failed too.
  expect(successSpy).not.toHaveBeenCalled();
  expect(errorSpy.mock.calls.map(([text, options]) => [text, options?.detail])).toEqual([[
    i18n.t("panels:settings.skills.press.update.failedFor", { names: "agent-desktop" }), i18n.t("panels:settings.skills.press.update.finished", { names: "agent-browser" })]]);

  // Retry posts only the failed skill; done, no update is left and its row says it is up to date.
  fireEvent.click(within(desktopRow).getByRole("button", { name: i18n.t("panels:settings.skills.retry") }));
  await waitFor(() => expect(postedBodies).toHaveLength(2));
  expect(postedBodies[1]).toEqual({ press: "update", names: ["agent-desktop"] });
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-desktop"]')!.textContent).toContain(i18n.t("panels:settings.skills.upToDate")));
  expect(successSpy.mock.calls.map(([text]) => text)).toEqual([i18n.t("panels:settings.skills.press.update.finished", { names: "agent-desktop" })]);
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
  // Said on the row that was pressed, where the person is looking.
  await waitFor(() => expect(row.textContent).toContain(i18n.t("panels:settings.skills.press.update.notStarted")));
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
  await waitFor(() => expect(successSpy.mock.calls.map(([text]) => text)).toEqual([
    i18n.t("panels:settings.skills.press.install.finished", { names: "agent-browser" }),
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

test("a row says the same beside its name before and after its install, so nothing under it moves", async () => {
  let payload = skillsPayload({ "agent-browser": { installed: false }, "agent-desktop": { installedAt: NEW }, "alpacawork-betterreport": { installed: false } });
  vi.spyOn(notify, "success").mockImplementation(() => "");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const [name] = (JSON.parse(String(init!.body)) as { names: [SkillName] }).names;
      const job: SkillJob = { id: name, press: "install", finished: true, items: [{ name, state: "done" }] };
      const others = Object.fromEntries(payload.skills.map(skill => [skill.name, skill]));
      payload = skillsPayload({ ...others, [name]: { installed: true, installedAt: NEW } }, job);
      return json({ job });
    }
    return json(payload);
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-desktop"][data-skill-state="current"]')).not.toBeNull());
  const order = () => [...container.querySelectorAll("[data-settings-skill]")].map(row => row.getAttribute("data-settings-skill"));
  const before = order();
  for (const name of ["agent-browser", "alpacawork-betterreport"]) {
    const row = container.querySelector<HTMLElement>(`[data-settings-skill="${name}"]`)!, button = row.querySelector<HTMLElement>("[data-skill-action]")!;
    const words = row.textContent!.replace(button.textContent!, "");
    fireEvent.click(button);
    await waitFor(() => expect(row.getAttribute("data-skill-state")).not.toBe("absent"));
    await waitFor(() => expect(row.textContent!.replace(i18n.t("panels:settings.skills.upToDate"), "")).toBe(words));
  }
  expect(order()).toEqual(before);
});

test("a row keeps how it stood at the press while its update runs", async () => {
  let payload = skillsPayload({ "agent-desktop": { installedAt: NEW } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const { names: [name] } = JSON.parse(String(init!.body)) as { names: [SkillName] };
      const job: SkillJob = { id: "run-1", press: "update", finished: false, items: [{ name, state: "installing" }] };
      // The recorded day is cleared while the files are replaced.
      payload = skillsPayload({ "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: NEW } }, job);
      return json({ job });
    }
    return json(payload);
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-browser"][data-skill-state="behind"]')).not.toBeNull());
  const row = container.querySelector<HTMLElement>('[data-settings-skill="agent-browser"]')!;
  const press = row.querySelector<HTMLElement>("[data-skill-action]")!, words = row.textContent!.replace(press.textContent!, "");
  fireEvent.click(press);
  await waitFor(() => expect(row.getAttribute("data-skill-state")).toBe("undated"), { timeout: 3000 });
  expect(row.textContent!.replace(row.querySelector("[data-skill-working]")!.textContent!, "")).toBe(words);
});

test("trying a failed update again keeps its reason while it runs, and the other presses say what they wait for", async () => {
  const failed: SkillJob = { id: "run-1", press: "update", finished: true, items: [{ name: "agent-browser", state: "failed", reason: "npm" }] };
  let payload = skillsPayload({ "agent-browser": { installedAt: null }, "agent-desktop": { installedAt: OLD } }, failed);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const { names: [name] } = JSON.parse(String(init!.body)) as { names: [SkillName] };
      const job: SkillJob = { id: "run-2", press: "update", finished: false, items: [{ name, state: "installing" }] };
      payload = { ...payload, job };
      return json({ job });
    }
    return json(payload);
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-desktop"][data-skill-state="behind"]')).not.toBeNull());
  const row = container.querySelector<HTMLElement>('[data-settings-skill="agent-browser"]')!;
  const retry = row.querySelector<HTMLElement>("[data-skill-action]")!, words = row.textContent!.replace(retry.textContent!, "");
  expect(words).toContain(i18n.t("panels:settings.skills.updateReason.npm"));
  const other = container.querySelector<HTMLElement>('[data-settings-skill="agent-desktop"] [data-skill-action]')!;
  other.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(row.querySelector("[data-skill-working]")).not.toBeNull());
  expect(row.textContent!.replace(row.querySelector("[data-skill-working]")!.textContent!, "")).toBe(words);
  expect(other.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(other);
  fireEvent.click(other);
  expect(await screen.findByText(i18n.t("panels:settings.skills.busy"))).toBeTruthy();
  // The reason took the focus; closing it gives it back.
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText(i18n.t("panels:settings.skills.busy"))).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(other));
});

test("a press that did not reach the server stays told on its row while another skill is pressed", async () => {
  let payload = skillsPayload({ "agent-browser": { installedAt: OLD }, "agent-desktop": { installed: false, installedAt: null } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const { names: [name] } = JSON.parse(String(init!.body)) as { names: [SkillName] };
      if (name === "agent-browser") return json({ error: { code: "unavailable", message: "Server offline" } }, 503);
      const job: SkillJob = { id: "run-1", press: "install", finished: true, items: [{ name, state: "done" }] };
      payload = skillsPayload({ "agent-desktop": { installedAt: NEW } }, job);
      return json({ job });
    }
    return json(payload);
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-browser"][data-skill-state="behind"]')).not.toBeNull());
  const press = (name: SkillName) => fireEvent.click(container.querySelector(`[data-settings-skill="${name}"] [data-skill-action]`)!);
  const missed = () => container.querySelector('[data-settings-skill="agent-browser"]')!.textContent!.includes(i18n.t("panels:settings.skills.press.update.notStarted"));
  press("agent-browser");
  await waitFor(() => expect(missed()).toBe(true));
  press("agent-desktop");
  expect(missed()).toBe(true);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-desktop"][data-skill-state="current"]')).not.toBeNull());
  expect(missed()).toBe(true);
  // Its answer was lost, not the update: read again, the row offers nothing to press.
  payload = skillsPayload({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: NEW } }, payload.job);
  await act(() => queryClient.invalidateQueries({ queryKey: ["skills"] }));
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-browser"][data-skill-state="current"]')).not.toBeNull());
  expect(missed()).toBe(false);
});

test("a failure seen here ends when the skill is updated from another screen", async () => {
  let payload = skillsPayload({ "agent-browser": { installedAt: OLD }, "agent-desktop": { installedAt: NEW } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      const job: SkillJob = { id: "here", press: "update", finished: true, items: [{ name: "agent-browser", state: "failed", reason: "npm" }] };
      payload = skillsPayload({ "agent-browser": { installedAt: null, failed: { press: "update", reason: "npm" } }, "agent-desktop": { installedAt: NEW } }, job);
      return json({ job });
    }
    return json(payload);
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const row = () => container.querySelector<HTMLElement>('[data-settings-skill="agent-browser"]')!;
  await waitFor(() => expect(row()?.dataset.skillState).toBe("behind"));
  fireEvent.click(row().querySelector("[data-skill-action]")!);
  await waitFor(() => expect(row().textContent).toContain(i18n.t("panels:settings.skills.updateReason.npm")));
  payload = skillsPayload({ "agent-browser": { installedAt: NEW }, "agent-desktop": { installedAt: NEW } },
    { id: "elsewhere", press: "update", finished: true, items: [{ name: "agent-browser", state: "done" }] });
  await act(() => queryClient.invalidateQueries({ queryKey: ["skills"] }));
  await waitFor(() => expect(row().dataset.skillState).toBe("current"));
  expect(row().textContent).not.toContain(i18n.t("panels:settings.skills.updateReason.npm"));
  expect(row().querySelector("[data-skill-action]")).toBeNull();
});

test("looks again on request where the latest version could not be read", async () => {
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(reads++ ? latestPayload : { skills: latestPayload.skills.map(skill => ({ ...skill, latestAt: null })) });
    return json(skillsPayload({ "agent-desktop": { installedAt: NEW } }));
  });
  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  const [first] = await screen.findAllByRole("button", { name: i18n.t("panels:settings.skills.recheck") });
  fireEvent.click(first!);
  await waitFor(() => expect(container.querySelector('[data-settings-skill="agent-browser"][data-skill-state="behind"]')).not.toBeNull());
  expect(screen.queryByRole("button", { name: i18n.t("panels:settings.skills.recheck") })).toBeNull();
});

test("removes an installed skill from its details, only once confirmed, a removal tried again included", async () => {
  const posted: unknown[] = [];
  vi.spyOn(notify, "success").mockImplementation(() => "");
  let payload = skillsPayload();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/skills/latest")) return json(latestPayload);
    if (url.endsWith("/api/skills/install")) {
      posted.push(JSON.parse(String(init!.body)));
      const done = posted.length > 1;
      const job: SkillJob = { id: `remove-${posted.length}`, press: "remove", finished: true,
        items: [{ name: "alpacawork-betterquality", ...done ? { state: "done" } : { state: "failed", reason: "folder_in_use" } }] };
      payload = skillsPayload({ "alpacawork-betterquality": done ? { installed: false } : {} }, job);
      return json({ job });
    }
    if (url.endsWith("/api/skills")) return json(payload);
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container } = render(<TestWorkspace><SkillsSettingsTab /></TestWorkspace>);
  await waitFor(() => expect(container.querySelector("[data-settings-skill]")).not.toBeNull());
  const row = container.querySelector<HTMLElement>('[data-settings-skill="alpacawork-betterquality"]')!;
  fireEvent.click(row.querySelector("button[aria-expanded]")!);
  const remove = () => row.querySelector<HTMLElement>("[data-skill-remove]");
  fireEvent.click(await waitFor(() => { expect(remove()).toBeTruthy(); return remove()!; }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("/home/user/.agents/skills/alpacawork-betterquality");
  expect(posted).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: i18n.t("panels:settings.skills.replace.remove.confirm") }));
  const asked = { press: "remove", names: ["alpacawork-betterquality"] };
  await waitFor(() => expect(posted).toEqual([asked]));
  fireEvent.click(await within(row).findByRole("button", { name: i18n.t("panels:settings.skills.retry") }));
  const again = await screen.findByRole("dialog");
  expect(posted).toEqual([asked]);
  fireEvent.click(within(again).getByRole("button", { name: i18n.t("panels:settings.skills.replace.remove.confirm") }));
  await waitFor(() => expect(posted).toEqual([asked, asked]));
  await waitFor(() => expect(remove()).toBeNull());
});
