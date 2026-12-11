import { openTaskLink } from "@/state/bootstrap";
import { NARROW_QUERY } from "@/state/view-store";
import { fitPhoneSheetToLowerHalf } from "./PhoneSheet";

/** Both kinds of conversation task links open through the same layout intent. */
export function followTask(id: string, href?: string) {
  const phone = matchMedia(NARROW_QUERY).matches;
  if (phone) fitPhoneSheetToLowerHalf();
  openTaskLink(id, href, phone ? true : undefined);
}
