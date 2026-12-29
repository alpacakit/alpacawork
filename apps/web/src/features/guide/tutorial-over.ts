import type { TFunction } from "i18next";
import { notify, type ToastOptions } from "@/lib/notify";
import type { GuideDefinition } from "./guide-definition";

/** The one notice that a guide is over; or, of one the lists offer, that it is put aside, with what takes that back (`undo`). */
export const tutorialOver = (t: TFunction<"tree">, guide: GuideDefinition, undo?: ToastOptions["action"]) =>
  notify.info(undo && guide.offer ? t("guide.paused") : t("guide.over"), { id: "guide-closed", action: undo,
    detail: undo && guide.offer ? t("guide.pausedDetail") : undefined });
