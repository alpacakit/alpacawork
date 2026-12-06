import { useRef, useState } from "react";
import { AgentMark } from "@/components/ui/agent-mark";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { isLimitSpent, isLimitWindowCurrent, type AgentLimits, type AgentLimitsResponse, type LimitWindow } from "@alpacawork/contract/agent-limits";
import { Button, HEAD_MARK, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useRefreshAgentLimits } from "@/data/queries";
import { notify } from "@/lib/notify";
import { Popup } from "@/components/ui/popup";
import { useFrameSelector } from "@/data/workspace-store";
import { resources } from "@/data/resources";
import { barLimit, barLimits, type BarLimit, besideModelWindow, limitsReadAt, limitTone, readWords, resetWords, stackPlaces, staleWords, stoppedWords, windowLabel } from "@/domain/limits";
import { AGENT_NAMES } from "@/domain/agent-names";
import { useNow } from "@/state/clock";
import { openSettings } from "@/state/dialog-store";
import { cn } from "@/lib/utils";
import { TONE_FILL, TONE_TEXT, UsageRing, percentText } from "@/components/ui/usage-ring";

/* Hallmark · component: plan limits in the bar · genre: modern-minimal · theme: the app's own tokens (working, warn, error, line) */

/** A rounded label must not show 100% while the provider still reports room. */
const limitPercentText = (value: number) => percentText(isLimitSpent(value) ? 100 : Math.min(value, 99));

const LIMIT_COLUMNS = "grid grid-cols-[minmax(0,1.15fr)_minmax(0,1.35fr)_minmax(0,1.05fr)] items-center gap-x-4 narrow:grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] narrow:gap-x-3";
const LIMIT_USAGE = "grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-x-2";

/** Align usage and the reset across agents. On a phone, place the reset beneath the metric line so spacing stays uniform. */
function WindowRow({ window, now, scoped, shown }: { window: LimitWindow; now: number; scoped: boolean; shown: boolean }) {
  const { t, i18n } = useTranslation("chrome");
  const current = isLimitWindowCurrent(window, now);
  const tone = current ? limitTone(window.usedPercent) : "normal";
  const reset = current ? resetWords(window.resetsAt, now, i18n.language, t) : null;
  const compactReset = current ? resetWords(window.resetsAt, now, i18n.language, t, true) : null;
  const width = Math.min(100, window.usedPercent);
  return <li data-limit-window={window.kind} data-limit-shown={shown || undefined} className="flex flex-col gap-1">
    <div className={cn(LIMIT_COLUMNS, "min-h-4")}>
      <span className={cn("relative cap-box wrap-anywhere", shown && "font-semibold")}>
        {shown && <span aria-hidden className={cn("absolute top-1/2 -left-2 h-3.5 w-0.5 -translate-y-1/2 rounded-full", TONE_FILL[tone])} />}
        {windowLabel(window, t, scoped)}</span>
      <div className={LIMIT_USAGE}>
        <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
          {current && width > 0 && <span className={cn("block h-full min-w-1.5 rounded-full", TONE_FILL[tone])} style={{ width: `${width}%` }} />}
        </span>
        <span className={cn("text-right font-medium tabular-nums cap-box", current ? TONE_TEXT[tone] : "text-soft")}>
          {current ? limitPercentText(window.usedPercent) : "—"}</span>
      </div>
      <span className="cap-box text-right text-xs text-muted tabular-nums narrow:hidden">
        {compactReset && <>
          <span aria-hidden>{compactReset}</span>
          <span className="sr-only">{reset}</span>
        </>}
      </span>
    </div>
    {current
      ? reset && <p className="m-0 hidden text-xs text-muted narrow:block">{reset}</p>
      : <p className="m-0 text-xs text-muted">{t("limits.reset.done")}</p>}
  </li>;
}

/**
 * Where an agent stands in the stack tasks run on, in the words of the settings that set it: "Primary (opus) · Fallback 2
 * (sonnet)", each row with its model, as one agent can stand in more than one row; or that the stack does not list it.
 */
function placeWords(agent: AgentLimits, stack: AgentLimitsResponse["stack"], t: (key: string, options?: Record<string, unknown>) => string): string {
  const places = stackPlaces(agent.adapter, stack);
  if (places.length === 0) return t("limits.place.notListed", { title: t("panels:agentSettings.aiStack.title") });
  return places.map(({ at, model }) => {
    const role = at === 0 ? t("panels:agentSettings.aiStack.first") : t("panels:agentSettings.aiStack.fallback", { n: at });
    return model ? t("limits.place.model", { role, model }) : role;
  }).join(" · ");
}

