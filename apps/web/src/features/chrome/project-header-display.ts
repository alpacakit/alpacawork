/**
 * Single Owner for 3-stage adaptive project identity in the desktop and phone headers.
 * Stage 1 (ample): full formal title (desktop All projects uses full phrase at >= 175px; phone & medium desktop use short "All").
 * Stage 2 (medium): optional project alias when set; otherwise formal title only if at least ~3 full-width chars fit,
 *   else jumps straight to Stage 3 so 1–2 character stubs never appear.
 * Stage 3 (tight): 24px mark (ProjectTile or All-projects icon) + disclosure chevron only.
 */
export const PROJECT_HEADER_STAGE1_MIN = 130;
export const PROJECT_HEADER_DESKTOP_ALL_FULL_MIN = 175;
export const PROJECT_HEADER_STAGE2_MIN = 72;
const UNSET_MIN_TEXT_ROOM = 42;
const SINGLE_CHROME_OVERHEAD = { desktop: 58, phone: 64 } as const;
const ALIAS_CHROME_OVERHEAD = { desktop: 58, phone: 56 } as const;

export type ProjectHeaderMode = "desktop" | "phone";
export type ProjectHeaderStage = 1 | 2 | 3;

export interface ProjectHeaderDisplayInput {
  width: number;
  mode: ProjectHeaderMode;
  kind: "all" | "single";
  title: string;
  shortAllLabel: string;
  alias?: string;
  aliasWidth?: number;
}

export interface ProjectHeaderDisplay {
  stage: ProjectHeaderStage;
  /** Visible text inside the header trigger, or null in Stage 3 (mark-only). */
  label: string | null;
  /** Whether the ProjectTile (single) or All-projects icon (all) is shown. */
  showMark: boolean;
  /** Size in px for the ProjectTile or All-projects icon. */
  markSize: 20 | 24;
  /** Whether the trailing disclosure chevron is shown. */
  showChevron: boolean;
}

export function resolveProjectHeaderDisplay(input: ProjectHeaderDisplayInput): ProjectHeaderDisplay {
  const { width, mode, kind, title, shortAllLabel, aliasWidth = Infinity } = input;
  const alias = input.alias?.trim() || undefined;

  if (kind === "all") {
    if (width < PROJECT_HEADER_STAGE2_MIN) {
      return { stage: 3, label: null, showMark: true, markSize: 24, showChevron: true };
    }
    if (mode === "phone") {
      const stage: ProjectHeaderStage = width >= PROJECT_HEADER_STAGE1_MIN ? 1 : 2;
      return { stage, label: shortAllLabel, showMark: false, markSize: 20, showChevron: false };
    }
    if (width >= PROJECT_HEADER_DESKTOP_ALL_FULL_MIN) {
      return { stage: 1, label: title, showMark: true, markSize: 20, showChevron: true };
    }
    return { stage: 2, label: shortAllLabel, showMark: true, markSize: 20, showChevron: true };
  }

  // Single project: ProjectTile is always present from Stage 1 so color + letters build recognition before Stage 3.
  if (width >= PROJECT_HEADER_STAGE1_MIN) {
    return { stage: 1, label: title, showMark: true, markSize: 20, showChevron: mode === "desktop" };
  }

  if (width >= PROJECT_HEADER_STAGE2_MIN) {
    if (alias && width >= aliasWidth + ALIAS_CHROME_OVERHEAD[mode]) {
      return { stage: 2, label: alias, showMark: true, markSize: 20, showChevron: mode === "desktop" };
    }
    const textRoom = width - SINGLE_CHROME_OVERHEAD[mode];
    if (!alias && textRoom >= UNSET_MIN_TEXT_ROOM) {
      return { stage: 2, label: title, showMark: true, markSize: 20, showChevron: mode === "desktop" };
    }
  }

  return { stage: 3, label: null, showMark: true, markSize: 24, showChevron: true };
}

export function equalProjectHeaderDisplay(a: ProjectHeaderDisplay, b: ProjectHeaderDisplay): boolean {
  return (
    a.stage === b.stage
    && a.label === b.label
    && a.showMark === b.showMark
    && a.markSize === b.markSize
    && a.showChevron === b.showChevron
  );
}
