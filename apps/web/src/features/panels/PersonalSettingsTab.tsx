import { RegionSkeleton } from '@/components/ui/skeleton';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useOpeningState } from '@/components/ui/opened-place';
import { useTranslation } from 'react-i18next';
import { personalSettings, quietTimes, type SettingDefinition } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { SettingPlaceholder } from '@/components/settings/SettingPlaceholder';
import { SettingSection } from '@/components/settings/SettingSection';
import { SettingRow } from '@/components/settings/SettingRow';
import { SettingControl } from '@/components/settings/SettingControl';
import { ThemeOptions } from '@/components/settings/ThemeOptions';
import { usePersonalSettings, visibleSettingValue } from '@/data/personal-settings';
import { intentKey, useWriteIntent } from '@/data/write-intent';
import { PushSection } from './PushSection';
import { usePersonalSaveCheck } from './PersonalSaveCheck';
import { TelemetrySection } from '@/features/telemetry/Telemetry';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { SettingFailure } from '@/components/settings/SettingReadFailure';
import { useReadState, useWriteDisabled } from '@/data/queries';
import { WorkspaceBehaviorRows, WorkspacePushRows } from './ScopedSettings';
import { resources } from '@/data/resources';
import { useConnection } from '@/data/connection';
import { useNarrow } from '@/state/view-store';
import { howItWorksShown, useHowItWorksShown } from '@/features/chrome/how-it-works';
import { openCourse } from '@/features/course/course-state';
import { useSteadySend } from '@/data/send-wait';
import { desktopShell } from '@/lib/desktop-shell';

// A new pick can follow a pending save. An unresolved save must be checked first,
// from the recovery notice (on any tab) or, once that is closed, from its row.
function useSettingRow(keys: readonly string[]) {
  const state = usePersonalSettings();
  const intents = keys.map(key => useWriteIntent(intentKey(state.root ?? '', `personal-setting:${key}`, null)));
  const denied = useWriteDisabled(resources.personalSettings(state.root ?? '').queryKey);
  const { disabled: waiting } = useSteadySend(denied || state.status !== 'ready');
  const check = usePersonalSaveCheck(keys);
  return { state, check, held: waiting || intents.some(intent => intent.status === 'unconfirmed') };
}

/** A setting of this person's: the theme from pictures of the page, every other one with its kind's control. */
const PersonalSettingRow = ({ definition }: { definition: SettingDefinition }) =>
  definition.key === 'theme' ? <ThemeRow definition={definition} /> : <ControlRow definition={definition} />;

function ControlRow({ definition }: { definition: SettingDefinition }) {
  const { t } = useTranslation('panels');
  const { state, held, check } = useSettingRow([definition.key]);
  const id = `setting-${definition.key.replaceAll('.', '-')}`;
  const label = t(definition.labelKey);
  const value = visibleSettingValue(definition.key, state) ?? definition.defaultValue;
  // A yes or no is a switch and stays beside the name; a choice can run long.
  const layout = definition.kind === 'select' || definition.kind === 'timeZone' ? 'drop' : 'control';
  return <SettingRow id={id} label={label} layout={layout} error={check}
    hint={definition.helpKey ? t(definition.helpKey) : undefined}>
    <SettingControl definition={definition} id={id} value={value} label={label}
      disabled={held}
      optionLabel={(optionLabelKey) => t(optionLabelKey)} onChange={(next) => void state.save(definition.key, next)} />
  </SettingRow>;
}

/** The theme, chosen from pictures of the page as in setup. */
function ThemeRow({ definition }: { definition: SettingDefinition }) {
  const { t } = useTranslation('panels');
  const { state, held, check } = useSettingRow([definition.key]);
  const id = 'setting-theme';
  const label = t(definition.labelKey);
  const hint = definition.helpKey ? t(definition.helpKey) : undefined;
  return <SettingRow id={id} group label={label} hint={hint} error={check} layout="field" className="items-start">
    <ThemeOptions labelledBy={`${id}-label`} describedBy={hint ? `${id}-hint` : undefined} value={visibleSettingValue(definition.key, state)}
      disabled={held} onPick={next => void state.save(definition.key, next)} className="w-full" />
  </SettingRow>;
}

