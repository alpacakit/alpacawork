import { create } from "zustand";

/** The measured height of the fixed phone header, including any workspace notice. */
export const useBar = create<{ height: number; setHeight: (height: number) => void }>((set) => ({
  height: 0,
  setHeight: (height) => set({ height }),
}));
