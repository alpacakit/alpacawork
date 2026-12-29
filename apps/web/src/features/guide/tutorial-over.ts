import type { TFunction } from "i18next";
import { notify, type ToastOptions } from "@/lib/notify";
import type { GuideDefinition } from "./guide-definition";

/** The one notice that a guide is over, read to its end; or, with what takes that back (`undo`), that it is put aside. */
export const tutorialOver = (t: TFunction<"tree">, guide: GuideDefinition, undo?: ToastOptions["action"]) =>
  notify.info(undo && guide.offer ? t("guide.paused") : t("guide.over"), { id: "guide-closed", action: undo,
    detail: !guide.offer ? undefined : undo ? t("guide.pausedDetail") : t("guide.overDetail") });
