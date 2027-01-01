import { useTranslation } from "react-i18next";
import { COORDINATOR_MIDDLE } from "@/components/ui/coordinator-frame";
import { cn } from "@/lib/utils";
import { ExampleList } from "@/components/ui/example-list";
import { Sentences } from "@/components/ui/sentences";
import { ON_DISC } from "@/components/ui/timeline-mark";
import { TextMark } from "@/components/ui/text-mark";
import { exampleInDraft } from "./editor/draft";
import { UnreadMark } from "./unread-mark";

/**
 * A conversation with no message yet: a greeting and examples to start from, the examples on their own surface
 * (ExampleList), in a column in the middle of the conversation both ways, so a cleared conversation is never a small
 * line in its corner. The rows only fill the input; the person sends. The examples are the same whatever the list
 * shows: the conversation opens over the list, so it never leaves them to the list.
 */
export function ConversationStart() {
  const { t } = useTranslation("ui");
  // Each example's row says it short; it puts fuller words in the input. Written out for the extractor.
  const examples = [
    { name: "turn", label: t("coordinatorCard.start.examples.turn.label"), words: t("coordinatorCard.start.examples.turn.words") },
    { name: "research", label: t("coordinatorCard.start.examples.research.label"), words: t("coordinatorCard.start.examples.research.words") },
    { name: "steer", label: t("coordinatorCard.start.examples.steer.label"), words: t("coordinatorCard.start.examples.steer.words") },
    { name: "policy", label: t("coordinatorCard.start.examples.policy.label"), words: t("coordinatorCard.start.examples.policy.words") },
  ];
  // py-4, not more: with four examples, more would make the conversation as it first opens on a computer (frame.ts
  // FIRST) scroll.
  return <li data-coordinator-start className={cn(COORDINATOR_MIDDLE, "animate-rise py-4")}>
    <div className="w-[min(100%,26rem)]">
      {/* The mark centres on the greeting's capitals, on its first line when it wraps. */}
      <div className="mb-3 flex items-baseline gap-2 text-lg narrow:text-md">
        <TextMark><UnreadMark className={`${ON_DISC} size-4.5 flex-none`} /></TextMark>
        <h2 className="m-0 text-lg font-semibold text-ink narrow:text-md"><Sentences words={t("coordinatorCard.start.greeting")} /></h2>
      </div>
      <ExampleList examples={examples} onPick={words => exampleInDraft(words)} />
    </div>
  </li>;
}
