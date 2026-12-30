import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { Box, TONES } from "./RolesPicture";
import type { GuideStory, StoryCard } from "./guide-definition";

/**
 * What a walkthrough changes, above its first words (GuideStory), in the boxes, lines and colours of the picture of who does
 * what: what the person does now over what it becomes, or the steps of a way of working. The words under it say the same,
 * so the picture is hidden from a screen reader.
 */
export function StoryPicture({ story }: { story: GuideStory }) {
  const { t } = useTranslation("tree");
  const c = TONES.balloon;
  const card = (each: StoryCard, lit = false) => <Box c={c} lit={lit} title={each.title} under={each.note}
    className={cn("min-w-0 justify-center py-1 [&>span]:max-w-full [&>span]:whitespace-normal", !lit && "px-0.5")} />;
  const row = (cards: readonly StoryCard[]) => cards.map((each, at) => <Fragment key={at}>{card(each)}</Fragment>);
  return <div aria-hidden="true" data-guide-story className="w-90 min-w-full max-w-full py-1.5 text-xs">
    {"flow" in story ? <div className="flex items-stretch">
      {/* The second step, the AI's proposal, is what is new. A step breaks at a space, or at a zero-width one in words written without them. */}
      {story.flow.map((step, at) => <Fragment key={step}>
        {at > 0 && <span className={cn("w-2.5 flex-none self-center border-t", c.line)} />}
        <span className={cn("flex min-w-min flex-auto items-center justify-center rounded-control border px-1 py-1 text-center font-semibold text-balance [word-break:keep-all]", at === 1 ? c.lit : c.box)}>{step}</span>
      </Fragment>)}
    </div> : <>
      <div className="mb-1 text-raised/60">{t("guide.story.now")}</div>
      <div className="grid grid-cols-3 gap-2">{row(story.now)}</div>
      <div className="mt-2 mb-1 text-raised/60">{t("guide.story.then")}</div>
      {story.rule && <>
        <div className="flex flex-col items-center">{card(story.rule, true)}</div>
        {/* From the rule down to each card: a bar between the outer cards' middles (drawn by column, to half of each
            gap), and an upright from it to each card. The rule's own line is drawn in the middle column too, so it
            stands on the same pixel as the upright under it at any width. */}
        <div className="grid grid-cols-3 gap-x-2">
          {story.then.map((_, at) => <span key={at} className="relative h-4">
            {at === 1 && <span className={cn("absolute top-0 h-2 start-[calc(50%-0.5px)] border-s", c.line)} />}
            <span className={cn("absolute top-2 border-t", at === 0 ? "start-[calc(50%-0.5px)]" : "-start-1",
              at === story.then.length - 1 ? "end-[calc(50%-0.5px)]" : "-end-1", c.line)} />
            <span className={cn("absolute top-[calc(0.5rem+1px)] bottom-0 start-[calc(50%-0.5px)] border-s", c.line)} />
          </span>)}
        </div>
      </>}
      <div className="grid grid-cols-3 gap-2">{row(story.then)}</div>
    </>}
  </div>;
}
