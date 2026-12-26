import type * as React from "react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { isComposingKey } from "@/components/ui/composing";
import { useAllProjectCounts, useProjects } from "@/data/queries";
import { useUnreadWaiting, useUnreadWaitingElsewhere } from "@/features/inbox/use-unread-waiting";
import { useProjectMarks } from "@/data/project-marks";
import { ProjectTile } from "@/components/ui/project-tile";
import type { WorkspaceInfo } from "@/data/types";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { projectDialogSurface } from "@/features/panels/lazy";
import { usePreloadWhenOpen, preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { menuRow } from "@/components/ui/menu-rows";
import { inboxTip } from "@/features/inbox/ui/tooltip";
import { UpdateMark } from "@/features/update/UpdateView";
import { HEADER_CONTROL_H, HEADER_SPECS } from "./header-layout";
import { moveMenuFocus } from "@/components/ui/menu-move";
import { commandKey } from "./shortcut-label";
import { usePresenceActivity } from "@/data/presence";
import { countUse } from "@/features/telemetry/count";
import { openSearchAndFocus } from "./search-ref";
import { MENU_ACTION_MARK, useMenuUtilities } from "./MenuUtilities";
import type { ProjectHeaderKind, ProjectHeaderStage } from "./project-header-display";

/** The name of what the list shows: the project in view, else every project (the only one's name while there is one). */
export function useViewName(): string | null {
  const { t } = useTranslation("chrome");
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  if (project !== null) return projects.find(({ id }) => id === project)?.title ?? project;
  return projects.length === 1 ? projects[0]!.title : t("projects.all");
}

/** A project's numbers as the index counts them over its tree, nested projects included. */
type ProjectCounts = WorkspaceInfo["projects"][number]["counts"];

const COUNT_MARKS = [["turn", "bg-turn", "text-turn"], ["running", "bg-working", "text-working"]] as const;

/**
 * The numbers that ask for the reader, in the list's colours: orange Your turn (the user's turns not held), blue Working;
 * none when zero.
 */
export function CountMarks({ counts, className }: { counts: ProjectCounts; className?: string }) {
  const { t } = useTranslation("tree");
  return <span className={cn("flex flex-none items-center gap-2 tabular-nums", className)}>
    {COUNT_MARKS.map(([group, mark, tone]) => counts[group] > 0 &&
      <span key={group} data-count={group} title={`${group === "turn" ? t("home.turn") : t("home.running")} ${counts[group]}`} className={cn("flex items-center gap-1", tone)}>
        <i aria-hidden="true" className={cn("size-2 rounded-mark", mark)} /><span className="cap-box">{counts[group]}</span>
      </span>)}
  </span>;
}

/** ⌘0 shows every project, ⌘1–⌘9 the first nine (as the menu lists them). */
export function useProjectShortcuts() {
  const projects = useProjects();
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (isComposingKey(event) || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || !/^[0-9]$/.test(event.key)) return;
      if (projects.length < 2 || useDialogStore.getState().dialog) return;
      const at = Number(event.key);
      if (at > projects.length) return;
      event.preventDefault();
      useViewStore.getState().setProject(at === 0 ? null : projects[at - 1]!.id);
    };
    document.addEventListener("keydown", onKey, { capture: true });
    return () => document.removeEventListener("keydown", onKey, { capture: true });
  }, [projects]);
}

const PROJECT_MENU_SURFACES = [projectDialogSurface] as const;

export interface ProjectHeaderDisplay {
  stage: ProjectHeaderStage;
  label: string | null;
}

/** Shared project header label state read by both `ListHeader` (for layout measurement) and `ProjectMenu`. */
export function useProjectHeaderData() {
  const name = useViewName() ?? "";
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  const marks = useProjectMarks();
  const activeProject = project !== null
    ? projects.find(({ id }) => id === project) ?? null
    : projects.length === 1 ? projects[0]! : null;
  const activeMark = activeProject
    ? (marks.get(activeProject.id) ?? { name: activeProject.title, color: activeProject.color })
    : (project !== null ? marks.get(project) : undefined);
  const kind: ProjectHeaderKind = activeProject || project !== null ? "single" : "all";
  const shortLabel = activeProject?.alias?.trim() || undefined;
  return { name, kind, shortLabel, activeProject, activeMark };
}

/**
 * The header's name is the list's project filter and the way to everything that belongs to no face: pressed, it opens
 * one menu with every project (one nested in another indented under it), Create project, search, notifications and
 * settings. On a computer the menu drops from the name (DesktopMenu); a phone's opens the bar's drawer with the same rows
 * (`onOpen`, BarMenu). The list keeps its form; it shows only the chosen project's tasks, its nested projects' included.
 * While one project is in view, a small purple dot on the menu icon says one outside it has unread waiting Tasks.
 */
