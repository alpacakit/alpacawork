import type { Task } from "@/data/types";
import { childrenOf, descendants, pathTo, type TaskIndex } from "@/domain/tasks";

/**
 * The parent and child tasks of a task, as its tree shows them. The family is the tree of the work right under the
 * task's project (`root`), so a grandchild opened by its own link still shows where it sits. This file owns the
 * tree's rules; FamilyTree draws them.
 */

/** The work right under the project that `id` is in: the family's root. */
export const familyRoot = (id: string, index: TaskIndex): Task | undefined => pathTo(id, index)[0];

/**
 * How many tasks the family holds, its root included; one means there is no family to show. The server counts every
 * active task under the root (`below`), finished ones too, which the live index does not hold until their pages are read.
 */
export const familySize = (root: string, index: TaskIndex): number =>
  1 + (index.childCounts?.[root]?.below ?? descendants(root, index).length);

/**
 * Whether `id` has children to show: the server's count of its active children, live and finished, else those the index
 * holds. A branch whose children are all finished has none in the live index until its finished page is read.
 */
export function hasChildren(id: string, index: TaskIndex): boolean {
  const count = index.childCounts?.[id];
  return (count ? count.live + count.finished : 0) > 0 || childrenOf(id, index).length > 0;
}

/**
 * A branch's finished children: how many the server counts (`count`), and how many of the children it counts under the
 * branch have yet to join the list (`coming`): their rows are waited for, and so is the list's way back to where it was.
 */
export function finishedChildren(id: string, index: TaskIndex): { count: number; coming: number } {
  const counted = index.childCounts?.[id];
  const count = counted?.finished ?? 0;
  return { count, coming: Math.max(0, (counted?.live ?? 0) + count - childrenOf(id, index).length) };
}

/** Rows a level shows before "N more"; the branch toward the task being read is always among them. */
export const FAMILY_LEVEL_CAP = 8;

/** Indent stops at this many levels; a deeper row says how many levels it is below the root instead. */
export const FAMILY_INDENT_CAP = 3;

/**
 * What the tree remembers of a family while the page lives, by its root: branches the person opened or folded
 * (`folds`), levels shown whole (`more`), its scroll position, the task that was being read when it was last
 * shown (`at`), and whether the Overview shows the tree rather than its summary (`whole`). Opening and folding are the
 * person's; the reader's own history keeps its own scroll.
 */
export type FamilyShape = { folds: Map<string, boolean>; more: Set<string>; position: { scroll: number }; at: string | null; whole: boolean };
const shapes = new Map<string, FamilyShape>();
const positions = new Map<string, { scroll: number }>();
function familyPosition(root: string) {
  let position = positions.get(root);
  if (!position) positions.set(root, position = { scroll: 0 });
  return position;
}
export function familyShape(root: string): FamilyShape {
  let shape = shapes.get(root);
  if (!shape) shapes.set(root, shape = { folds: new Map(), more: new Set(), position: familyPosition(root), at: null, whole: false });
  return shape;
}
/** Tests start from no memory. */
export function forgetFamilyShapes() { shapes.clear(); positions.clear(); }

/**
 * The one rule the tree follows each time it shows `current`: the branches the person saw stay as they were (when
 * the task being read changed, the way to the one read before stays open), and the way to `current` is always open,
 * even if the person folded it before. A branch nobody chose is open when it leads to `current`.
 */
export function openOn(shape: FamilyShape, current: string, index: TaskIndex) {
  if (shape.at && shape.at !== current && index.byId.has(shape.at))
    for (const { id } of pathTo(shape.at, index)) if (hasChildren(id, index) && !shape.folds.has(id)) shape.folds.set(id, true);
  for (const { id } of pathTo(current, index)) shape.folds.delete(id);
  shape.at = current;
}

/** The task IDs on the path from the family root to `current` (computed once per render by the tree owner). */
export function wayTo(current: string, index: TaskIndex): ReadonlySet<string> {
  const way = new Set<string>();
  for (const task of pathTo(current, index)) way.add(task.id);
  return way;
}

/** Whether a branch is open: the person's choice, else open when it leads to the task being read. */
export function branchOpen(shape: FamilyShape, id: string, way: ReadonlySet<string>): boolean {
  const choice = shape.folds.get(id);
  return choice ?? way.has(id);
}

/**
 * The children a level shows: the first `FAMILY_LEVEL_CAP`, or all once the person asked for the rest, with the branch
 * toward `current` always among them; `rest` is how many are left out.
 */
export function shownChildren(shape: FamilyShape, parent: string, index: TaskIndex, way: ReadonlySet<string>): { shown: Task[]; rest: number } {
  const kids = childrenOf(parent, index);
  if (shape.more.has(parent) || kids.length <= FAMILY_LEVEL_CAP) return { shown: kids, rest: 0 };
  const shown = kids.slice(0, FAMILY_LEVEL_CAP);
  const toward = kids.find((kid) => way.has(kid.id));
  if (toward && !shown.includes(toward)) shown[FAMILY_LEVEL_CAP - 1] = toward;
  return { shown, rest: kids.length - shown.length };
}
