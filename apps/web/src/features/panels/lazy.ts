import { defineLazySurface } from "@/lib/lazy-surface";

export const settingsDialogSurface = defineLazySurface(() =>
  import("./SettingsDialog").then((mod) => ({ default: mod.SettingsDialog })),
);

export const diagnosticsDialogSurface = defineLazySurface(() =>
  import("./DiagnosticsDialog").then((mod) => ({ default: mod.DiagnosticsDialog })),
);

export const projectDialogSurface = defineLazySurface(() =>
  import("./ProjectDialog").then((mod) => ({ default: mod.ProjectDialog })),
);

export const runFormDialogSurface = defineLazySurface(() =>
  import("@/features/forms/RunFormDialog").then((mod) => ({ default: mod.RunFormDialog })),
);
