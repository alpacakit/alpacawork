import { useEffect, useState } from "react";
import type { PushDevice } from "@alpacawork/contract";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingGroup } from "@/components/settings/SettingGroup";
import { SettingList } from "@/components/settings/SettingList";
import { SettingReadFailure } from "@/components/settings/SettingReadFailure";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { useReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton, useHoldsOpening } from "@/components/ui/skeleton";
import { currentSubscription, pushRemedy, pushSupported, usePushDevices, useSubscribePush, useUnsubscribePush } from "@/data/push";
import { formatNoticeTime } from "@/domain/time";
import { desktopShell } from "@/lib/desktop-shell";
import { recordFailure } from "@/lib/notify";

type Permission = "default" | "granted" | "denied";
/**
 * The current device's notification switch and the registered devices that can be removed here.
 */
export function PushSection() {
  const { t, i18n } = useTranslation("panels");
  const desktop = desktopShell();
  const native = desktop?.notifications;
  const web = pushSupported();
  const supported = !!native || web;
  const [permission, setPermission] = useState<Permission>(() => web ? Notification.permission : "default");
  // undefined: not read yet; null: this browser has no subscription.
  const [own, setOwn] = useState<PushSubscription | null | undefined>(web ? undefined : null);
  // A read that fails counts as no subscription; its failure is recorded whether or not the answer is still wanted.
  const readOwn = (isCurrent: () => boolean = () => true) => currentSubscription().then((subscription) => { if (isCurrent()) setOwn(subscription); }, (error: unknown) => {
    recordFailure(error, "push subscription read");
    if (isCurrent()) setOwn(null);
  });
  useEffect(() => {
    if (!web) return;
    let cancelled = false;
    void readOwn(() => !cancelled);
    return () => { cancelled = true; };
  }, [web]);
  const devices = usePushDevices(supported);
  const devicesFailure = useReadFailure(devices);
  // The row's hint, its button and the devices are one answer, read in two parts. A page no worker runs for yet may never
  // be told its subscription (currentSubscription), so that is not waited for.
  useHoldsOpening(supported && (own === undefined && !!navigator.serviceWorker.controller || !devices.data && !devicesFailure.failed));
  const subscribe = useSubscribePush();
  const unsubscribe = useUnsubscribePush();
  // Another device cannot be registered again from here, so its removal asks first.
  const [removing, setRemoving] = useState<PushDevice | null>(null);
  const busy = subscribe.isPending || unsubscribe.isPending;
  const start = () => subscribe.mutate(undefined, {
    onSuccess: (result) => { setPermission(result.permission); if (result.endpoint) void readOwn(); },
  });
  const browserSubscription = (device: PushDevice) => "endpoint" in device && own?.endpoint === device.endpoint ? own : null;
  const isOwn = (device: PushDevice) => devices.data?.desktopDeviceId === device.id || !!browserSubscription(device);
  const ownDevice = devices.data?.devices.find(isOwn);
  const removeDevice = (device: PushDevice) => {
    const subscription = browserSubscription(device);
    unsubscribe.mutate({ id: device.id, own: subscription }, { onSuccess: () => { if (subscription) setOwn(null); } });
  };
  const hint = !supported ? (desktop ? t("push.unsupportedDesktop") : t(`push.${pushRemedy(false)}`, { phone: t("settings.tabs.apps") }))
    : permission === "denied" ? t(`push.${pushRemedy(true)}`)
    : ownDevice ? (native ? t("push.desktopSubscribed") : t("push.subscribed"))
    : native ? t("push.desktopHint") : t("push.hint", { events: t("settings.personal.pushEvents") });
  return <>
    <SettingList><SettingRow id="push-this-device" group label={t("push.title")} hint={hint} layout="action">
      {supported && permission !== "denied" && own !== undefined && devices.data && (ownDevice
        ? <Button variant="outline" disabled={busy} onClick={() => removeDevice(ownDevice)}>{t("push.unsubscribe")}</Button>
        : <Button disabled={busy} onClick={start}>{t("push.subscribe")}</Button>)}
    </SettingRow></SettingList>
    {/* One row per registered device; with none, one row that says so. This device is removed by the row above. */}
    {supported && <SettingGroup title={t("push.devices")}>
      {!devices.data && devicesFailure.failed && <SettingReadFailure what={t("push.devicesError")}
        error={devicesFailure.error} retry={devicesFailure.retry} />}
      {/* The list keeps one row's room until it is read, so what follows does not move down when it comes. */}
      {!devices.data && !devicesFailure.failed && <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={1} /></SettingPlaceholder>}
      {devices.data && (devices.data.devices.length ? devices.data.devices.map((device) => (
        <SettingRow key={device.id} id={`push-device-${device.id}`} group label={device.label}
          hint={[isOwn(device) ? t("push.thisDevice") : null, t("push.registeredAt", { time: formatNoticeTime(device.created_at, i18n.language) })].filter(Boolean).join(" · ")}>
          {!isOwn(device) && <Button variant="outline" disabled={busy} aria-describedby={`push-device-${device.id}-label`} onClick={() => setRemoving(device)}>
            {t("push.remove")}
          </Button>}
        </SettingRow>
      )) : <div data-push-none className="row-inset flex min-h-13 items-center text-sm text-muted narrow:min-h-14">{t("push.none")}</div>)}
    </SettingGroup>}
    <Dialog open={removing !== null} onOpenChange={open => { if (!open) setRemoving(null); }}>
      {removing && <DialogContent data-push-remove>
        <DialogHeading title={t("push.removeConfirm.title", { device: removing.label })} description={t("push.removeConfirm.description")} />
        <DialogBody><DialogFooter>
          <DialogClose asChild><Button variant="outline">{t("push.removeConfirm.cancel")}</Button></DialogClose>
          <Button onClick={() => { removeDevice(removing); setRemoving(null); }}>{t("push.remove")}</Button>
        </DialogFooter></DialogBody>
      </DialogContent>}
    </Dialog>
  </>;
}
