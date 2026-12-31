import { deviceValue, useDeviceValue } from "@/lib/device-storage";

/** Whether the project menu offers How to use, kept on this browser: shown until the person hides it in settings (General). */
export const howItWorksShown = deviceValue<boolean>("alpacawork.howItWorks", {
  read: (raw) => raw === "hidden" ? false : raw === "shown" ? true : null,
  write: (shown) => shown ? "shown" : "hidden",
}, true);

export const useHowItWorksShown = () => useDeviceValue(howItWorksShown);
