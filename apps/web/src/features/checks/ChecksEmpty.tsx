import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { FeatureEmpty } from "@/components/ui/feature-empty";
import { Sentences } from "@/components/ui/sentences";
import { Tag } from "@/components/ui/tag";
import { conversationRequest } from "@/features/guide/guides";
import { askApartFromGuides, startGuide } from "@/features/guide/guide-state";
import { useConversationSources } from "./conversation-sources";

/** A project with no check to reuse: what they are for by one example, and the ways to a first one. */
export function ChecksEmpty() {
  const { t } = useTranslation("panels");
  const { t: tree } = useTranslation("tree");
  const conversations = useConversationSources();
  return <FeatureEmpty exampleMark={t("settings.checks.example")}
    example={<div className="flex flex-col gap-2 text-sm">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted">{t("settings.checks.condition")}</dt><dd className="m-0 font-semibold text-ink"><Sentences words={t("settings.checks.exampleText")} /></dd>
        <dt className="text-muted">{t("settings.checks.pass")}</dt><dd className="m-0"><Sentences words={t("settings.checks.examplePass")} /></dd>
      </dl>
      <div className="flex flex-wrap items-baseline gap-2 rounded-inner bg-raised px-3 py-2">
        <Tag tone="ok">OK</Tag>
        {/* Each sentence hangs from the line's top, so the row lines up with the OK mark by its first line. */}
        <span className="min-w-0 flex-1 basis-48 [&>span]:align-top"><Sentences words={t("settings.checks.exampleNote")} /></span>
      </div>
    </div>}
    actions={<>
      {conversations && <Button type="button" data-checks-from-conversations
        onClick={() => askApartFromGuides(conversationRequest(tree as TFunction))}>{t("settings.checks.fromConversations")}</Button>}
      <Button type="button" variant={conversations ? "outline" : "primary"} data-checks-tour
        onClick={() => startGuide("checks")}>{t("settings.checks.try")}</Button>
    </>} />;
}
