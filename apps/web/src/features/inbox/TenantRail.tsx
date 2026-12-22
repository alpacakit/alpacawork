import { useDeviceValue } from "@/lib/device-storage";
import { railPin } from "./preferences";
import { memo, useEffect, useRef, useState } from "react";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { useInputKind } from "@/state/input-mode";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Bar } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProjectTile } from "@/components/ui/project-tile";
import { usePresenceActivity } from "@/data/presence";
import { useProjectMarks } from "@/data/project-marks";
import { useAllProjectCounts, useProjects } from "@/data/queries";
import { useUnreadWaiting, useUnreadWaitingElsewhere } from "@/features/inbox/use-unread-waiting";
import { HowItWorksPopup, useHowItWorksShown } from "@/features/chrome/HowItWorks";
import { PresenceGlyph, usePresenceControls } from "@/features/chrome/PresenceMenu";
import { commandKey } from "@/features/chrome/shortcut-label";
import { focusSearchInput, isListSearchOpen, openSearchAndFocus } from "@/features/chrome/search-ref";
import { countUse } from "@/features/telemetry/count";
import { UpdateMark, useGearLabel, useOpenSettingsFromGear } from "@/features/update/UpdateView";
import { projectDialogSurface, settingsDialogSurface } from "@/features/panels/lazy";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useSettingsFaceKind } from "@/features/panels/settings-face";
import { useDialogStore } from "@/state/dialog-store";
import { faceOf, useViewStore } from "@/state/view-store";
import { PinIcon } from "./ui/pin-icon";
import { inboxTip } from "./ui/tooltip";

/**
 * Far-left tenant rail:
 * - Top: project tiles to switch projects in one click, then "+", which opens the project-name menu's "new project".
 *   Managing a project stays in that menu.
 * - Bottom: low-priority search (paired with ⌘K), the pin, then settings & notification status trigger opening a unified
 *   popover anchored to the rail.
 *
 * Pinned, it stands beside the list. Unpinned (the start), only the window's start edge is its own: the rail comes out
 * over the list while the pointer rests on that edge or on the rail, while the keyboard's focus is in its body, while the
 * handle has opened it and while its menu is open, and the list and the conversation keep its width. This component is
 * the one place that decides whether the rail is out: it owns the hover rest and exit timing, reads the app's current
 * input kind and folds every reason into one `open`. CSS only draws the `data-inbox-rail-open` it writes, and the
 * handle's expanded state, Escape and focus return read the same value.
 */
