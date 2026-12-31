import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether words centre on the square of Han characters and kana (`true`) or on their capitals, as a task's ID does in any language. */
export const isHan = (words: string) => HAN_OR_KANA.test(words);

/**
 * Words that stand beside an icon, a button or other words in a row: centred on their letters as drawn, in a box as high
 * as their lines, so the row's height is what it is for plain text and folded words keep their room. `cut`: they end in
 * "…" where they do not fit. `said`: what they say, where the children are elements.
 */
export function Words({ cut, said, className, children, ...props }: ComponentProps<"span"> & { cut?: boolean }
  & ({ children: string | number; said?: undefined } | { said: string })) {
  return <span {...props} className={cn(cut ? "min-w-0 cap-truncate" : "cap-box", isHan(said ?? String(children)) ? "line-room-han" : "line-room", className)}>{children}</span>;
}
