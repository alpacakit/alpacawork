import { create } from "zustand";

type HistoryEventState = {
  picked: { taskId: string; key: string } | null;
  hovered: { taskId: string; key: string } | null;
  pick: (taskId: string, key: string | null) => void;
  hover: (taskId: string, key: string | null) => void;
};

export const useHistoryEvent = create<HistoryEventState>((set) => ({
  picked: null,
  hovered: null,
  pick: (taskId, key) => set({ picked: key ? { taskId, key } : null }),
  hover: (taskId, key) => set({ hovered: key ? { taskId, key } : null }),
}));
