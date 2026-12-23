import type * as React from "react";
import { Trans, useTranslation } from "react-i18next";
import { documentUrl, type SKILL_OFFERS } from "@alpacawork/contract";
import { uiLocaleOrDefault } from "@alpacawork/core/ui-language";
import { RecommendedMark } from "./parts";
import { BetaMark } from "@/components/ui/beta-mark";
import { Tag } from "@/components/ui/tag";
import { CapCentred } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

type Offer = typeof SKILL_OFFERS[number];

/** Skills with more to say than the line that is read to choose them. */
const MORE = ["agent-browser", "alpacawork-betterquality", "alpacawork-modelpickoptimizer"] as const satisfies readonly Offer["name"][];
export const hasMore = (name: Offer["name"]): name is typeof MORE[number] => (MORE as readonly string[]).includes(name);

/**
 * One offered skill, as setup shows it: what it changes, then how, then which skill and where it
 * comes from (the name means little before it is used). `state` stands at the end of the heading's line, dropping under
 * it where the heading leaves no room (a phone); `marked` shows the recommended mark (setup, where it urges a tick).
 */
export function SkillOfferText({ offer, state, marked = false }: { offer: Offer; state?: React.ReactNode; marked?: boolean }) {
  return <span className="block min-w-0">
    <span className="block font-semibold"><SkillOfferTitle offer={offer} state={state} marked={marked} /></span>
    <SkillOfferAbout offer={offer} />
  </span>;
}

/**
 * A skill's name as a person reads it. A skill made outside alpacawork names its maker beside the title, where a person
 * reads before choosing.
 */
export function SkillOfferTitle({ offer, state, marked = false }: { offer: Offer; state?: React.ReactNode; marked?: boolean }) {
  const { t } = useTranslation("setup");
  return <span className="flex flex-wrap items-baseline gap-x-3">
    <span className="[word-break:auto-phrase]">{t(`skills.items.${offer.name}.title`)}</span>
    {marked && offer.recommended && <CapCentred><RecommendedMark /></CapCentred>}
    {"maker" in offer.from && <CapCentred><Tag data-skill-maker>{t("skills.maker", { maker: offer.from.maker })}</Tag></CapCentred>}
    {offer.beta && <CapCentred><BetaMark /></CapCentred>}
    {state}
  </span>;
}

/**
 * A line of small print in parts that wraps between them. A part after `PARTED`'s mark carries it into the gap before
 * itself, so no line ends on a mark; at a line's start the mark falls outside what is shown (the margin kept round the
 * line is a link's focus ring, and ends short of the mark).
 */
export const PARTS = "flex flex-wrap items-baseline gap-x-3 [clip-path:inset(-4px)]";
export const PARTED = "relative before:absolute before:right-full before:w-3 before:text-center before:content-['·']";

/**
 * What a skill changes, and its small print: which skill and where from, on one line that wraps, then its tool.
 */
function SkillOfferAbout({ offer }: { offer: Offer }) {
  const { t } = useTranslation("setup");
  return <>
    <span className="mt-type-close block text-sm text-muted [word-break:auto-phrase]">{t(`skills.items.${offer.name}.what`)}
      {hasMore(offer.name) && <span className="block">{t(`skills.items.${offer.name}.more`)}</span>}</span>
    <span className="mt-type-block block text-xs text-soft">
      <span className={PARTS}>
        <code className="font-mono [overflow-wrap:anywhere]">{offer.name}</code>
        {/* Only a skill fetched from elsewhere says where from; one that comes with alpacawork needs no word. */}
        {offer.from.kind === "repo" && <span className={cn(PARTED, "[word-break:auto-phrase]")}>
          <Trans t={t} i18nKey="skills.from.repo" values={{ repo: offer.from.repo }}
            components={{ repo: <a className="inline-link" href={`https://github.com/${offer.from.repo}`} target="_blank" rel="noreferrer" /> }} /></span>}
      </span>
      <SkillToolNote offer={offer} />
    </span>
  </>;
}

/** A skill that drives a command also puts a tool on the PC: that it does, and its guide (what it needs, where the command comes from, how to remove it). */
export function SkillToolNote({ offer }: { offer: Offer }) {
  const { t, i18n } = useTranslation("setup");
  return "tool" in offer && <span className="flex flex-wrap items-baseline gap-x-2">
    <span className="[word-break:auto-phrase]">{t("skills.from.tool")}</span>
    <a className="inline-link" href={documentUrl(uiLocaleOrDefault(i18n.language), offer.tool.guide)} target="_blank" rel="noreferrer">{t("skills.guide")}</a>
  </span>;
}