const RAIL_REST_IN_MS = 120;
const RAIL_REST_OUT_MS = 300;
/** Mirrors `--inbox-dur-panel-out`: a pointer returning during the slide reverses it without a fresh rest. */
const RAIL_SLIDE_OUT_MS = 120;
type HoverPhase = "idle" | "waiting" | "open" | "resting" | "leaving";
const reducedMotion = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const TenantRail = memo(function TenantRail() {
  const { t } = useTranslation("ui");
  const { t: tc } = useTranslation("chrome");
  const projects = useProjects();
  const currentProject = useViewStore((state) => state.project);
  const creating = useSettingsFaceKind() === "create";
  const marks = useProjectMarks();
  const allCounts = useAllProjectCounts();
  const pinned = useDeviceValue(railPin);
  const input = useInputKind();
  const [held, setHeld] = useState(false);
  const [focusInBody, setFocusInBody] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverPhase, setHoverPhase] = useState<HoverPhase>("idle");
  const hover = useRef({ phase: "idle" as HoverPhase, timer: 0 });
  const navRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const keyboardInBody = input === "keyboard" && focusInBody;
  const direct = pinned || held || keyboardInBody || menuOpen;
  const hoverOut = hoverPhase === "open" || hoverPhase === "resting";
  const open = direct || hoverOut;

  const applyHover = (phase: HoverPhase) => {
    hover.current.phase = phase;
    setHoverPhase(phase);
  };
  const cancelHoverTimer = () => {
    if (!hover.current.timer) return;
    window.clearTimeout(hover.current.timer);
    hover.current.timer = 0;
  };
  function scheduleHover(ms: number, from: HoverPhase, to: HoverPhase) {
    cancelHoverTimer();
    hover.current.timer = window.setTimeout(() => {
      hover.current.timer = 0;
      if (hover.current.phase !== from) return;
      applyHover(to);
      if (to === "leaving") scheduleHover(reducedMotion() ? 0 : RAIL_SLIDE_OUT_MS, "leaving", "idle");
    }, ms);
  }
  const enterHover = () => {
    const phase = hover.current.phase;
    if (phase === "open" || phase === "resting") {
      cancelHoverTimer();
      if (phase === "resting") applyHover("open");
      return;
    }
    if (phase === "waiting") return;
    cancelHoverTimer();
    if (phase === "leaving" || direct) {
      applyHover("open");
      return;
    }
    applyHover("waiting");
    scheduleHover(reducedMotion() ? 0 : RAIL_REST_IN_MS, "waiting", "open");
  };
  const leaveHover = () => {
    const phase = hover.current.phase;
    if (phase === "waiting") {
      cancelHoverTimer();
      applyHover("idle");
      return;
    }
    if (phase !== "open") return;
    applyHover("resting");
    scheduleHover(RAIL_REST_OUT_MS, "resting", "leaving");
  };
  const resetHover = () => {
    cancelHoverTimer();
    applyHover("idle");
  };

  useEffect(() => {
    if (pinned) setHeld(false);
  }, [pinned]);
  useEffect(() => () => {
    if (hover.current.timer) window.clearTimeout(hover.current.timer);
  }, []);

  useEffect(() => {
    if (!open || pinned) return;
    const onAway = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || navRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-inbox-popover], [data-how-it-works-card], [data-slot="popover-content"]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && navRef.current?.contains(active)) active.blur();
      setHeld(false);
      setFocusInBody(false);
      resetHover();
    };
    document.addEventListener("pointerdown", onAway, true);
    return () => document.removeEventListener("pointerdown", onAway, true);
  }, [open, pinned]);

  const closeToHandle = () => {
    setHeld(false);
    setFocusInBody(false);
    setMenuOpen(false);
    resetHover();
    handleRef.current?.focus({ preventScroll: true });
  };

  const toggleFromHandle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (open) {
      closeToHandle();
      return;
    }
    setHeld(true);
    if (event.detail > 0) {
      cancelHoverTimer();
      applyHover("open");
    }
    bodyRef.current?.querySelector<HTMLElement>("[data-inbox-rail-projects] button")?.focus({ preventScroll: true });
  };

  useEscapeLayer(open, ESCAPE_LAYER.rail, () => {
    if (!navRef.current?.contains(document.activeElement)) return false;
    if (pinned) return true;
    closeToHandle();
    return true;
  });

  const closeHoverForSearch = () => {
    setHeld(false);
    setFocusInBody(false);
    resetHover();
  };

  const selectProject = (id: string | null) => {
    countUse("project.filter");
    useViewStore.getState().setProject(id);
    setHeld(false);
    setFocusInBody(false);
    document.querySelector<HTMLElement>("[data-inbox-left-head] [data-project-trigger]")?.focus({ preventScroll: true });
  };

  const multi = projects.length > 1;
  /** Another project has unread waiting Tasks: the edge says so while the rail is away. */
  const waitingElsewhere = useUnreadWaitingElsewhere();
  const unread = useUnreadWaiting();

  return (
    <nav
      ref={navRef}
      data-inbox-rail
      data-inbox-rail-open={open ? (direct ? "direct" : "hover") : undefined}
      data-inbox-rail-waiting={waitingElsewhere || undefined}
      aria-label={t("inbox.railLabel")}
      aria-description={waitingElsewhere ? tc("projects.elsewhereUnread") : undefined}
      className="select-none"
      onPointerEnter={enterHover}
      onPointerLeave={leaveHover}
      onFocus={(event) => {
        const target = event.target;
        if (!(target instanceof Node) || !bodyRef.current?.contains(target)) return;
        setFocusInBody(true);
      }}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) {
          setFocusInBody(next instanceof Node && !!bodyRef.current?.contains(next));
          return;
        }
        setHeld(false);
        setFocusInBody(false);
      }}
    >
      <RailHandle buttonRef={handleRef} open={open} onToggle={toggleFromHandle}
        label={tc("projects.menu")}
        description={waitingElsewhere ? tc("projects.elsewhereUnread") : undefined} />
      <div ref={bodyRef} id="inbox-rail-panel" data-inbox-rail-body
        className="flex h-full flex-col items-center">
      {/* Top: workspace / project tiles */}
      <div data-inbox-rail-projects className="flex w-full min-h-0 flex-1 flex-col items-center gap-(--inbox-gutter) overflow-y-auto px-(--inbox-sp-1) [scrollbar-width:none]">
        {multi && (
          <RailTileButton
            active={currentProject === null}
            label={t("inbox.allProjects")}
            unreadCount={unread.all}
            runningCount={allCounts.running}
            onClick={() => selectProject(null)}
            data-rail-project="all"
          >
            <span className="flex size-(--inbox-ctrl-h) items-center justify-center rounded-sm border border-(--inbox-line) bg-(--inbox-sheet) text-ink">
              <Icon name="rows" className="size-(--inbox-sp-4)" />
            </span>
          </RailTileButton>
        )}

        {projects.map((proj) => {
          const mark = marks.get(proj.id);
          const active = multi ? currentProject === proj.id : true;
          return (
            <RailTileButton
              key={proj.id}
              active={active}
              label={`${proj.title} (${proj.id})`}
              unreadCount={unread.projects.get(proj.id) ?? 0}
              runningCount={proj.counts.running}
              onClick={() => selectProject(multi ? proj.id : null)}
              data-rail-project={proj.id}
            >
              <ProjectTile
                name={mark?.name ?? proj.title}
                color={mark?.color ?? proj.color}
                size={32}
                className="rounded-sm"
              />
            </RailTileButton>
          );
        })}

        <button
          type="button"
          data-inbox-rail-add
          aria-pressed={creating}
          aria-label={tc("projects.new")}
          {...preloadOnIntent(projectDialogSurface)}
          onClick={() => useDialogStore.getState().openProject()}
          className="flex size-(--inbox-ctrl-h) flex-none cursor-pointer items-center justify-center text-muted"
          {...inboxTip(tc("projects.new"), "right")}
        >
          <Icon name="plus" className="size-(--inbox-sp-4)" />
        </button>
      </div>

      {/* Bottom: low-priority utilities (Search, Pin, and Settings + Notification presence) */}
      <div data-inbox-rail-foot className="mt-auto flex flex-none flex-col items-center gap-(--inbox-sp-1) pt-(--inbox-sp-2)">
        <RailSearch onOpen={closeHoverForSearch} />
        <RailPin />
        <RailSettingsControl onHoldChange={setMenuOpen} />
      </div>
      </div>
    </nav>
  );
});

