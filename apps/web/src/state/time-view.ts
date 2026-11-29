import { create } from "zustand";
import { navigate } from "@/lib/history";
import { readSetting, writeSetting } from "./screen-settings";

/** The list's time strips and their current zoom. Only choosing a zoom updates the device preference. */
type ViewMs = number | "all";

type TimeViewState = {
  strips: boolean;
  viewMs: ViewMs;
  setViewMs: (viewMs: ViewMs) => void;
  previewViewMs: (viewMs: number) => void;
  picked: { taskId: string; key: string } | null;
  hovered: { taskId: string; key: string } | null;
  setStrips: (strips: boolean) => void;
  pick: (taskId: string, key: string | null) => void;
  hover: (taskId: string, key: string | null) => void;
};

const zoomOf = (value: string): ViewMs => value === "all" ? "all" : Number(value);

export const useTimeView = create<TimeViewState>((set) => ({
  strips: readSetting("strip") === "on",
  picked: null,
  hovered: null,
  viewMs: zoomOf(readSetting("zoom")),
  // A setting is in the URL too: written in turn with every other change of it (lib/history.ts).
  setViewMs: (viewMs) => navigate(() => { writeSetting("zoom", viewMs === "all" ? viewMs : String(Math.round(viewMs))); set({ viewMs }); }),
  previewViewMs: (viewMs) => set({ viewMs }),
  setStrips: (strips) => navigate(() => { writeSetting("strip", strips ? "on" : "off"); set({ strips }); }),
  pick: (taskId, key) => set({ picked: key ? { taskId, key } : null }),
  hover: (taskId, key) => set({ hovered: key ? { taskId, key } : null }),
}));

export function applyTimeViewUrl(url = new URL(location.href)) {
  useTimeView.setState({ strips: readSetting("strip", url) === "on", viewMs: zoomOf(readSetting("zoom", url)) });
}