const QUIET_KEYS = ['push.quiet', 'push.quietFrom', 'push.quietTo'];
const quietTimeOptions = quietTimes.map(time => <option key={time} value={time}>{time}</option>);
/** A quiet time not read yet: what its definition says it starts as. */
const quietTime = (key: string, state: Parameters<typeof visibleSettingValue>[1]) =>
  String(visibleSettingValue(key, state) ?? personalSettings.find(item => item.key === key)?.defaultValue);

function QuietHoursRow() {
  const { t } = useTranslation('panels');
  const { state, held, check } = useSettingRow(QUIET_KEYS);
  const enabled = visibleSettingValue('push.quiet', state) === true;
  const save = (key: string, value: string | boolean) => state.save(key, value);
  // In a narrow list the switch stays beside the name and the two times stand under the words.
  const times = <div className="flex items-center gap-2 @max-[32rem]/setting-list:order-2 @max-[32rem]/setting-list:basis-full">
    <NativeSelect variant="field" className="w-24" aria-label={t('settings.personal.quietFrom')}
      value={quietTime('push.quietFrom', state)} disabled={held || !enabled}
      onChange={event => void save('push.quietFrom', event.target.value)}>
      {quietTimeOptions}
    </NativeSelect>
    <span aria-hidden="true">{t('settings.personal.quietSeparator')}</span>
    <NativeSelect variant="field" className="w-24" aria-label={t('settings.personal.quietTo')}
      value={quietTime('push.quietTo', state)} disabled={held || !enabled}
      onChange={event => void save('push.quietTo', event.target.value)}>
      {quietTimeOptions}
    </NativeSelect>
  </div>;
  return <SettingRow id="setting-push-quiet" label={t('settings.personal.quiet')} error={check}
    hint={t('settings.personal.quietHelp')}>
    <div className="flex items-center gap-4 @max-[32rem]/setting-list:contents">
      {times}
      <Switch id="setting-push-quiet" aria-label={t('settings.personal.quiet')} checked={enabled}
        disabled={held} onCheckedChange={value => void save('push.quiet', value)}
        className="@max-[32rem]/setting-list:ms-auto" />
    </div>
  </SettingRow>;
}

