import { createContext } from "react";
import type { ControlRunDTO } from "@alpacawork/contract/control";
import type { PeopleIndex } from "@/domain/people";
import type { ChildWork } from "@/domain/working";

export const TaskPeople = createContext<PeopleIndex | null>(null);
/** The work going on that the column's top card shows: this Task's people, and the Tasks under it. */
export type WorkingViewValue = { runs: ControlRunDTO[]; work: ChildWork[];
  open: boolean; unfolded: boolean; unfold: (next: boolean) => void; setOpen: (next: boolean) => void };
export const WorkingView = createContext<WorkingViewValue | null>(null);
