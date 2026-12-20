import { countUse } from '@/features/telemetry/count';
import type * as React from "react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { isComposingKey } from "@/components/ui/composing";
import { useAllProjectCounts, useProjects } from "@/data/queries";
import { useUnreadWaiting, useUnreadWaitingElsewhere } from "@/data/unread-waiting";
import { useProjectMarks } from "@/data/project-marks";
import { ProjectTile } from "@/components/ui/project-tile";
import type { WorkspaceInfo } from "@/data/types";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { projectDialogSurface } from "@/features/panels/lazy";
import { usePreloadWhenOpen, preloadOnIntent } from "@/lib/lazy-surface";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { inboxTip } from "@/features/inbox/ui/tooltip";
import { UpdateMark } from "@/features/update/UpdateView";
import { moveMenuFocus } from "./menu-move";
import { projectHeaderRegion, resolveProjectHeaderDisplay } from "./project-header-display";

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
  return <span className={cn("flex flex-none items-center gap-2.5 tabular-nums", className)}>
    {COUNT_MARKS.map(([group, mark, tone]) => counts[group] > 0 &&
      <span key={group} data-count={group} title={`${group === "turn" ? t("home.turn") : t("home.running")} ${counts[group]}`} className={cn("flex items-center gap-1", tone)}>
        <i aria-hidden="true" className={cn("size-2 rounded-xs", mark)} /><span className="cap-box">{counts[group]}</span>
      </span>)}
  </span>;
}

/** Unread waiting Tasks and Working runs in the project chooser: purple unread, blue running; none when zero. */
function ProjectChoiceMarks({ counts, unread, className }: { counts: ProjectCounts; unread: number; className?: string }) {
  const { t } = useTranslation("tree");
  return <span className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums", className)}>
    {unread > 0 && <span data-count="unread" title={t("home.unreadCount", { count: unread })} className="flex min-w-0 items-start gap-1 text-changed">
      <i aria-hidden="true" className="mt-[0.4375rem] size-1.5 flex-none rounded-full bg-changed" />
      <span className="min-w-0 whitespace-normal wrap-anywhere cap-box">{t("home.unreadCount", { count: unread })}</span>
    </span>}
    {counts.running > 0 && <span data-count="running" title={`${t("home.running")} ${counts.running}`} className="flex flex-none items-center gap-1 text-working">
      <i aria-hidden="true" className="size-2 rounded-xs bg-working" /><span className="cap-box">{counts.running}</span>
    </span>}
  </span>;
}

/** ⌘ on a Mac, Ctrl elsewhere: the shortcut the menu names. */
const commandKey = () => /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";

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

/**
 * The header's name is the list's project filter: pressed, it lists every project Task, one nested in another
 * indented under it, each with the numbers that ask for the reader and its ⌘ key, and Create project at the end.
 * The list keeps its form; it shows only the chosen project's tasks, its nested projects' included. It is the only way
 * to choose, a phone's too: while one project is in view, a small purple dot on the phone's menu icon says one outside
 * it has unread waiting Tasks; on a desktop the rail's project rows carry that mark. Its last rows open the project dialog: Create
 * project, and the settings of the project in view (while every project is, Project settings, which asks which). In a
 * folded bar the name opens the bar's menu instead (`onOpen`, BarMenu), which holds these same rows (ProjectChoices); it
 * then has no ▾.
 */
const PROJECT_MENU_SURFACES = [projectDialogSurface] as const;
const COMPACT_LABEL = "text-sm";
const identityWidth = (width: number) => width;

