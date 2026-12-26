import { workspaceWriteBasis } from './connection';
import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { pushSubscriptionSchema, pushSubscribeResponseSchema, pushUnsubscribeResponseSchema, type NotificationSubscription, type PushDevice } from "@alpacawork/contract";
import { taskAtAddress } from "@/domain/tasks";
import { openSettings, settingsAt, useDialogStore } from "@/state/dialog-store";
import { focusRun, openAutomation } from "@/features/automations/open";
import { OPENED_RUN_KEY, readOpenAutomation, readOpenedRun } from "@/features/automations/place";
import { writeUrlValue } from "@/state/screen-settings";
import { useViewStore } from "@/state/view-store";
import { api, taskIndex } from "./queries";
import { useWorkspaceStore } from "./workspace-store";
import { resources } from "./resources";
import { ApiError } from "./client";
import { i18n } from "@alpacawork/i18n";
import { desktopShell } from "@/lib/desktop-shell";
import { notify, recordFailure } from "@/lib/notify";

/**
 * Web Push from this browser: the Service Worker that shows
 * the notifications, this browser's subscription with serve, and the registered
 * devices. Push needs a secure context, a Service Worker and the Push API; an
 * iPhone has them only as a Home Screen web app.
 */
export const pushSupported = () =>
  !desktopShell() && typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof window !== "undefined" && "PushManager" in window && "Notification" in window;

/** Registered once at start-up; nothing else depends on it, so a failure is only logged. */
export function registerServiceWorker() {
  // In the desktop app a failed page load hands recovery to its waiting screen.
  if (desktopShell() || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch((error: unknown) => recordFailure(error, "service worker registration"));
}

/** A push about the settings names their page as the URL does (`/?settings=host`). */
const openSettingsPage = (address: unknown) => {
  const page = typeof address === "string" ? settingsAt(address) : null;
  if (page?.kind === "settings") openSettings(page.tab);
  else if (page) useDialogStore.getState().openProject(page.project);
};

/**
 * A tapped notification asks the open window to move to its task, its automation, or the settings tab it names
 * (sw.js `notificationclick`). A window the tap opened shows its URL as any other, and reads the run it names from it once.
 */
export function useOpenFromNotification() {
  const store = useWorkspaceStore();
  useEffect(() => {
    const url = new URLSearchParams(location.search), automation = readOpenAutomation(url), run = readOpenedRun(url);
    writeUrlValue(OPENED_RUN_KEY, null);
    if (automation && run !== undefined) focusRun(automation.id, run);
  }, []);
  useEffect(() => {
    const open = (taskAddress: unknown, settings: unknown, search: unknown) => {
      const url = new URLSearchParams(typeof search === "string" ? search : ""), automation = readOpenAutomation(url);
      if (automation) {
        openAutomation(automation.id, automation.pane, readOpenedRun(url));
        return;
      }
      openSettingsPage(settings);
      // Open a task by its address even when it belongs to a different project than the one in view.
      const task = typeof taskAddress === "string" ? taskAtAddress(taskAddress, taskIndex(store.getState().tasks)) : undefined;
      if (task) useViewStore.getState().openTask(task.id, { reader: true });
    };
    const desktop = desktopShell();
    if (desktop) return desktop.notifications?.onOpen(path => {
      const url = new URL(path, location.href);
      if (url.origin === location.origin) open(url.searchParams.get("task"), url.searchParams.get("settings"), url.search);
    });
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; search?: unknown; settings?: unknown; task?: unknown } | null;
      if (data?.type === "open-task") open(data.task, data.settings, data.search);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [store]);
}

/** The browser and the platform a user agent names; an iPad's Safari calls itself a Mac's, but a Mac has no touch screen. */
function deviceOf(userAgent: string) {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /OPR\//.test(userAgent) ? "Opera" : /Firefox\//.test(userAgent) ? "Firefox"
    : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "Browser";
  const platform = /Android/.test(userAgent) ? "Android" : /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) || /Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1 ? "iPad"
    : /Macintosh/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /Linux/.test(userAgent) ? "Linux" : "";
  return { browser, platform };
}
/** A short name for the device list, from the user agent: browser and platform. */
export function deviceLabel(userAgent = navigator.userAgent): string {
  const { browser, platform } = deviceOf(userAgent);
  return platform ? `${browser} · ${platform}` : browser;
}
/** Whether a registered device is a phone or a tablet, by the name it was registered with (`deviceLabel`). */
export const isPhone = (device: PushDevice) => /· (?:iPhone|iPad|Android)$/.test(device.label);
/** Which way out this browser has while it cannot notify, or while its notifications are blocked. */
export function pushRemedy(blocked: boolean): "insecure" | "homeScreen" | "unsupported" | "denied.ios" | "denied.safari" | "denied.site" {
  const { browser, platform } = deviceOf(navigator.userAgent), ios = platform === "iPhone" || platform === "iPad";
  if (blocked) return ios ? "denied.ios" : browser === "Safari" ? "denied.safari" : "denied.site";
  return !window.isSecureContext ? "insecure" : ios ? "homeScreen" : "unsupported";
}

export function usePushDevices(enabled = true) {
  return useQuery({ ...resources.pushDevices(), enabled });
}

function applicationServerKey(key: string): Uint8Array<ArrayBuffer> {
  const padded = key + "=".repeat((4 - (key.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}
export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}
/** What starting or stopping push on this browser is known by while it runs (the guide waits for it to end). */
export const PUSH_CHANGE = ["push-change"] as const;
/** Ask permission, subscribe with serve's key, and register the subscription. */
export function useSubscribePush() {
  const client = useQueryClient();
  const register = async (subscription: NotificationSubscription, label: string) => {
    await api.request("notify/subscribe", pushSubscribeResponseSchema, undefined, { subscription, label }, undefined, workspaceWriteBasis());
    await client.invalidateQueries({ queryKey: resources.pushDevices().queryKey });
  };
  return useMutation({ mutationKey: PUSH_CHANGE, meta: { errorToast: false },
    onError: error => notify.failure(error, { about: "push subscribe", text: error instanceof ApiError ? undefined : i18n.t("panels:push.subscribeFailed") }),
    mutationFn: async () => {
      const desktop = desktopShell()?.notifications;
      if (desktop) {
        await register({ kind: "desktop", token: desktop.token }, desktop.deviceName || i18n.t("panels:push.desktopDevice"));
        return { permission: "granted" as const };
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return { permission };
      const registration = await navigator.serviceWorker.ready;
      const { key } = await client.fetchQuery(resources.pushKey());
      const subscription = (await registration.pushManager.getSubscription())
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(key) });
      await register(pushSubscriptionSchema.parse(subscription.toJSON()), deviceLabel());
      return { permission, endpoint: subscription.endpoint };
    } });
}
/** Remove a device from serve; for this browser, also drop its subscription. */
export function useUnsubscribePush() {
  const client = useQueryClient();
  return useMutation({ mutationKey: PUSH_CHANGE, meta: { errorToast: false },
    onError: error => notify.failure(error, { about: "push unsubscribe", text: error instanceof ApiError ? undefined : i18n.t("panels:push.unsubscribeFailed") }),
    mutationFn: async (device: Pick<PushDevice, "id"> & { own?: PushSubscription | null }) => {
    if (device.own) await device.own.unsubscribe();
    await api.request("notify/unsubscribe", pushUnsubscribeResponseSchema, undefined, { id: device.id }, undefined, workspaceWriteBasis());
    await client.invalidateQueries({ queryKey: resources.pushDevices().queryKey });
  } });
}
