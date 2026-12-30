import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { canAnimate, duration, easing, reducedMotion } from "@/lib/motion";
import { VerdictSquare } from "@/features/reader/VerdictSquare";
import { CHECK_MARK, checkTone, type CheckLook } from "./check-look";
import { Icon } from "./icon";

/** Every ring turns from the same moment, so rings one under another turn as one and a ring drawn anew goes on where it was. */
const turnTogether = (ring: Element | null) => { for (const turning of ring?.getAnimations?.() ?? []) turning.startTime = 0; };

function Glyph({ look, square, className }: { look: CheckLook; square?: "sm"; className?: string }) {
  if (look === "ok" || look === "ng") return <VerdictSquare kind={look} size={square} />;
  // The turning ring every work under way has (automations' ResultMark).
  if (look === "checking") return <span ref={turnTogether} className="inline-flex flex-none text-working motion-safe:animate-spin-slow"><Icon name="pending" aria-hidden="true" className={className} /></span>;
  return <Icon name={CHECK_MARK[look]} aria-hidden="true" className={cn(className, checkTone(look))} />;
}

/** Only a verdict grows into place and shrinks out of it: a ring and the circle it takes the place of are one shape. */
const small = (look: CheckLook) => look === "ok" || look === "ng" ? { transform: "scale(0.6)" } : {};

/**
 * A check's mark, and the one owner of how it turns into another: the old one goes as the new one comes, on the same
 * spot. Neither takes room of its own, so nothing round it moves. Where the same mark comes to stand for another check,
 * give it that check's key. `named` where no words beside it say its state.
 */
export function CheckMark({ look, square, className, named }: { look: CheckLook; square?: "sm"; className?: string; named?: boolean }) {
  const { t } = useTranslation("reader");
  const [seen, setSeen] = useState<{ look: CheckLook; turn: number; was?: CheckLook }>({ look, turn: 0 });
  if (seen.look !== look) setSeen({ look, turn: seen.turn + 1, was: seen.look });
  const coming = useRef<HTMLSpanElement>(null), going = useRef<HTMLSpanElement>(null);
  const { turn, was } = seen;
  useLayoutEffect(() => {
    if (!was) return;
    const settle = () => setSeen((now) => now.turn === turn ? { look: now.look, turn } : now);
    if (!canAnimate(coming.current) || !canAnimate(going.current)) { settle(); return; }
    const still = reducedMotion(), fade = { duration: duration("fast"), easing: "linear" };
    const moves = [
      coming.current.animate([{ opacity: 0 }, { opacity: 1 }], fade),
      going.current.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "none", ...!still && small(was) }], { ...fade, fill: "forwards" }),
    ];
    if (!still && small(look).transform) moves.push(coming.current.animate([small(look), { transform: "none" }], { duration: duration("base"), easing: easing("pop") }));
    void Promise.all(moves.map((move) => move.finished)).then(settle, () => {});
    return () => { for (const move of moves) move.cancel(); };
  }, [turn, was, look]);
  const word = named ? t(`turns.checklist.status.${look}`) : undefined;
  return (
    <span data-check-mark={look} className="relative inline-flex flex-none" {...(word ? { role: "img", "aria-label": word, title: word } : { "aria-hidden": true })}>
      {was && <span key={turn - 1} ref={going} aria-hidden="true" className="absolute inset-0 flex items-center justify-center"><Glyph look={was} square={square} className={className} /></span>}
      <span key={turn} ref={coming} className="inline-flex"><Glyph look={look} square={square} className={className} /></span>
    </span>
  );
}