export function ProjectMenu({ className, onOpen, menuOpen, triggerRef, display }: {
  className?: string;
  onOpen?: () => void;
  menuOpen?: boolean;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  display?: ProjectHeaderDisplay;
}) {
  const { t } = useTranslation("chrome");
  const { name, kind, activeProject, activeMark } = useProjectHeaderData();
  const [open, setOpen] = useState(false);
  usePreloadWhenOpen(open, PROJECT_MENU_SURFACES);
  // The menu icon carries the dot; the menu assigns unread counts to their projects.
  const elsewhere = useUnreadWaitingElsewhere();
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const resolved: ProjectHeaderDisplay = display ?? { stage: 1, label: name || null };
  const spec = HEADER_SPECS[onOpen ? "phone" : "desktop"];
  const showAllMark = kind === "all" && resolved.stage === 3;
  const markSize = resolved.stage === 3 ? spec.projectTileMarkOnlySize : spec.projectTileSize;
  const fullName = activeProject ? `${activeProject.title} (${activeProject.id})` : name;
  const tip = onOpen ? undefined
    : elsewhere ? `${fullName} · ${t("projects.elsewhereUnread")}`
      : kind === "single" || resolved.label !== name ? fullName : undefined;
  return <>
    <h1 data-project-heading className={cn("relative", className)}>
      <button
        ref={trigger}
        type="button"
        data-project-trigger=""
        data-bar-menu-trigger={onOpen ? "" : undefined}
        data-guide-part="settings"
        data-project-stage={resolved.stage}
        aria-haspopup={onOpen ? "dialog" : "menu"}
        aria-expanded={onOpen ? (menuOpen ?? false) : open}
        aria-label={name || undefined}
        aria-description={elsewhere ? t("projects.elsewhereUnread") : undefined}
        onClick={() => onOpen ? onOpen() : setOpen((value) => !value)}
        className={cn(HEADER_CONTROL_H, "touch-target-y flex max-w-full min-w-0 items-center gap-(--project-gap) rounded-control px-(--header-project-pad) text-left text-ink transition-colors duration-(--motion-fast) ease-out hover:bg-hover aria-expanded:bg-hover")}
        {...inboxTip(tip)}
      >
        <span className="relative me-(--project-menu-sep) inline-flex flex-none items-center justify-center text-muted">
          <Icon name="menu" className="size-(--project-menu-size)" />
          <UpdateMark />
          {elsewhere && (
            // On the icon's upper shoulder, opposite the inbox count's corner; the update mark sharing that shoulder
            // moves it to the lower one, so both stay whole and apart.
            <i data-turn-elsewhere aria-hidden="true"
              className="absolute -top-px -end-0.5 z-1 size-(--project-dot-size) rounded-full bg-changed ring-2 ring-surface [[data-update-mark]~&]:top-auto [[data-update-mark]~&]:-bottom-px" />
          )}
        </span>
        {kind === "single" && activeMark && (
          <ProjectTile name={activeMark.name} color={activeMark.color} size={markSize} />
        )}
        {showAllMark && (
          <span
            aria-hidden="true"
            data-all-projects-mark=""
            style={{ width: markSize, height: markSize }}
            className="inline-flex flex-none items-center justify-center rounded-control border border-line bg-sheet text-ink"
          >
            <Icon name="rows" className={markSize === 24 ? "size-3.5" : "size-3"} />
          </span>
        )}
        {resolved.label !== null && (
          <span dir="auto" className="min-w-0 cap-truncate">{resolved.label}</span>
        )}
      </button>
    </h1>
    {!onOpen && <DesktopMenu open={open} setOpen={setOpen} trigger={trigger} />}
  </>;
}

/** A computer's project menu: the projects, then the same rows a phone's menu ends with. */
function DesktopMenu({ open, setOpen, trigger }: { open: boolean; setOpen: (open: boolean) => void; trigger: React.RefObject<HTMLButtonElement | null> }) {
  const { t } = useTranslation("chrome");
  const present = usePresenceActivity();
  const close = () => setOpen(false);
  const { rows, popups } = useMenuUtilities({ present, triggerRef: trigger, close,
    search: () => { countUse("search"); openSearchAndFocus(close, "tasks"); },
    searchLabel: t("toolbar.searchLabel"), searchKey: `${commandKey()}K` });
  return <>
    {open && <Popup open onOpenChange={setOpen} label={t("projects.menu")} pad="groups" className="w-80" anchorRef={trigger}>
      <div role="menu" aria-label={t("projects.menu")} onKeyDown={moveMenuFocus}>
        <div className="p-1"><ProjectChoices onDone={close} focusBack={trigger} /></div>
        {rows}
      </div>
    </Popup>}
    {popups}
  </>;
}

/**
 * The project menu's rows: every project with its running and unread waiting numbers and its key, the settings of the
 * one in view on its own row, and Create project at the end. The computer's menu and the phone's drawer show these same rows.
 */
