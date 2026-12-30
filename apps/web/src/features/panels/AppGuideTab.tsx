import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { SettingList } from "@/components/settings/SettingList";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingSection } from "@/components/settings/SettingSection";
import { CopyButton } from "@/components/ui/copy-button";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { PendingRegion } from "@/components/ui/loadable";
import { Pre } from "@/components/ui/pre";
import { QrCode } from "@/components/ui/qr-code";
import { textClip } from "@/lib/clipboard";
import { useMobileAccess } from "@/data/mobile-access";
import { isPhone, usePushDevices } from "@/data/push";
import { useSteadyControl } from "@/lib/steady-control";
import { cn } from "@/lib/utils";

/** The command a person runs when they set the URL up without an AI; its placeholder is the same in every language. */
const PUBLIC_HOST_COMMAND = "alpacawork setup --yes --public-host <host>";

/**
 * How to open alpacawork on a phone, read on the computer: one numbered way from the VPN to the phone's notifications.
 * Only the running server's published URL can become a QR code; until it has one, the second step is how to get it.
 */
export function AppGuideTab() {
  const { t } = useTranslation("panels");
  const connection = useMobileAccess();
  const devices = usePushDevices();
  // Each opening reads the URL again: the steps keep the shape of the last answer meanwhile, and are first drawn once
  // there is one, so nothing below them moves when it comes.
  const answer = connection.isError ? undefined : connection.data ?? connection.last;
  const serving = answer?.status === "serving" ? answer : null;
  const publicUrl = serving?.publicUrl;
  if (connection.isLoading) return <SettingPlaceholder><PendingRegion pending shape="settingRows" /></SettingPlaceholder>;
  return <div data-app-guide>
    <SettingSection id="app-guide-phone" title={t("settings.apps.phoneTitle")} note={<>{t("settings.apps.phoneLead")}<span className="block">{t("settings.apps.keepAwake")}</span></>} spaced>
      <SettingList as="ol">
        <Step number={1} title={t("settings.apps.vpnTitle")} end={<OutLink href="https://tailscale.com/download">{t("settings.apps.vpnLink")}</OutLink>}>
          <FieldHint>{t("settings.apps.vpnBody")}</FieldHint>
        </Step>
        <Step number={2} title={t("settings.apps.askTitle")} end={publicUrl && <Ready />}>
          {!publicUrl && <GetUrl connection={connection} answer={answer} />}
        </Step>
        <Step number={3} title={t("settings.apps.scanTitle")}>
          {serving && <FieldHint>{t(publicUrl ? "settings.apps.scanBody" : "settings.apps.scanLater")}</FieldHint>}
          {publicUrl && <Scan url={publicUrl} current={!!connection.data} />}
        </Step>
        <Step number={4} title={t("settings.apps.installTitle")}>
          {/* Both stay shown, since the PC reading this cannot tell which phone the reader holds. */}
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm text-muted [word-break:auto-phrase]">
            <dt>{t("settings.apps.installIos")}</dt>
            <dd className="m-0"><Trans t={t} i18nKey="settings.apps.installIosBody" components={{ ui: <UiName /> }} /></dd>
            <dt>Android</dt>
            <dd className="m-0"><Trans t={t} i18nKey="settings.apps.installAndroidBody" components={{ ui: <UiName /> }} /></dd>
          </dl>
        </Step>
        <Step number={5} title={t("settings.apps.notifyTitle")} end={devices.data?.devices.some(isPhone) && <Ready />}>
          <FieldHint><Trans t={t} i18nKey="settings.apps.notifyBody" components={{ ui: <UiName /> }} values={{
            settings: t("settings.title"), notifications: t("settings.tabs.notifications"), subscribe: t("push.subscribe") }} /></FieldHint>
        </Step>
      </SettingList>
    </SettingSection>
  </div>;
}

/** The state of a step the server knows is done: it has its URL, or a phone is registered for notifications. */
function Ready() {
  const { t } = useTranslation("panels");
  return <span className="flex items-center gap-1 text-sm text-done"><Icon name="done" aria-hidden="true" className="size-4" />{t("settings.apps.askReady")}</span>;
}

/** An AI on the PC makes the URL from one pasted instruction; the way without an AI is folded under it. */
function GetUrl({ connection, answer }: { connection: ReturnType<typeof useMobileAccess>; answer: ReturnType<typeof useMobileAccess>["data"] }) {
  const { t } = useTranslation("panels");
  // The server may already have a URL: how to get one is shown only once it is known to have none.
  if (!answer && (connection.isPending || connection.isFetching)) return <FieldHint role="status">{t("settings.apps.checking")}</FieldHint>;
  if (answer?.status !== "serving") return <SettingFailure what={t("settings.apps.readError")} retry={() => void connection.refetch()} />;
  const prompt = t("settings.apps.askPrompt");
  return <div>
    <FieldHint>{t("settings.apps.askBody")}</FieldHint>
    <Pre data-ask-prompt className="font-sans">{prompt}</Pre>
    <CopyButton words label={t("settings.apps.copyPrompt")} clip={() => textClip(prompt)} />
    <Disclosure className="mt-2 text-sm text-muted" summary={t("settings.apps.manualTitle")}>
      <p className="mt-type-close">{t("settings.apps.manualBody")}</p>
      <div className="flex items-center gap-2">
        <Pre className="min-w-0 flex-1">{PUBLIC_HOST_COMMAND}</Pre>
        <CopyButton clip={() => textClip(PUBLIC_HOST_COMMAND)} label={t("settings.apps.copyCommand")} className="flex-none" />
      </div>
      <p className="mb-type-close">{t("settings.apps.manualHost")}</p>
      <OutLink href="https://tailscale.com/docs/features/tailscale-serve">{t("settings.apps.manualLink")}</OutLink>
    </Disclosure>
  </div>;
}

/**
 * While the URL is read again the code and the link keep their room, out of reach at once and unseen once that lasts:
 * a reading that ends soon does not blink them (useSteadyControl).
 */
function Scan({ url, current }: { url: string; current: boolean }) {
  const { t } = useTranslation("panels");
  const { disabled: unread } = useSteadyControl(!current);
  return <div data-mobile-url inert={!current} className={cn("mt-2 flex flex-wrap items-center gap-x-4 gap-y-2", unread && "invisible")}>
    <QrCode value={url} label={t("settings.apps.qrLabel")} className="size-36" />
    <div className="flex min-w-0 items-center gap-1 text-sm">
      <a href={url} target="_blank" rel="noreferrer" className="min-w-0 [overflow-wrap:anywhere]">{url}</a>
      <CopyButton clip={() => textClip(url)} label={t("settings.apps.copyUrl")} className="shrink-0" />
    </div>
  </div>;
}

function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="text-sm">{children}</a>;
}

/** A button or menu the reader presses, set in the pressed words' weight instead of quotation marks. */
function UiName({ children }: { children?: ReactNode }) {
  return <b className="font-semibold text-ink">{children}</b>;
}

/** A step as a row of the settings list: its number and its title share the first line, at one height in every step. */
function Step({ number, title, end, children }: { number: number; title: string; end?: ReactNode; children?: ReactNode }) {
  return <li className="row-inset flex min-w-0 gap-3 py-3">
    <span aria-hidden="true" className="flex h-7 flex-none items-center">
      <span className="flex size-6 items-center justify-center rounded-full border border-line text-sm tabular-nums">{number}</span>
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="m-0 text-base font-normal [word-break:auto-phrase]">{title}</h3>{end}
      </div>
      {children}
    </div>
  </li>;
}
