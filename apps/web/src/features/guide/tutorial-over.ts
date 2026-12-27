import type { TFunction } from "i18next";
import { notify, type ToastOptions } from "@/lib/notify";
import type { GuideDefinition } from "./guide-definition";

/** The one notice that a guide is over, however it ended: read to its end, or closed by hand. */
export const tutorialOver = (t: TFunction<"tree">, guide: GuideDefinition, action?: ToastOptions["action"]) =>
  notify.info(t("guide.over"), { id: "guide-closed", detail: guide.offer ? t("guide.overDetail") : undefined, action });
