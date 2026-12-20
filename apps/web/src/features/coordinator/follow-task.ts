import { openTaskLink, type FollowLink } from "@/state/bootstrap";
import { NARROW_QUERY } from "@/state/view-store";
import { fitPhoneSheetToLowerHalf } from "./PhoneSheet";

/** Both kinds of conversation task links open through the same layout intent. */
export const followTask: FollowLink = (id, href, options) => {
  const phone = matchMedia(NARROW_QUERY).matches;
  if (phone) fitPhoneSheetToLowerHalf();
  openTaskLink(id, href, { ...options, whole: phone ? true : options?.whole });
};
