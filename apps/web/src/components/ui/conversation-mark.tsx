import { cn } from "@/lib/utils";

export type ConversationChangeKind = "compacted" | "new";

/**
 * The mark for a conversation turn change, drawn the same wherever it appears (History flow tooltip and details,
 * running context meter, checklist timeline): a horizontal cap for a new conversation, a pinched stem for a compaction,
 * in grey, as it says what happened, not that someone is at work. On a turn's flow graph it takes the graph's own blue,
 * which draws the line of work in one colour.
 */
export function ConversationMark({ kind, className }: { kind: ConversationChangeKind; className?: string }) {
  return (
    <svg
      aria-hidden
      data-conversation-mark={kind}
      viewBox="0 0 12 12"
      className={cn("size-3 flex-none text-muted", className)}
      fill="none"
      stroke="currentColor"
    >
      {kind === "new" ? (
        <>
          <path d="M2.5 2.5h7" strokeWidth="2" strokeLinecap="round" />
          <path d="M6 2.5V12" strokeWidth="3" />
        </>
      ) : (
        <>
          <path d="M6 0v2.5m0 7V12" strokeWidth="3" />
          <path d="M6 2.5v7M1.5 3.5 4 6l-2.5 2.5m9 0L8 6l2.5-2.5" strokeWidth="1.25" />
        </>
      )}
    </svg>
  );
}
