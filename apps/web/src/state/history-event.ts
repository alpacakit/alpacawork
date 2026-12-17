import { create } from "zustand";

type HistoryEventState = {
  picked: { taskId: string; key: string } | null;
  pick: (taskId: string, key: string | null) => void;
};

export const useHistoryEvent = create<HistoryEventState>((set) => ({
  picked: null,
  pick: (taskId, key) => set({ picked: key ? { taskId, key } : null }),
}));
