import { RegionSkeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { personalSettings, quietTimes, type SettingDefinition, type SettingValues } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { FieldHint } from '@/components/ui/field';
import { SettingPlaceholder } from '@/components/settings/SettingPlaceholder';
import { SettingSection } from '@/components/settings/SettingSection';
import { SettingRow } from '@/components/settings/SettingRow';
import { SettingReadFailure } from '@/components/settings/SettingReadFailure';
import { SettingControl } from '@/components/settings/SettingControl';
import { ChangeReasonDialog } from '@/components/settings/ChangeReasonDialog';
import { ThemeOptions } from '@/components/settings/ThemeOptions';
import { usePersonalSettings, visibleSettingValue } from '@/data/personal-settings';
import { intentKey, useWriteIntent } from '@/data/write-intent';
import { PushSection } from './PushSection';
import { TelemetrySection } from '@/features/telemetry/Telemetry';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { ReadFailure } from "@/components/ui/loadable";
import { useReadState, useWriteDisabled } from '@/data/queries';
import { useAutomationApproval, useSetAutomationApproval } from '@/features/automations/approval-data';
import { problemText } from '@/features/forms/problem-text';
import { resources } from '@/data/resources';
import { useConnection } from '@/data/connection';
import { useDialogStore } from '@/state/dialog-store';
import { restartGuide } from '@/features/guide/guide-state';
import { howItWorksShown, useHowItWorksShown } from '@/features/chrome/HowItWorks';
import { useGuideScreen } from '@/features/guide/use-guide';
import { desktopShell } from '@/lib/desktop-shell';

/**
 * What one row says and allows while its values are saved, a row of three as a row of one. A change made elsewhere or a
 * save not known is put right here, and a refused save is a toast (data/personal-settings.ts). While one value is saving
 * or not known, the row waits (`locked`); `held` leaves out the saving, for a row whose choice shows at once. Settings are
 * sent only where the shared predicate admits them for the read they were made on.
 */
function useSettingRow(keys: readonly string[]) {
  const { t } = useTranslation('panels');
  const state = usePersonalSettings();
  const intents = keys.map(key => useWriteIntent(intentKey(state.root ?? '', `personal-setting:${key}`, null)));
  const unproven = intents.some(intent => intent.unproven);
  const statuses = intents.map(intent => intent.status);
  const issue = statuses.find(status => status === 'unconfirmed') ?? statuses.find(status => status === 'conflict');
  const saving = statuses.includes('pending');
  const denied = useWriteDisabled(resources.personalSettings(state.root ?? '').queryKey);
  const held = denied || state.status !== 'ready' || issue === 'unconfirmed';
  return { state, held, locked: held || saving,
    status: saving ? t('settings.personal.saving') : undefined,
    error: unproven ? t('forms:writeFailure.unproven') : !saving && issue ? t(`settings.personal.issue.${issue}`) : undefined,
    retry: !unproven && issue === 'unconfirmed' && state.root && <Button variant="quiet"
      onClick={() => void state.load(state.root!, true)}>{t('settings.personal.retry')}</Button> };
}

/** A setting of this person's: the theme from pictures of the page, every other one with its kind's control. */
const PersonalSettingRow = ({ definition }: { definition: SettingDefinition }) =>
  definition.key === 'theme' ? <ThemeRow definition={definition} /> : <ControlRow definition={definition} />;

function ControlRow({ definition }: { definition: SettingDefinition }) {
  const { t } = useTranslation('panels');
  const { state, locked, status, error, retry } = useSettingRow([definition.key]);
  const id = `setting-${definition.key.replaceAll('.', '-')}`;
  const label = t(definition.labelKey);
  const value = visibleSettingValue(definition.key, state) ?? definition.defaultValue;
  // A yes or no is a switch and stays beside the name; a choice can run long.
  const layout = definition.kind === 'select' ? 'drop' : 'control';
  return <SettingRow id={id} label={label} layout={layout}
    hint={definition.helpKey ? t(definition.helpKey) : undefined} status={status} error={error}>
    {/* On a phone the way to read again stands under the control. */}
    <div className={cn('flex min-w-0 items-center gap-2 narrow:flex-col-reverse', layout === 'drop' ? 'narrow:items-stretch' : 'narrow:items-end')}>
      {retry}
      <SettingControl definition={definition} id={id} value={value} label={label}
        disabled={locked}
        optionLabel={(optionLabelKey) => t(optionLabelKey)} onChange={(next) => void state.save(definition.key, next)} />
    </div>
  </SettingRow>;
}

/**
 * The theme, chosen from pictures of the page as in setup and usable while it saves as there: the page shows the pick at
 * once, so no saving line moves the pictures.
 */
function ThemeRow({ definition }: { definition: SettingDefinition }) {
  const { t } = useTranslation('panels');
  const { state, held, error, retry } = useSettingRow([definition.key]);
  const id = 'setting-theme';
  const label = t(definition.labelKey);
  const hint = definition.helpKey ? t(definition.helpKey) : undefined;
  return <SettingRow id={id} group label={label} hint={hint} error={error} layout="field" className="items-start">
    <div className="flex flex-col-reverse items-end gap-2">
      {retry}
      <ThemeOptions labelledBy={`${id}-label`} describedBy={hint ? `${id}-hint` : undefined} value={visibleSettingValue(definition.key, state)}
        disabled={held} onPick={next => void state.save(definition.key, next)} className="w-full" />
    </div>
  </SettingRow>;
}

const QUIET_KEYS = ['push.quiet', 'push.quietFrom', 'push.quietTo'];
const quietTimeOptions = quietTimes.map(time => <option key={time} value={time}>{time}</option>);
/** A quiet time not read yet: what its definition says it starts as. */
const quietTime = (key: string, values: SettingValues) => String(values[key] ?? personalSettings.find(item => item.key === key)?.defaultValue);

function QuietHoursRow() {
  const { t } = useTranslation('panels');
  const { state, locked, status, error, retry } = useSettingRow(QUIET_KEYS);
  const enabled = state.values['push.quiet'] === true;
  const save = (key: string, value: string | boolean) => state.save(key, value);
  // In a narrow list the switch stays beside the name and the two times stand under the words.
  const times = <div className="flex items-center gap-2 @max-[32rem]/setting-list:order-2 @max-[32rem]/setting-list:basis-full">
    <NativeSelect variant="field" className="w-24" aria-label={t('settings.personal.quietFrom')}
      value={quietTime('push.quietFrom', state.values)} disabled={locked || !enabled}
      onChange={event => void save('push.quietFrom', event.target.value)}>
      {quietTimeOptions}
    </NativeSelect>
    <span aria-hidden="true">{t('settings.personal.quietSeparator')}</span>
    <NativeSelect variant="field" className="w-24" aria-label={t('settings.personal.quietTo')}
      value={quietTime('push.quietTo', state.values)} disabled={locked || !enabled}
      onChange={event => void save('push.quietTo', event.target.value)}>
      {quietTimeOptions}
    </NativeSelect>
  </div>;
  return <SettingRow id="setting-push-quiet" label={t('settings.personal.quiet')}
    hint={t('settings.personal.quietHelp')}
    status={status} error={error}>
    <div className="flex items-center gap-4 @max-[32rem]/setting-list:contents">
      {retry}
      {times}
      <Switch id="setting-push-quiet" aria-label={t('settings.personal.quiet')} checked={enabled}
        disabled={locked} onCheckedChange={value => void save('push.quiet', value)}
        className="@max-[32rem]/setting-list:ms-auto" />
    </div>
  </SettingRow>;
}

/**
 * The getting-started guide, kept on this browser: shown again from its first screen (restartGuide), settings closed.
 * Offered on a computer's screen alone, where that guide is shown (useGuideScreen).
 */
function GuideRow() {
  const { t } = useTranslation('panels');
  if (useGuideScreen() !== "computer") return null;
  return <SettingRow id="setting-guide" group label={t('settings.personal.guide')} hint={t('settings.personal.guideHelp')}>
    {/* Named by its own words ("Show again"), the row's name said after it: the row's label names the setting, not the press. */}
    <Button variant="outline" aria-describedby="setting-guide-label" onClick={() => useDialogStore.getState().close(restartGuide)}>
      {t('settings.personal.guideShow')}</Button>
  </SettingRow>;
}

/** How it works in the bar, kept on this browser: its card hides it, and this switch shows it again. */
function HowItWorksRow() {
  const { t } = useTranslation('panels');
  const shown = useHowItWorksShown();
  return <SettingRow id="setting-how-it-works" label={t('settings.personal.howItWorks')} hint={t('settings.personal.howItWorksHelp')}>
    <Switch id="setting-how-it-works" aria-label={t('settings.personal.howItWorks')} checked={shown}
      onCheckedChange={value => { howItWorksShown.set(value); }} />
  </SettingRow>;
}

/** Global default for whether edits to running automations need approval; asks for a change reason before saving. */
function AutomationEditApprovalRow() {
  const { t } = useTranslation(['panels', 'automations']);
  const approval = useAutomationApproval(null);
  const save = useSetAutomationApproval(null);
  const writeDisabled = useWriteDisabled();
  const [pending, setPending] = useState<'manual' | 'auto' | null>(null);
  if (approval.isError) {
    return <div data-global-automation-approval="error">
      <SettingReadFailure what={t('automations:approval.readFailed')} error={approval.error} retry={() => void approval.refetch()} />
    </div>;
  }
  if (approval.isPending) {
    return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={1} /></SettingPlaceholder>;
  }
  const current = approval.data?.editApproval.effective ?? 'manual';
  const locked = writeDisabled || save.isPending;
  const label = t('automations:approval.globalLabel');
  return <SettingRow id="setting-automation-edit-approval" label={label}
    hint={t('automations:approval.globalHint')}
    status={save.isPending ? t('panels:settings.personal.saving') : undefined}>
    <span data-global-automation-approval={current}>
      <Switch id="setting-automation-edit-approval" aria-label={label} checked={current === 'manual'} disabled={locked}
        onCheckedChange={on => {
          const next = on ? 'manual' : 'auto';
          if (next === current) return;
          save.reset();
          setPending(next);
        }} />
    </span>
    {pending && (
      <ChangeReasonDialog
        title={t('automations:approval.globalDialogTitle')}
        description={<p className="m-0 text-sm text-muted">
          {t(`automations:approval.${current}`)} → {t(`automations:approval.${pending}`)}
        </p>}
        confirmLabel={t('automations:approval.dialogConfirm')}
        cancelLabel={t('automations:cancel')}
        pending={save.isPending}
        error={save.isError ? problemText(save.error) : undefined}
        dialogData={{ 'data-global-automation-approval-confirm': pending }}
        confirmData={{ 'data-global-automation-approval-confirm-yes': '' }}
        onCancel={() => { save.reset(); setPending(null); }}
        onConfirm={reason => save.mutate({ approval: pending, reason }, { onSuccess: () => setPending(null) })}
      />
    )}
  </SettingRow>;
}

/** Whether this person's values are still being read: their rows stand as placeholders meanwhile. */
const usePersonalLoading = () => usePersonalSettings(state => state.status === 'idle' || state.status === 'loading');

/** What the tabs of these values (General, Notifications) show when a read fails. */
function PersonalReadState() {
  const { t } = useTranslation('panels');
  const state = usePersonalSettings();
  // Read again and not read, the last settings read stay shown and in use; out of reach that is the progress line's.
  const read = useReadState(resources.personalSettings(state.root ?? '').queryKey);
  const offline = useConnection((connection) => connection.offline);
  const reloadFailed = state.status === 'ready' && !!read.error && !read.fetching && !offline;
  return <>
    {state.status === 'error' && <ReadFailure what={t('settings.personal.loadError')} error={state.loadError ?? undefined}
      retry={state.root ? () => void state.load(state.root!, true) : undefined} />}
    {reloadFailed && <ReadFailure what={t('settings.personal.reloadFailed')} error={read.error} note={t('settings.personal.previousShown')}
      retry={read.retry} />}
  </>;
}

const shown = (definitions: readonly SettingDefinition[]) => definitions.filter(item => item.owner === 'person' && !item.hidden);

function DesktopConnectionRow() {
  const shell = desktopShell();
  const { t } = useTranslation('panels');
  const [failed, setFailed] = useState(false);
  if (!shell) return null;
  const open = async () => {
    setFailed(false);
    try {
      await shell.openConnectionSettings();
    } catch {
      setFailed(true);
    }
  };
  return <SettingRow id="desktop-connection" label={t('settings.desktopConnection.label')}
    error={failed ? t('settings.desktopConnection.openFailed') : undefined}>
    <Button variant="outline" aria-describedby="desktop-connection-label" onClick={() => void open()}>
      {t('settings.desktopConnection.change')}
    </Button>
  </SettingRow>;
}

/**
 * General, in four groups: how the screen looks, the ways to learn it, what runs or is sent by itself, and this server
 * (the desktop app's connection, then what the dialog adds, `children`: its advanced options, folder, environment file
 * and version).
 */
export function GeneralSettingsTab({ definitions = personalSettings, children }: { definitions?: readonly SettingDefinition[]; children?: ReactNode }) {
  const { t } = useTranslation('panels');
  const loading = usePersonalLoading();
  return <>
    <PersonalReadState />
    <SettingSection id="settings-general-display" title={t('settings.general.display')}>
      {loading ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={2} /></SettingPlaceholder>
        : shown(definitions).filter(item => item.group === 'display').map(item => <PersonalSettingRow key={item.key} definition={item} />)}
    </SettingSection>
    <SettingSection id="settings-general-guide" title={t('settings.general.guide')}>
      <GuideRow />
      <HowItWorksRow />
    </SettingSection>
    <SettingSection id="settings-general-data" title={t('settings.general.data')}>
      <AutomationEditApprovalRow />
      <TelemetrySection />
    </SettingSection>
    <SettingSection id="settings-general-server" title={t('settings.general.server')}>
      <DesktopConnectionRow />
      {children}
    </SettingSection>
  </>;
}

const TIMING_KEYS = ['push.awayAfter', 'push.quiet'];
/**
 * Notifications, in the order they are set up: the devices that receive them (nothing arrives until one is registered),
 * what is told, then when it is held back.
 */
export function NotificationSettingsTab({ definitions = personalSettings }: {
  definitions?: readonly SettingDefinition[];
}) {
  const { t } = useTranslation('panels');
  const notifications = shown(definitions).filter(item => item.group === 'notifications');
  const hasQuietHours = definitions.some(item => item.key === 'push.quiet');
  const loading = usePersonalLoading();
  return <div>
    <PersonalReadState />
    <SettingSection id="settings-notifications" title={t('settings.personal.pushDevices')}>
      <PushSection />
    </SettingSection>
    <SettingSection id="settings-notification-events" title={t('settings.personal.pushEvents')}>
      {loading ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>
        : notifications.filter(item => !TIMING_KEYS.includes(item.key)).map(item => <PersonalSettingRow key={item.key} definition={item} />)}
    </SettingSection>
    <SettingSection id="settings-notification-timing" title={t('settings.personal.pushTiming')}>
      {notifications.filter(item => item.key === 'push.awayAfter').map(item => <PersonalSettingRow key={item.key} definition={item} />)}
      {hasQuietHours && <QuietHoursRow />}
    </SettingSection>
  </div>;
}