/** An agent's windows under its name and its place in the stack; one with none to show says why under its heading,
 *  and one whose latest read failed says from when its windows are. */
function AgentBlock({ agent, stack, now, shown }: { agent: AgentLimits; stack: AgentLimitsResponse["stack"]; now: number; shown: LimitWindow | null }) {
  const { t, i18n } = useTranslation("chrome");
  const name = AGENT_NAMES[agent.adapter].short;
  const note = agent.state === "unsupported" ? t("limits.unsupported") : agent.state === "unavailable" ? t("limits.unavailable")
    : agent.windows.length === 0 ? t("limits.none") : null;
  const places = placeWords(agent, stack, t);
  return <section data-limit-agent={agent.adapter} aria-label={name}
    className="flex flex-col gap-2 border-t border-rule py-3 first:border-t-0 last:pb-0.5 narrow:gap-3 narrow:py-3.5 narrow:first:border-t narrow:first:border-line narrow:last:pb-0">
    <div className={cn("grid items-center gap-x-2.5 gap-y-1 narrow:grid-cols-[auto_minmax(0,1fr)]",
      agent.account ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)]")}>
      <h3 className="m-0 flex items-center gap-2 text-sm font-semibold">
        <span className="grid size-5 flex-none place-items-center"><AgentMark name={agent.adapter} kind={agent.adapter} roomy /></span>
        <span className="cap-box">{name}</span></h3>
      <span data-limit-place className="min-w-0 cap-truncate text-xs text-muted narrow:order-3 narrow:col-span-full narrow:overflow-visible narrow:whitespace-normal narrow:wrap-anywhere" title={places}>{places}</span>
      {agent.account && <span data-limit-account className="min-w-0 max-w-44 justify-self-end pl-1.5 cap-truncate text-xs text-soft narrow:max-w-full narrow:pl-0" title={agent.account}>{agent.account}</span>}
    </div>
    {note && <p className="m-0 text-xs text-muted">{note}</p>}
    {/* The latest read failed: the windows are the older ones, and say from when. */}
    {agent.failedAt && agent.observedAt && <p data-limit-stale className="m-0 text-xs text-warn">{staleWords(agent.observedAt, now, i18n.language, t)}</p>}
    {!note && <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm narrow:gap-2.5">{agent.windows.map((window, at) =>
      <WindowRow key={at} window={window} now={now} scoped={besideModelWindow(window, agent.windows)} shown={window === shown} />)}</ul>}
  </section>;
}

/** The bar's words for a screen reader (and its tooltip): what the ring and the name say, with the window and the percent. */
function barWords(shown: BarLimit, name: string, now: number, locale: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (shown.kind === "stopped") return t("limits.barStopped", { agent: name, state: stoppedWords(shown.window, now, locale, t) });
  if (shown.kind === "limited") return t("limits.barLabel", { agent: name, window: windowLabel(shown.window, t), percent: limitPercentText(shown.window.usedPercent) });
  return t(shown.kind === "reset" ? "limits.barReset" : shown.kind === "unknown" ? "limits.barUnknown" : "limits.barUnlimited", { agent: name });
}

/**
 * One agent in the bar: its mark, then a ring as full as the window that holds it, as the menu reads (the name, then its
 * bars). One nothing holds has the ring of no limit (four arcs); one whose limits are unknown, a dash in the ring's place,
 * as an empty ring would read as 0%. A stopped agent's ring is faded, since a spent ring and one past 80% share a colour.
 */
function BarAgent({ limit }: { limit: BarLimit }) {
  const percent = "window" in limit ? limit.window.usedPercent : 0;
  return <span data-limits-agent={limit.agent.adapter} data-limit-kind={limit.kind} className="flex flex-none items-center gap-1">
    <AgentMark name={limit.agent.adapter} kind={limit.agent.adapter} />
    {limit.kind === "unknown" ? <span className="w-4 text-center text-sm text-muted">—</span>
      : <span className={cn("grid", limit.kind === "stopped" && "opacity-50")}><UsageRing percent={percent} tone={limitTone(percent)} open={limit.kind === "unlimited"} /></span>}
  </span>;
}

/**
 * The bar's plan limits: up to two agents tasks run on (`barLimits`), each as a ring and its mark, with no names: the
 * marks say whose they are. While every agent is stopped, it shows only the one that works again first, and until when,
 * so the time reads as that agent's. The windows, percents and reset times are in the label and the menu.
 * A press opens every agent's windows with when each resets and the account each is signed in as. Nothing shows until
 * some agent's limits are known.
 */