export function ProjectMenu({ className, onOpen, menuOpen, triggerRef }: {
  className?: string;
  onOpen?: () => void;
  menuOpen?: boolean;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation("chrome");
  const name = useViewName();
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  const [open, setOpen] = useState(false);
  usePreloadWhenOpen(open, PROJECT_MENU_SURFACES);
  // The phone's menu icon carries the dot; the menu assigns unread counts to their projects.
  const elsewhere = useUnreadWaitingElsewhere();
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const marks = useProjectMarks();
  const activeProject = project !== null
    ? projects.find(({ id }) => id === project) ?? null
    : projects.length === 1 ? projects[0]! : null;
  const activeMark = activeProject
    ? (marks.get(activeProject.id) ?? { name: activeProject.title, color: activeProject.color })
    : (project !== null ? marks.get(project) : undefined);
  const kind = activeProject || project !== null ? "single" : "all";
  const short = kind === "all" ? t("projects.allShort") : activeProject?.alias;
  const heading = useRef<HTMLHeadingElement>(null);
  const textRoom = useRef<HTMLSpanElement>(null);
  const fullLabel = useRef<HTMLSpanElement>(null);
  const shortLabel = useRef<HTMLSpanElement>(null);
  const fullWidth = useWidthBucket(fullLabel, identityWidth, { initialWidth: Infinity, ignoreZero: true });
  const shortWidth = useWidthBucket(shortLabel, identityWidth, {
    active: Boolean(short),
    initialWidth: Infinity,
    ignoreZero: true,
  });
  const region = useWidthBucket(heading, projectHeaderRegion, { ignoreZero: true });
  const display = useWidthBucket(
    textRoom,
    width => resolveProjectHeaderDisplay(width,
      { label: name ?? "", width: fullWidth },
      short ? { label: short, width: shortWidth } : undefined,
      { kind, region }),
    { equal: (a, b) => a.stage === b.stage && a.label === b.label },
  );
  const showAllMark = kind === "all" && (!onOpen || display.stage === 3);
  const markSize = display.stage === 3 ? 24 : 20;
  const desktopTip = !onOpen
    ? activeProject
      ? `${activeProject.title} (${activeProject.id})`
      : (display.label !== name ? name : undefined)
    : undefined;
  return <>
    <h1
      ref={heading}
      data-project-heading
      data-project-marked={kind === "single" || !onOpen || undefined}
      className={cn("relative min-w-0", className)}
      title={name ?? undefined}
    >
      <span ref={textRoom} data-project-text-room aria-hidden="true" className="invisible pointer-events-none absolute top-0 h-0 overflow-clip">
        <span ref={fullLabel} data-project-measure={name} />
        {short && <span ref={shortLabel} data-project-measure={short} className={COMPACT_LABEL} />}
      </span>
      <button
        ref={trigger}
        type="button"
        data-project-trigger=""
        data-bar-menu-trigger={onOpen ? "" : undefined}
        data-guide-part={onOpen ? "settings" : undefined}
        data-project-stage={display.stage}
        aria-haspopup={onOpen ? "dialog" : "menu"}
        aria-expanded={onOpen ? (menuOpen ?? false) : open}
        aria-label={name ?? undefined}
        aria-description={onOpen && elsewhere ? t("projects.elsewhereUnread") : undefined}
        onClick={() => onOpen ? onOpen() : setOpen((value) => !value)}
        className="flex min-w-0 items-center text-left hover:bg-hover aria-expanded:bg-hover"
        {...inboxTip(desktopTip)}
      >
        {onOpen && (
          <span className="relative me-(--project-menu-sep) inline-flex flex-none items-center justify-center text-muted">
            <Icon name="menu" className="size-(--project-menu-size)" />
            <UpdateMark />
            {elsewhere && (
              <i data-turn-elsewhere aria-hidden="true"
                className="size-(--project-dot-size) rounded-full bg-changed ring-2 ring-bg" />
            )}
          </span>
        )}
        {kind === "single" && activeMark && (
          <ProjectTile name={activeMark.name} color={activeMark.color} size={markSize} />
        )}
        {showAllMark && (
          <span
            aria-hidden="true"
            data-all-projects-mark=""
            style={{ width: markSize, height: markSize }}
            className="inline-flex flex-none items-center justify-center rounded-sm border border-(--inbox-line) bg-(--inbox-sheet) text-ink"
          >
            <Icon name="rows" className={markSize === 24 ? "size-3.5" : "size-3"} />
          </span>
        )}
        {display.label !== null && (
          <span dir="auto" className={cn("min-w-0 cap-truncate", display.stage === 2 && COMPACT_LABEL)}>{display.label}</span>
        )}
        {!onOpen && <Icon name="down" className="size-(--project-chevron-size) flex-none text-muted" />}
      </button>
    </h1>
    {open && <Popup open onOpenChange={setOpen} label={t("projects.menu")} className="w-110 p-1" anchorRef={trigger}>
      <div role="menu" aria-label={t("projects.menu")} onKeyDown={moveMenuFocus}>
        <ProjectChoices onDone={() => setOpen(false)} focusBack={trigger} />
      </div>
    </Popup>}
  </>;
}

/**
 * The project menu's rows: every project, its unread waiting and running numbers, and Create project and the settings
 * at the end. The header's menu and any other place that chooses the project show these same rows.
 */
export function ProjectChoices({ onDone, focusBack }: { onDone: () => void; focusBack?: React.RefObject<HTMLElement | null> }) {
  const { t } = useTranslation("chrome");
  const name = useViewName();
  const projects = useProjects();
  const project = useViewStore((state) => state.project);
  const all = useAllProjectCounts();
  const unread = useUnreadWaiting();
  const key = commandKey();
  const choose = (next: string | null) => { onDone(); countUse('project.filter'); useViewStore.getState().setProject(next); };
  // Settings of every project, or of one: its row's words, what it opens and its name all follow this.
  const allProjects = project === null && projects.length > 1;
  const marks = useProjectMarks();
  const row = (value: string | null, label: ReactNode, count: ProjectCounts, unreadCount: number, shortcut: number, depth = 0, mark?: string) =>
    <Button key={value ?? ""} variant="ghost" role="menuitemradio" aria-checked={project === value} data-project-item={value ?? "all"}
      onClick={() => choose(value)}
      className={cn("min-h-9 w-full flex-wrap justify-start gap-2.5 px-2.5 font-normal whitespace-normal", project === value && "bg-hover font-semibold")}>
      <span className="flex w-3.5 flex-none justify-center">{project === value && <Icon name="check" className="size-3.5" />}</span>
      {/* A project is always marked here: the menu shows projects themselves. */}
      <span className="flex min-w-[10rem] flex-1 items-center gap-2 text-start" style={depth ? { paddingInlineStart: `${Math.min(depth, 3)}em` } : undefined}>
        {mark && marks.get(mark) && <ProjectTile name={marks.get(mark)!.name} color={marks.get(mark)!.color} size={20} />}
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">{label}</span>
      </span>
      <span className="ms-auto flex max-w-full flex-none flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
        <ProjectChoiceMarks counts={count} unread={unreadCount} className="text-sm" />
        {projects.length > 1 && shortcut <= 9 && <kbd className="w-8 flex-none text-right font-sans text-xs text-soft narrow:hidden">{key}{shortcut}</kbd>}
      </span>
    </Button>;
  const action = (mark: string, icon: "plus" | "settings", label: React.ReactNode, open: () => void, name?: string) =>
    <Button variant="ghost" role="menuitem" aria-label={name} {...{ [`data-${mark}`]: "" }} {...preloadOnIntent(projectDialogSurface)} onClick={() => {
        onDone();
        requestAnimationFrame(() => { focusBack?.current?.focus({ preventScroll: true }); open(); });
      }}
      className="h-9 w-full justify-start gap-2.5 px-2.5 font-normal text-muted">
      <Icon name={icon} className="size-3.5" /><span className="flex min-w-0">{label}</span>
    </Button>;
  return <>
    {projects.length > 1 && <div role="group" className="border-b border-line pb-1">
      {row(null, <span className="min-w-0 whitespace-normal wrap-anywhere">{t("projects.all")}</span>, all, unread.all, 0)}
    </div>}
    <div role="group" className={cn(projects.length > 1 && "pt-1")}>
      {/* The only project is every project: choosing it shows them all. */}
      {projects.map(({ id, title, counts, depth }, at) => row(projects.length > 1 ? id : null, <><span dir="auto" className="min-w-0 whitespace-normal wrap-anywhere">{title}</span><span data-project-id className="flex-none text-xs text-soft">{" "}{id}</span></>, counts, unread.projects.get(id) ?? 0, at + 1, depth, id))}
    </div>
    <div role="group" className="mt-1 border-t border-line pt-1">
      {/* A dialog gives the focus back to what had it: the header's name, not this row that goes with the menu. A
          phone's menu is a sheet that holds the focus until it has gone, so the dialog opens a frame later. */}
      {action("project-new", "plus", t("projects.new"), () => useDialogStore.getState().openProject())}
      {/* A long name is cut, never the words after it. */}
      {projects.length > 0 && action("project-settings", "settings", allProjects ? t("projects.settingsAll")
        : <><span dir="auto" className="min-w-0 truncate">{name}</span><span className="flex-none whitespace-pre">{t("projects.settingsOf")}</span></>,
        () => useDialogStore.getState().openProject(allProjects ? null : project ?? projects[0]!.id),
        allProjects ? undefined : t("projects.settings", { name }))}
    </div>
  </>;
}
