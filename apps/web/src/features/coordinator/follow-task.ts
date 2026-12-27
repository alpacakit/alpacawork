import { openTaskLink, type FollowLink } from "@/state/bootstrap";
import { isNarrow } from "@/state/view-store";
import { fitPhoneSheetToLowerHalf } from "./PhoneSheet";

/** Leave room behind the conversation for the destination a link opens. */
export function makeRoomForTarget() {
  const phone = isNarrow();
  if (phone) fitPhoneSheetToLowerHalf();
  return phone;
}

/** Both kinds of conversation task links open through the same layout intent. */
export const followTask: FollowLink = (id, href, options) => {
  const phone = makeRoomForTarget();
  openTaskLink(id, href, { ...options, whole: phone ? true : options?.whole });
};
