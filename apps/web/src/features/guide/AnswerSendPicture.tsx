import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Box, TONES } from "./RolesPicture";

/**
 * An answer going from you to the coordinator, drawn small in a guide balloon's colours and played over and over: the
 * send's plane leaves you, travels the line and reaches the coordinator, which lights as it arrives. The boxes and names
 * are those of who does what (RolesPicture). The balloon's words say the same, so the picture is hidden from a screen
 * reader. It stands over the buttons over the input, so a press on it stops there rather than reaching them. With
 * motion reduced it stands still with the plane by you (styles/parts.css).
 */
export function AnswerSendPicture() {
  const { t } = useTranslation("reader");
  const c = TONES.balloon;
  const name = (role: "you" | "coordinator") => t(`reportFeed.row.tag.${role}`);
  return <div aria-hidden="true" data-guide-answer-send className="pointer-events-auto flex items-center justify-center gap-1 py-1.5 text-xs">
    <Box c={c} title={name("you")} />
    <span className="relative flex h-5 w-16 flex-none items-center">
      <span className={`w-full border-t border-dashed ${c.line}`} />
      <span className="absolute end-0 size-1.5 -translate-y-px rotate-45 border-t border-e border-bg/50" />
      <Icon name="plane" data-guide-answer-plane className="absolute start-0 size-4 stroke-[2.25] text-bg" />
    </span>
    <span data-guide-answer-to className="rounded-md"><Box c={c} title={name("coordinator")} /></span>
  </div>;
}