/** The pull tab at the window's start edge: its chevron says the rail opens from here, and a small purple dot stands
 * directly above it on the same axis while another project has unread waiting Tasks. It is the rail's button too:
 * pressing it opens the rail at its first project; left while open it gives way to the rail body. */
function RailHandle({ buttonRef, open, onToggle, label, description }: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
  label: string;
  description?: string;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-inbox-rail-handle
      className="focus-inset"
      aria-label={label}
      aria-description={description}
      aria-expanded={open}
      aria-controls="inbox-rail-panel"
      tabIndex={open ? -1 : 0}
      onClick={onToggle}
    >
      <Icon name="right" />
    </button>
  );
}

/** Placeholder rail rendered before the first snapshot so pinned and hover modes reserve the exact track. */
export const TenantRailSkeleton = memo(function TenantRailSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-inbox-rail
      data-inbox-rail-skeleton
      className="animate-placeholder select-none"
    >
      <span data-inbox-rail-handle aria-hidden="true">
        <Icon name="right" />
      </span>
      <div data-inbox-rail-body className="flex h-full flex-col items-center">
        <div data-inbox-rail-projects className="flex w-full min-h-0 flex-1 flex-col items-center gap-(--inbox-gutter) overflow-hidden px-(--inbox-sp-1)">
          {[0, 1, 2].map((index) => (
            <div key={index} className="relative flex w-full items-center justify-center">
              <Bar className="size-(--inbox-ctrl-h) rounded-sm" />
            </div>
          ))}
          <div className="flex size-(--inbox-ctrl-h) flex-none items-center justify-center">
            <Bar className="size-(--inbox-sp-4) rounded-xs" />
          </div>
        </div>
        <div data-inbox-rail-foot className="mt-auto flex flex-none flex-col items-center gap-(--inbox-sp-1) pt-(--inbox-sp-2)">
          <div className="flex size-(--inbox-ctrl-h) items-center justify-center">
            <Bar className="size-(--inbox-sp-4) rounded-xs" />
          </div>
          <div data-inbox-rail-pin className="flex size-(--inbox-ctrl-h) items-center justify-center">
            <Bar className="size-(--inbox-sp-4) rounded-xs" />
          </div>
          <div className="flex size-(--inbox-ctrl-h) items-center justify-center">
            <Bar className="size-(--inbox-sp-4) rounded-full" />
          </div>
        </div>
      </div>
    </div>
  );
});

