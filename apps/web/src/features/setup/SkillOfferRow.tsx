import type * as React from "react";
import { Trans, useTranslation } from "react-i18next";
import { documentUrl, type SKILL_OFFERS } from "@alpacawork/contract";
import { uiLocaleOrDefault } from "@alpacawork/core/ui-language";
import { RecommendedMark } from "./parts";
import { BetaMark } from "@/components/ui/beta-mark";
import { Tag } from "@/components/ui/tag";
import { CapCentred } from "@/components/ui/text-mark";

type Offer = typeof SKILL_OFFERS[number];

/**
 * One offered skill, as setup and Settings both show it: what it changes, then how, then which skill and where it
 * comes from (the name means little before it is used). A skill made outside alpacawork names its maker beside the
 * title, where a person reads before choosing. A skill that drives a command says it also puts a tool on the PC and links
 * its guide (what it needs, where the command comes from, how to remove it). `state` stands at the end of the heading's
 * line, dropping under it where the heading leaves no room (a phone); `marked` shows the recommended mark (setup, where
 * it urges a tick).
 */
export function SkillOfferText({ offer, state, marked = false }: { offer: Offer; state?: React.ReactNode; marked?: boolean }) {
  const { t, i18n } = useTranslation("setup");
  const tool = "tool" in offer ? offer.tool : null;
  return <span className="block min-w-0">
    <span className="flex flex-wrap items-baseline gap-x-3">
      <span className="font-semibold [word-break:auto-phrase]">{t(`skills.items.${offer.name}.title`)}</span>
      {marked && offer.recommended && <CapCentred><RecommendedMark /></CapCentred>}
      {"maker" in offer.from && <CapCentred><Tag data-skill-maker>{t("skills.maker", { maker: offer.from.maker })}</Tag></CapCentred>}
      {offer.beta && <CapCentred><BetaMark /></CapCentred>}
      {state}
    </span>
    <span className="mt-type-close block text-sm text-muted [word-break:auto-phrase]">{t(`skills.items.${offer.name}.what`)}</span>
    {/* The small print, one fact to a line: which skill and where from, then the tool it also puts on the PC. */}
    <span className="mt-type-block block text-xs text-soft">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code>
        {/* Only a skill fetched from elsewhere says where from; one that comes with alpacawork needs no word. */}
        {offer.from.kind === "repo" && <span className="[word-break:auto-phrase]">
          <Trans t={t} i18nKey="skills.from.repo" values={{ repo: offer.from.repo }}
            components={{ repo: <a className="inline-link" href={`https://github.com/${offer.from.repo}`} target="_blank" rel="noreferrer" /> }} /></span>}
      </span>
      {tool && <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="[word-break:auto-phrase]">{t("skills.from.tool")}</span>
        <a className="inline-link" href={documentUrl(uiLocaleOrDefault(i18n.language), tool.guide)} target="_blank" rel="noreferrer">{t("skills.guide")}</a>
      </span>}
    </span>
  </span>;
}
