import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import type { AgentLimits, AgentLimitsResponse, LimitWindow } from "@alpacawork/contract/agent-limits";
import { queryClient } from "../src/data/query-client";
import { resources } from "../src/data/resources";
import { LimitsMenu } from "../src/features/chrome/LimitsMenu";
import { TestWorkspace } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); });
const week = (usedPercent: number, model: string | null = null): LimitWindow =>
  ({ kind: "weekly", minutes: 10_080, model, usedPercent, resetsAt: null });
const agent = (adapter: AgentLimits["adapter"], windows: LimitWindow[]): AgentLimits =>
  ({ adapter, state: "ok", windows, account: null, observedAt: new Date().toISOString(), failedAt: null });

function open(limits: AgentLimitsResponse) {
  queryClient.setQueryData(resources.agentLimits("/fixture").queryKey, limits);
  render(<TestWorkspace><LimitsMenu /></TestWorkspace>);
  const trigger = document.querySelector<HTMLElement>("[data-limits-trigger]")!;
  const bar = trigger.textContent;
  fireEvent.click(trigger);
  return { bar, trigger };
}

test("the bar shows each agent as its mark and ring, without names, and says the windows aloud; the menu marks the window of the agent work goes on with", () => {
  const { bar, trigger } = open({ agents: [agent("claude", [week(100)]), agent("codex", [week(99.99)])],
    stack: [{ adapter: "claude", model: "opus" }, { adapter: "codex", model: null }] });
  expect(bar).not.toMatch(/Claude|Codex/);
  expect([...trigger.querySelectorAll("[data-limits-agent]")].map(slot => slot.getAttribute("data-limits-agent"))).toEqual(["claude", "codex"]);
  expect(trigger.querySelectorAll("[data-limits-agent] [data-usage-ring] [data-agent-mark]")).toHaveLength(2);
  expect(trigger.getAttribute("aria-label")).toMatch(/Claude[\s\S]*Codex.*99%/);
  expect(document.querySelector("[data-limit-agent=codex] [data-limit-window]")?.textContent).toMatch(/99%/);
  expect(document.querySelectorAll("[data-limit-shown]")).toHaveLength(1);
  expect(document.querySelector("[data-limit-shown]")?.closest("[data-limit-agent]")?.getAttribute("data-limit-agent")).toBe("codex");
});

test("with every agent stopped, the bar shows only the one that works again first, with its time; one whose limits are unknown is said so aloud", () => {
  const until = (hours: number): LimitWindow => ({ ...week(100), resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString() });
  const { trigger } = open({ agents: [agent("claude", [until(30)]), agent("codex", [until(3)])],
    stack: [{ adapter: "claude", model: "opus" }, { adapter: "codex", model: null }] });
  expect([...trigger.querySelectorAll("[data-limits-agent]")].map(slot => slot.getAttribute("data-limits-agent"))).toEqual(["codex"]);
  expect(trigger.querySelector("[data-usage-ring] > svg")?.getAttribute("class")).toContain("opacity-50");
  expect(trigger.querySelector("[data-usage-ring] [data-agent-mark]")?.getAttribute("class")).not.toContain("opacity-50");
  expect(trigger.textContent).toMatch(/\d/);
  cleanup(); queryClient.clear();
  const unknown: AgentLimits = { adapter: "codex", state: "unavailable", windows: [], account: null, observedAt: null, failedAt: null };
  const second = open({ agents: [agent("claude", [week(30)]), unknown], stack: [{ adapter: "claude", model: "opus" }, { adapter: "codex", model: null }] });
  expect(second.trigger.getAttribute("aria-label")).toMatch(/Codex.*could not be read/);
});

test("the menu shows the account whole, without the stack's place or model, and drops a reset window's old figure", () => {
  const reset: LimitWindow = { ...week(100), resetsAt: new Date(Date.now() - 60_000).toISOString() };
  const account = "alexander.watanabe@northwind-engineering.example";
  open({ agents: [{ ...agent("claude", [reset]), account }], stack: [{ adapter: "claude", model: "opus" }] });
  const block = (adapter: string) => document.querySelector<HTMLElement>(`[data-limit-agent=${adapter}]`)!;
  expect(block("claude").querySelector("[data-limit-account]")?.textContent).toBe(account);
  expect(block("claude").textContent).not.toMatch(/Primary|opus/);
  expect(block("claude").textContent).not.toMatch(/100%/);
  expect(block("claude").textContent).toMatch(/Reset · new usage has not been read yet/);
});

test("an agent whose latest read failed is unknown in the bar, and the menu says from when its figures are; the read time is the others'", () => {
  const old = new Date(Date.now() - 12 * 60_000);
  const failed: AgentLimits = { ...agent("codex", [week(100)]), observedAt: old.toISOString(), failedAt: new Date().toISOString() };
  const { trigger } = open({ agents: [agent("claude", [week(30)]), failed], stack: [{ adapter: "codex", model: null }, { adapter: "claude", model: "opus" }] });
  expect(trigger.querySelector("[data-limits-agent=codex]")?.getAttribute("data-limit-kind")).toBe("unknown");
  const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(old);
  const stale = document.querySelector("[data-limit-agent=codex] [data-limit-stale]")?.textContent ?? "";
  expect(stale).toMatch(/^Could not refresh; showing values from /);
  expect(stale).toContain(time);
  expect(document.querySelector("[data-limit-agent=claude] [data-limit-stale]")).toBeNull();
  expect(document.querySelector("[aria-live=polite]")?.textContent).toBe("Updated just now");
});