export function LimitsMenu() {
  const { t, i18n } = useTranslation("chrome");
  // The bar is drawn before the first index: the limits are read once it names the workspace.
  const root = useFrameSelector(data => data?.info.root ?? null);
  const limits = useQuery({ ...resources.agentLimits(root ?? ""), enabled: !!root });
  // A refresh asks every agent again now: no model is called, so it costs no tokens, only a second or two.
  const { refresh, refreshing } = useRefreshAgentLimits();
  useNow();
  const now = Date.now();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const agents = limits.data?.agents ?? [];
  const shown = limits.data ? barLimit(limits.data, now) : null;
  if (!shown || !limits.data) return null;
  // The menu marks the window the bar's agent of now shows, so its figure is found there.
  const shownWindow = "window" in shown ? shown.window : null;
  const stopped = shown.kind === "stopped" ? shown.window : null;
  const bar = stopped ? [shown] : barLimits(limits.data, now);
  const label = bar.map(limit => barWords(limit, AGENT_NAMES[limit.agent.adapter].short, now, i18n.language, t)).join("\n");
  const stackLabel = t("limits.openStack", { title: t("panels:agentSettings.aiStack.title") });
  const read = readWords(limitsReadAt(agents), now, t);
  const status = refreshing ? t("limits.refreshing") : read;
  return <>
    <Button ref={trigger} variant="ghost" size="bar" data-limits-trigger
      aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(value => !value)}
      className={cn("w-auto min-w-0 gap-4 px-2 narrow:w-auto narrow:min-w-9", stopped && "pr-3")}>
      {/* Words end flush with their box, while a mark or a ring has air inside its own: a button ending in the time keeps
          a wider right edge, so the time does not sit against it. */}
      {bar.map(limit => <BarAgent key={limit.agent.adapter} limit={limit} />)}
      {stopped && <>
        <span className="hidden text-sm whitespace-nowrap text-error @min-[60rem]:inline">{stoppedWords(stopped, now, i18n.language, t)}</span>
        <span className="text-sm whitespace-nowrap text-error @min-[60rem]:hidden">{stoppedWords(stopped, now, i18n.language, t, true)}</span>
      </>}
    </Button>
    {/* The heading's line is as high as its button, so the box is shorter over it: the title stands as far from the top
        edge as from the side. The button's box is wider than its mark, so it is pulled out to end the mark where the
        percents under it end (a phone's sheet closes with × beside it, and keeps it in). */}
    {open && <Popup open onOpenChange={setOpen} label={t("limits.title")} align="end" className="w-lg p-4 pt-3" anchorRef={trigger}
      heading={<span className="flex min-w-0 items-center gap-2">
        {/* One line at every width and in every language: the title and the buttons keep their room, and when the read
            time has too little it is cut (whole in its tooltip and to a screen reader), so a refresh never moves the height. */}
        <span className="flex-none whitespace-nowrap">{t("limits.title")}</span>
        <span aria-live="polite" title={status ?? undefined}
          className="min-w-0 flex-1 truncate text-right text-xs font-normal text-muted">{status}</span>
        <span className={cn("flex flex-none items-center", HEAD_MARK_GAP)}>
          <Button variant="ghost" size="icon" data-limits-refresh aria-label={t("limits.refresh")} title={t("limits.refresh")}
            disabled={refreshing} onClick={() => void refresh().catch(error =>
              notify.failure(error, { about: "limits", text: t("limits.refreshFailed"), from: trigger.current }))} className={cn(HEAD_MARK, "text-muted hover:text-ink")}>
            <Icon name="reload" className={cn("size-3.5", refreshing && "animate-spin")} /></Button>
          {/* The order that decides the agent the bar shows is set in the settings: the gear opens them onto it. */}
          <Button variant="ghost" size="icon" data-limits-settings aria-label={stackLabel} title={stackLabel}
            onClick={() => { setOpen(false); openSettings("ai", "tasksAi"); }} className={cn(HEAD_MARK, "-mr-2 text-muted hover:text-ink narrow:mr-1")}>
            <Icon name="settings" className="size-3.5" /></Button>
        </span></span>}>
      <div data-limits-menu lang={i18n.language}>
        <div aria-hidden className={cn(LIMIT_COLUMNS, "border-b border-line pb-2 text-xs text-soft narrow:hidden")}>
          <span>{t("limits.columns.window")}</span>
          <span>{t("limits.columns.usage")}</span>
          <span className="text-right">{t("limits.columns.reset")}</span>
        </div>
        {agents.map(agent => <AgentBlock key={agent.adapter} agent={agent} stack={limits.data!.stack} now={now}
          shown={agent.adapter === shown.agent.adapter ? shownWindow : null} />)}
      </div>
    </Popup>}
  </>;
}