/** How to use, opened from here: its rows start the walkthroughs or open a feature's screen. */
function GuideRow() {
  const { t } = useTranslation('panels');
  return <SettingRow id="setting-guide" group label={t('settings.personal.guide')} hint={t('settings.personal.guideHelp')}>
    {/* Named by its own words, the row's name said after it: the row's label names the setting, not the press. */}
    <Button variant="outline" aria-describedby="setting-guide-label" onClick={() => openCourse()}>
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

/** Whether this person's values are still being read: their rows stand as placeholders meanwhile. */
const usePersonalLoading = () => usePersonalSettings(state => state.status === 'idle' || state.status === 'loading');

/** What the tabs of these values (General, Notifications) show when a read fails. */
function PersonalReadState() {
  const { t } = useTranslation('panels');
  const state = usePersonalSettings();
  // Read again and not read, the last settings read stay shown and in use; out of reach that is the offline mark's.
  const read = useReadState(resources.personalSettings(state.root ?? '').queryKey);
  const offline = useConnection((connection) => connection.offline);
  const reloadFailed = state.status === 'ready' && !!read.error && !read.fetching && !offline;
  return <>
    {state.status === 'error' && <SettingFailure what={t('settings.personal.loadError')} error={state.loadError ?? undefined}
      retry={state.root ? () => void state.load(state.root!, true) : undefined} />}
    {reloadFailed && <SettingFailure what={t('settings.personal.reloadFailed')} error={read.error} note={t('settings.personal.previousShown')}
      retry={read.retry} />}
  </>;
}

const definitions: readonly SettingDefinition[] = personalSettings;
const shownIn = (group: SettingDefinition['group']) => definitions.filter(item => item.owner === 'person' && !item.hidden && item.group === group);

/** What opens a window of the desktop app's own: the server this screen is on, and removing alpacawork. */
function DesktopRows() {
  const shell = desktopShell();
  const { t } = useTranslation('panels');
  if (!shell) return null;
  return <>
    <DesktopWindowRow id="desktop-connection" label={t('settings.desktopConnection.label')} action={t('settings.desktopConnection.change')}
      failure={t('settings.desktopConnection.openFailed')} open={() => shell.openConnectionSettings()} />
    <DesktopWindowRow id="desktop-uninstall" label={t('settings.desktopUninstall.label')} action={t('settings.desktopUninstall.open')}
      failure={t('settings.desktopUninstall.openFailed')} open={() => shell.openUninstall()} />
  </>;
}

function DesktopWindowRow({ id, label, action, failure, open }: { id: string; label: string; action: string; failure: string; open: () => Promise<void> }) {
  const [failed, setFailed] = useState(false);
  const show = async () => {
    setFailed(false);
    try {
      await open();
    } catch {
      setFailed(true);
    }
  };
  return <SettingRow id={id} label={label} error={failed ? failure : undefined}>
    <Button variant="outline" aria-describedby={`${id}-label`} onClick={() => void show()}>{action}</Button>
  </SettingRow>;
}

/**
 * General, in six groups: how the screen looks, the ways to learn it, how every project's agents and automations
 * behave unless the project decides otherwise, what is sent by itself, the server's limits (`advanced`, given by the
 * dialog, whose draft holds them), and the rest: the desktop app's windows, then what the dialog adds (`children`:
 * its folder, environment file and version).
 */
export function GeneralSettingsTab({ advanced, children }: { advanced?: ReactNode; children?: ReactNode }) {
  const { t } = useTranslation('panels');
  const narrow = useNarrow();
  const loading = usePersonalLoading();
  return <>
    <PersonalReadState />
    <SettingSection id="settings-general-display" title={t('settings.general.display')} note={t('settings.scope.server')}>
      {loading ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>
        : shownIn('display').map(item => <PersonalSettingRow key={item.key} definition={item} />)}
    </SettingSection>
    {/* How to use is a computer's: a phone has no room for it beside the app. */}
    {!narrow && <SettingSection id="settings-general-guide" title={t('settings.general.guide')}>
      <GuideRow />
      <HowItWorksRow />
    </SettingSection>}
    <SettingSection id="settings-general-behavior" title={t('settings.general.behavior')} note={t('settings.general.behaviorNote')}>
      <WorkspaceBehaviorRows />
    </SettingSection>
    <SettingSection id="settings-general-data" title={t('settings.general.data')}>
      <TelemetrySection />
    </SettingSection>
    {advanced}
    <SettingSection id="settings-general-other" title={t('settings.general.other')}>
      <DesktopRows />
      {children}
    </SettingSection>
  </>;
}

const TIMING_KEYS = ['push.awayAfter', 'push.quiet'];
/**
 * Notifications, in the order they are set up: the devices that receive them (nothing arrives until one is registered),
 * what is told (the tasks, a project deciding its own, then this PC), then when it is held back.
 */
export function NotificationSettingsTab({ focus = false, request }: { focus?: boolean; request?: number }) {
  const { t } = useTranslation('panels');
  const top = useRef<HTMLDivElement>(null);
  const shown = useOpeningState() === 'shown';
  useEffect(() => {
    if (focus && shown) top.current?.querySelector<HTMLElement>('#settings-notifications')?.focus();
  }, [focus, request, shown]);
  const notifications = shownIn('notifications');
  const hasQuietHours = personalSettings.some(item => item.key === 'push.quiet');
  const loading = usePersonalLoading();
  return <div ref={top}>
    <PersonalReadState />
    <SettingSection id="settings-notifications" title={t('settings.personal.pushDevices')} spaced>
      <PushSection />
    </SettingSection>
    <SettingSection id="settings-notification-events" title={t('settings.personal.pushEvents')} note={t('settings.personal.pushEventsNote')}>
      <WorkspacePushRows />
      {loading ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={1} /></SettingPlaceholder>
        : notifications.filter(item => !TIMING_KEYS.includes(item.key)).map(item => <PersonalSettingRow key={item.key} definition={item} />)}
    </SettingSection>
    <SettingSection id="settings-notification-timing" title={t('settings.personal.pushTiming')}>
      {notifications.filter(item => item.key === 'push.awayAfter').map(item => <PersonalSettingRow key={item.key} definition={item} />)}
      {hasQuietHours && <QuietHoursRow />}
    </SettingSection>
  </div>;
}