export function ProjectChoices({ onDone, focusBack }: { onDone: () => void; focusBack?: React.RefObject<HTMLElement | null> }) {
  const { t } = useTranslation("chrome");
  const { t: tt } = useTranslation("tree");
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  const all = useAllProjectCounts();
  const unread = useUnreadWaiting();
  const marks = useProjectMarks();
  const key = commandKey();
  const multi = projects.length > 1;
  // Projects of one name are told apart by their IDs; any other's ID is in its tooltip.
  const sameName = (id: string, title: string) => projects.some((other) => other.id !== id && other.title === title);
  const choose = (next: string | null) => { onDone(); countUse("project.filter"); useViewStore.getState().setProject(next); };
  // A dialog gives the focus back to what had it: the header's name, not this row that goes with the menu. A phone's menu
  // is a sheet that holds the focus until it has gone, so the dialog opens a frame later.
  const dialog = (id?: string) => {
    onDone();
    requestAnimationFrame(() => { focusBack?.current?.focus({ preventScroll: true }); useDialogStore.getState().openProject(id); });
  };
  const row = (value: string | null, title: string, tile: ReactNode, count: ProjectCounts, waiting: number, shortcut: number, depth = 0) => {
    const current = !multi || project === value;
    const settings = value !== null && current;
    const parts = [
      value === null ? title : sameName(value, title) ? `${title} ${value}` : title,
      ...(count.turn > 0 ? [`${tt("home.turn")} ${count.turn}`] : []),
      ...(count.running > 0 ? [`${tt("home.running")} ${count.running}`] : []),
      ...(waiting > 0 ? [tt("home.unreadCount", { count: waiting })] : []),
    ];
    const rowLabel = parts.join(", ");
    const hasSlot = multi || settings;
    const trailingSlot = "flex w-10 flex-none items-center justify-end";
    const rowBody = <>
      <span className="lead" style={depth ? { marginInlineStart: `${Math.min(depth, 3)}em` } : undefined}>{tile}</span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5" title={value === null ? title : `${title} (${value})`}>
        <span dir="auto" className="min-w-0 truncate">{title}</span>
        {value !== null && sameName(value, title) && <span data-project-id className="flex-none text-xs font-normal text-soft">{" "}{value}</span>}
      </span>
      <span className="flex flex-none items-center gap-2 text-sm font-normal tabular-nums">
        <CountMarks counts={count} />
        {waiting > 0 && <span data-count="unread" title={tt("home.unreadCount", { count: waiting })} className="flex items-center gap-1 text-changed">
          <i aria-hidden="true" className="size-1.5 rounded-full bg-changed" /><span className="cap-box">{waiting}</span></span>}
      </span>
    </>;
    const itemBtn = (trailing?: ReactNode) => (
      <button type="button" role="menuitemradio" aria-checked={current} aria-label={rowLabel} data-project-item={value ?? "all"} onClick={() => choose(multi ? value : null)}
        className={cn(menuRow(false), "min-w-0 flex-1 gap-0 bg-transparent px-0 hover:bg-transparent", current && "font-semibold")}>
        <span className={cn("flex min-w-0 flex-1 items-center gap-2 px-2", hasSlot && "pe-1")}>{rowBody}</span>
        {trailing}
      </button>
    );
    return <div key={value ?? "all"} role="none"
      className={cn("flex items-center rounded-control", hasSlot && "pe-1 narrow:pe-0", current ? "bg-tint" : "hover:bg-hover")}>
      {settings ? <>
        {itemBtn()}
        {/* Fixed trailing slot in normal flow shared by every row so counts never shift when selection changes. */}
        <span className={trailingSlot}>
          <button type="button" role="menuitem" data-project-settings="" aria-label={t("projects.settings", { name: title })} title={t("projects.settings", { name: title })}
            {...preloadOnIntent(projectDialogSurface)} onClick={() => dialog(value)}
            className="flex size-7 items-center justify-center rounded-control text-muted hover:bg-hover hover:text-ink narrow:size-10">
            <Icon name="settings" className="size-3.5" />
          </button>
        </span>
      </> : itemBtn(multi && (
        <span className={trailingSlot}>
          {shortcut <= 9 && <kbd className="pe-1 font-sans text-xs font-normal text-soft narrow:hidden">{`${key}${shortcut}`}</kbd>}
        </span>
      ))}
    </div>;
  };
  // Only the projects scroll: Create project stays in sight under them, however many there are.
  return <div role="group" className="flex min-h-0 flex-col">
    <div className="max-h-[50vh] min-h-0 overflow-y-auto overscroll-contain narrow:max-h-none">
      {multi && row(null, t("projects.all"), <Icon name="rows" className="size-4 text-muted" />, all, unread.all, 0)}
      {projects.map(({ id, title, counts, depth }, at) => row(id, title,
        marks.get(id) && <ProjectTile name={marks.get(id)!.name} color={marks.get(id)!.color} size={16} />, counts, unread.projects.get(id) ?? 0, at + 1, depth))}
    </div>
    <button type="button" role="menuitem" data-project-new="" {...preloadOnIntent(projectDialogSurface)} onClick={() => dialog()}
      className={cn(menuRow(false), "flex-none text-muted")}>
      <span className={MENU_ACTION_MARK}><Icon name="plus" className="size-4" /></span>{t("projects.new")}
    </button>
  </div>;
}
