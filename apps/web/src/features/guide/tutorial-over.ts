import type { TFunction } from "i18next";
import { notify, type ToastOptions } from "@/lib/notify";
import { replayable, type GuideId } from "./guide-definition";

/** The one notice that a guide is over, however it ended: read to its end, or closed by hand. */
export const tutorialOver = (t: TFunction<"tree">, guide: GuideId, action?: ToastOptions["action"]) =>
  notify.info(t("guide.over"), { id: "guide-closed", detail: replayable(guide) ? t("guide.overDetail") : undefined, action });