/** Low-priority task search trigger tucked into the rail footer beside pin and settings (paired with ⌘K on task views). */
function RailSearch({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation("chrome");
  const active = useViewStore((state) => isListSearchOpen(state, "tasks"));
  const automationsFace = useViewStore((state) => faceOf(state) === "automations");
  const label = t("toolbar.searchLabel");
  const tip = automationsFace ? label : `${label} (${commandKey()}K)`;
  return (
    <button
      type="button"
      data-search-toggle=""
      aria-label={label}
      aria-pressed={active}
      onClick={() => {
        if (active) {
          onOpen();
          focusSearchInput("tasks");
          return;
        }
        countUse("search");
        openSearchAndFocus(onOpen, "tasks");
      }}
      className="flex size-(--inbox-ctrl-h) cursor-pointer items-center justify-center text-muted"
      {...inboxTip(tip, "right")}
    >
      <Icon name="search" className="size-(--inbox-sp-4)" />
    </button>
  );
}

/** Keeps the rail beside the list, or lets it step aside until the pointer reaches the window's edge. */
function RailPin() {
  const { t } = useTranslation("ui");
  const pinned = useDeviceValue(railPin);
  const label = t(pinned ? "inbox.railPin.unpin" : "inbox.railPin.pin");
  return (
    <button
      type="button"
      data-inbox-rail-pin
      aria-label={label}
      aria-pressed={pinned}
      onClick={() => railPin.set(!pinned)}
      className="flex size-(--inbox-ctrl-h) cursor-pointer items-center justify-center text-muted"
      {...inboxTip(label, "right")}
    >
      <PinIcon />
    </button>
  );
}

function RailTileButton({
  active,
  label,
  unreadCount,
  runningCount,
  onClick,
  children,
  ...rest
}: {
  active: boolean;
  label: string;
  unreadCount: number;
  runningCount: number;
  onClick: () => void;
  children: React.ReactNode;
} & Record<`data-${string}`, string>) {
  const { t } = useTranslation("tree");
  const tip = unreadCount > 0 ? `${label} · ${t("home.unreadCount", { count: unreadCount })}` : label;
  const hasUnread = unreadCount > 0;
  return (
    <div className="relative flex w-full items-center justify-center">
      {active && (
        <span
          aria-hidden="true"
          data-inbox-rail-marker
          className="rounded-r-full bg-ink"
        />
      )}
      <button
        type="button"
        {...rest}
        aria-label={label}
        aria-description={hasUnread ? t("home.unreadCount", { count: unreadCount }) : runningCount > 0 ? t("home.running") : undefined}
        aria-pressed={active}
        onClick={onClick}
        className="relative flex size-(--inbox-ctrl-h) cursor-pointer items-center justify-center"
        {...inboxTip(tip, "right")}
      >
        {children}
        {hasUnread && (
          <span
            aria-hidden="true"
            data-inbox-rail-dot="unread"
            className="rounded-full bg-(--inbox-unread-badge)"
          />
        )}
        {!active && !hasUnread && runningCount > 0 && (
          <span
            aria-hidden="true"
            data-inbox-rail-dot="running"
            className="rounded-full bg-working"
          />
        )}
      </button>
    </div>
  );
}

/**
 * Settings trigger pinned to the bottom of the tenant rail.
 * Shows the live notification presence badge on the rail icon itself and opens a clean
 * single-level popover with notification on/off controls, How it works, project settings, and All settings.
 */
export function RailSettingsControl({ onHoldChange }: { onHoldChange?: (held: boolean) => void } = {}) {
  const { t } = useTranslation("ui");
  const { t: tc } = useTranslation("chrome");
  const [open, setOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const openingHow = useRef(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    onHoldChange?.(open || howOpen || openingHow.current);
  }, [open, howOpen, onHoldChange]);
  useEffect(() => () => onHoldChange?.(false), [onHoldChange]);

  const present = usePresenceActivity();
  const { presence, short, title, busy, pauses, mute, resume, here, away } =
    usePresenceControls({ open, anchorRef, present, onClose: () => setOpen(false) });
  const openSettings = useOpenSettingsFromGear();
  const gear = useGearLabel();
  const settingsShown = useSettingsFaceKind() === "settings";
  const howShown = useHowItWorksShown();
  const projects = useProjects();
  const currentProject = useViewStore((state) => state.project);

  const presenceDot =
    presence.state === "present"
      ? "bg-done"
      : presence.state === "muted"
        ? "bg-muted"
        : "border border-muted bg-(--inbox-ground)";

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            ref={anchorRef}
            type="button"
            data-inbox-settings
            aria-current={settingsShown ? "page" : undefined}
            data-guide-part="settings"
            aria-label={`${gear} (${title})`}
            aria-expanded={open}
            className="relative flex size-(--inbox-ctrl-h) cursor-pointer items-center justify-center text-muted"
            {...inboxTip(`${gear} · ${short}`, "right")}
          >
            <span className="relative inline-flex"><Icon name="settings" className="size-(--inbox-sp-4)" /><UpdateMark /></span>
            <span
              aria-hidden="true"
              data-inbox-presence-dot={presence.state}
              className={cn(
                "rounded-full",
                presenceDot,
              )}
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="end"
          sideOffset={10}
          data-inbox-popover
          aria-label={tc("presence.menuLabel")}
          onCloseAutoFocus={event => {
            if (!openingHow.current) return;
            openingHow.current = false;
            event.preventDefault();
            // Let the next popup remember the gear as its opener after this menu has left.
            anchorRef.current?.focus({ preventScroll: true });
            setHowOpen(true);
          }}
          className="w-(--inbox-pop-w) p-(--inbox-sp-1) text-(length:--inbox-fs-body)/[var(--inbox-lh-body)]"
        >
          {/* Notification status & quick controls */}
          <div className="px-(--inbox-sp-2) py-(--inbox-sp-1)">
            <div className="flex items-center justify-between gap-(--inbox-sp-2)">
              {presence.state !== "muted" &&
                <span className="text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] font-medium text-soft">{t("inbox.notifySection")}</span>}
              <span className="inline-flex items-center gap-(--inbox-sp-1) text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)] font-medium text-ink">
                <PresenceGlyph state={presence.state} className="size-(--inbox-list-icon) text-muted" />
                <span>{presence.state === "muted" ? title : short}</span>
              </span>
            </div>
          </div>

          <div role="group" aria-label={t("inbox.notifySection")} className="flex flex-col gap-(--inbox-sp-0)">
            {presence.state === "muted" ? (
              <MenuItem
                disabled={busy}
                icon={<PresenceGlyph state="present" className="size-(--inbox-sp-4) text-muted" />}
                label={tc("presence.resume")}
                onClick={resume}
              />
            ) : (
              <>
                <MenuItem
                  disabled={busy}
                  active={presence.state === "present"}
                  icon={<PresenceGlyph state="present" className="size-(--inbox-sp-4) text-muted" />}
                  label={tc("presence.present")}
                  hint={tc("presence.notSent")}
                  onClick={here}
                />
                <MenuItem
                  disabled={busy}
                  active={presence.state === "away"}
                  icon={<PresenceGlyph state="away" className="size-(--inbox-sp-4) text-muted" />}
                  label={tc("presence.away")}
                  hint={tc("presence.sentImmediately")}
                  onClick={away}
                />
              </>
            )}
            {pauses.map(({ id, label }, index) => (
              <MenuItem key={id} disabled={busy} label={label}
                icon={index === 0 ? <PresenceGlyph state="muted" className="size-(--inbox-sp-4) text-muted" /> : <span className="size-(--inbox-sp-4)" />}
                onClick={() => void mute(id)} />
            ))}
          </div>

          <div className="my-(--inbox-sp-1) h-(--inbox-hair) bg-(--inbox-line)" />

          {/* Workspace & app settings */}
          <div className="flex flex-col gap-(--inbox-sp-0)">
            <MenuItem
              icon={<Icon name="settings" className="size-(--inbox-sp-4) text-muted" />}
              label={t("inbox.notifySettings")}
              intent={preloadOnIntent(settingsDialogSurface)}
              onClick={() => {
                setOpen(false);
                useDialogStore.getState().open("settings", { tab: "notifications", focus: "notifications" });
              }}
            />
            {projects.length > 0 && (
              <MenuItem
                icon={<Icon name="folder" className="size-(--inbox-sp-4) text-muted" />}
                label={t("inbox.projectSettings")}
                intent={preloadOnIntent(projectDialogSurface)}
                onClick={() => {
                  setOpen(false);
                  const targetId = currentProject ?? (projects.length === 1 ? projects[0]!.id : null);
                  useDialogStore.getState().openProject(targetId);
                }}
              />
            )}
            {howShown && (
              <MenuItem
                icon={<Icon name="info" className="size-(--inbox-sp-4) text-muted" />}
                label={t("inbox.howItWorks")}
                onClick={() => {
                  openingHow.current = true;
                  setOpen(false);
                }}
              />
            )}
            <MenuItem
              icon={<Icon name="settings" className="size-(--inbox-sp-4) text-muted" />}
              label={t("inbox.allSettings")}
              intent={preloadOnIntent(settingsDialogSurface)}
              onClick={() => {
                setOpen(false);
                openSettings();
              }}
            />
          </div>
        </PopoverContent>
      </Popover>

      {howOpen && <HowItWorksPopup anchorRef={anchorRef} align="start" onClose={() => setHowOpen(false)} />}
    </>
  );
}

function MenuItem({
  icon,
  label,
  hint,
  active,
  disabled,
  intent,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  active?: boolean;
  disabled?: boolean;
  intent?: ReturnType<typeof preloadOnIntent>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      {...intent}
      onClick={onClick}
      className={cn(
        "flex h-(--inbox-row-h) w-full cursor-pointer items-center gap-(--inbox-sp-2) rounded-sm px-(--inbox-sp-2) text-left text-(length:--inbox-fs-body)/[var(--inbox-lh-body)] text-ink transition-colors disabled:opacity-50",
        active ? "bg-(--inbox-selected) font-medium" : "hover:bg-hover",
      )}
    >
      <span className="flex flex-none items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className={cn("flex-none text-(length:--inbox-fs-meta)/[var(--inbox-lh-meta)]", active ? "text-muted" : "text-soft")}>{hint}</span>}
      {active && <Icon name="check" className="size-(--inbox-list-icon) flex-none text-ink" />}
    </button>
  );
}
