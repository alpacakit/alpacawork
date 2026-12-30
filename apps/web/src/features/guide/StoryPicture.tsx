import { useTranslation } from "react-i18next";
import { Sentences } from "@/components/ui/sentences";
import { cn } from "@/lib/utils";
import type { GuideStory, StoryLine } from "./guide-definition";

/** What a walkthrough changes, on its page (GuideStory): the same work as it goes now, beside how it goes from then on. */
export function StoryPicture({ story }: { story: GuideStory }) {
  const { t } = useTranslation("tree");
  return <div data-guide-story className="grid grid-cols-2 gap-3">
    {([["now", t("guide.story.now")], ["then", t("guide.story.then")]] as const).map(([side, name]) =>
      <section key={side} className={cn("rounded-box border p-4", side === "then" ? "border-soft bg-well" : "border-line")}>
        <h2 className={cn("m-0 mb-3 text-sm font-semibold", side === "now" && "text-muted")}>{name}</h2>
        <StoryLines lines={story[side]} />
      </section>)}
  </div>;
}

/** The person's lines at the end, in the colour of their turn, so how much is left to them is seen at a glance; the AIs' at the start; what the person does by hand, said to no one, in outline; what was set, across. */
const LOOK = {
  you: { line: "items-end", words: "border-turn bg-turn-wash" },
  ai: { line: "items-start", words: "border-line bg-raised" },
  hand: { line: "items-end", words: "border-dashed border-turn" },
  set: { line: "items-stretch", words: "border-transparent bg-ink text-raised" },
};
/** What is said and done, line by line, as a conversation. */
export function StoryLines({ lines }: { lines: readonly StoryLine[] }) {
  return <ol className="m-0 flex list-none flex-col gap-3 p-0">{lines.map(({ by, name, says }, at) =>
    <li key={at} data-guide-story-line={by} className={cn("flex flex-col gap-1", LOOK[by].line)}>
      <span className="text-xs text-muted">{name}</span>
      <span className={cn("max-w-[92%] rounded-control border px-3 py-1.5 text-sm", by === "set" && "max-w-full", LOOK[by].words)}><Sentences words={says} /></span>
    </li>)}</ol>;
}
