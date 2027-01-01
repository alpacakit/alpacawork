import type { SettingDefinition } from '@alpacawork/contract';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';

type ControlProps = { definition: SettingDefinition; id: string; value: string | boolean | null;
  disabled?: boolean; onChange: (value: string | boolean | null) => void; label: string;
  optionLabel: (key: string) => string };
/** A setting with a list to pick from: beside its name, and under it where the list of settings is narrow. */
const listField = "max-w-full min-w-0 @max-[32rem]/setting-list:w-full";
/**
 * The width every pick and short box of a setting shares, so the ones under each other line up at both ends. Wide enough
 * that a long time zone name is read whole.
 */
export const SETTING_FIELD = `w-64 ${listField}`;
const controls = {
  toggle: ({ id, value, disabled, onChange, label }: ControlProps) =>
    <Switch id={id} aria-label={label} checked={value === true} disabled={disabled} onCheckedChange={onChange} />,
  // A yes or no saved at once is a switch, whichever kind its definition names.
  checkbox: ({ id, value, disabled, onChange, label }: ControlProps) =>
    <Switch id={id} aria-label={label} checked={value === true} disabled={disabled} onCheckedChange={onChange} />,
  select: ({ definition, id, value, disabled, onChange, label, optionLabel }: ControlProps) =>
    <NativeSelect id={id} variant="field" className={SETTING_FIELD} aria-label={label}
      value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {(definition.kind === 'select' ? definition.options : []).map((option) =>
        <option key={option.value} value={option.value}>{option.labelKey ? optionLabel(option.labelKey) : option.value}</option>)}
    </NativeSelect>,
  timeZone: ({ id, value, disabled, onChange, label }: ControlProps) =>
    <NativeSelect id={id} variant="field" className={SETTING_FIELD} aria-label={label}
      value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {/* Browsers leave UTC out of the list, and may not list a saved name. */}
      {[...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', String(value)])].sort().map(zone =>
        <option key={zone} value={zone}>{zone}</option>)}
    </NativeSelect>,
};
export function SettingControl(props: ControlProps) {
  if (props.definition.kind === 'instant' || props.definition.kind === 'languageTag') return null;
  return controls[props.definition.kind](props);
}
