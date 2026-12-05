import { createContext } from "react";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import type { PeopleIndex } from "@/domain/people";
import type { ChildWork } from "@/domain/working";

/** The task's placements and Run states. The working card reads activity from WorkingView. */
export const TaskPeople = createContext<PeopleIndex | null>(null);
/** Whether History has a working card, regardless of the activity it shows. */
export const HasWorkingRows = createContext(false);
/** The work going on that the column's top card shows: this Task's people, and the Tasks under it. */
export type WorkingViewValue = { runs: ControlRunDTO[]; knownRuns: ReadonlyMap<string, ControlRunDTO>; work: ChildWork[];
  unfolded: boolean; unfold: (next: boolean) => void };
export const WorkingView = createContext<WorkingViewValue | null>(null);
