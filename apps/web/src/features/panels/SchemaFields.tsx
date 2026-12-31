import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_LIMITS, isPlaceableField, isSystemField } from "@alpacawork/contract";
import { SettingList } from "@/components/settings/SettingList";
import { SettingSection } from "@/components/settings/SettingSection";
import { SettingOpenRow } from "@/components/settings/SettingOpenRow";
import { SettingOrigin } from "@/components/settings/SettingOrigin";
import { AddButton } from "@/components/settings/AddButton";
import { Button } from "@/components/ui/button";
import { DisclosureBody } from "@/components/ui/disclosure";
import { FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { NativeSelect } from "@/components/ui/native-select";
import type { FieldView } from "@/data/fields";
import type { ReactNode } from "react";
import { shownField } from "@/domain/field-display";
import { FieldDefEditor } from "./FieldDefEditor";

/** A row's move buttons: a step stronger than the lit row they sit on, so the one under the pointer stands out. */
const ROW_ACTION = "hover:bg-line disabled:hover:bg-transparent";

/** A field's kind as the list names it (each a literal key, so the translations are kept by their extraction). */
function KindLabel({ view }: { view: FieldView }) {
  const { t } = useTranslation("panels");
  if (view.type === "text") return view.many ? t("fields.kind.list") : t("fields.kind.text");
  return view.many ? t("fields.kind.schemaList") : t("fields.kind.schema");
}

type Props = {
  /** The fields in the draft, in order. */
  fields: string[];
  /** Whether they are the project's own (false: inherited, as `inherited` names them). */
  own: boolean;
  /** The project's own list as saved, or null while it inherits. */
  saved: string[] | null;
  /** The workspace's definitions (`field list`). */
  views: FieldView[];
  /** Where the fields come from when inherited: a project's title, or null for the app's default. */
  inheritedFrom: string | null;
  /** The fields the project would inherit. */
  inherited: string[] | undefined;
  onChange: (fields: string[], own: boolean) => void;
  /** The group's heading line, which the add press stands at the end of. */
  heading: { id: string; title: string; help: ReactNode; note: ReactNode };
};

/**
 * The fields a project's Tasks use, in order: move one up or down, add one (an existing definition or a new one),
 * open one to put its shared definition right or take it out (not a system field), or inherit again.
 * Any change makes the list the project's own; it is saved with the project.
 */
export function SchemaFields({ fields, own, saved, views, inheritedFrom, inherited, onChange, heading }: Props) {
  const { t, i18n } = useTranslation("panels");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<"closed" | "choose" | "new">("closed");
  const base = useId();
  const byId = new Map(views.map(view => [view.id, view]));
  const change = (next: string[]) => onChange(next, true);
  /** A field added goes before the notes, the last thing written, where it is read with the others. */
  const add = (id: string) => {
    const notes = fields.indexOf("notes");
    change(notes < 0 ? [...fields, id] : [...fields.slice(0, notes), id, ...fields.slice(notes)]);
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...fields], to = index + by;
    [next[index], next[to]] = [next[to]!, next[index]!];
    change(next);
  };
  const addable = views.filter(view => !fields.includes(view.id) && isPlaceableField(view.id));
  const full = fields.length >= FIELD_LIMITS.fields;
  const titles = (ids: string[]) => new Intl.ListFormat(i18n.resolvedLanguage).format(ids.map(id => { const view = byId.get(id); return view ? shownField(view).title : id; }));
  /** How a list of the project's own differs from the one it stands over. */
  const difference = (fields: string[]) => {
    if (!inherited) return "";
    const added = fields.filter(id => !inherited.includes(id)), removed = inherited.filter(id => !fields.includes(id));
    const kept = (list: string[], other: string[]) => list.filter(id => other.includes(id)).join();
    return [added.length ? t("fields.added", { names: titles(added) }) : "", removed.length ? t("fields.removed", { names: titles(removed) }) : "",
      kept(fields, inherited) !== kept(inherited, fields) ? t("fields.reordered") : ""].filter(Boolean).join(" · ") || t("fields.unchanged");
  };
  const was = saved ? { above: difference(saved) } : inheritedFrom !== null ? { project: inheritedFrom } : null;
  const origin = own ? <SettingOrigin saved={was} kind="own" name={heading.title} above={difference(fields)} focusId={heading.id}
      onReset={inherited && (() => { onChange([...inherited], false); setOpen(null); })} />
    : saved ? <SettingOrigin saved={was} kind="reset" undoKey={heading.id} focusId={heading.id} onUndo={() => onChange([...saved], true)} />
    : inheritedFrom !== null ? <SettingOrigin saved={was} kind="inherited" project={inheritedFrom} /> : <SettingOrigin kind="standard" text={t("fields.standard")} />;
  return <SettingSection {...heading} note={<>{heading.note}{origin}</>} spaced
    action={<AddButton data-schema-add disabled={full || adding !== "closed"} onClick={() => setAdding(addable.length ? "choose" : "new")}>{t("fields.add")}</AddButton>}>
    <div data-schema-fields>
    <SettingList as="ul">
      {/* Beside the press that opened it, not at the far end of a long list. */}
      {adding !== "closed" && <li className="row-inset py-2">
        {adding === "choose" ? <div className="flex flex-wrap items-center gap-2">
          <NativeSelect aria-label={t("fields.choose")} defaultValue="" onChange={event => {
            const id = event.target.value;
            if (!id) return;
            if (id === "__new") { setAdding("new"); return; }
            add(id); setAdding("closed");
          }}>
            <option value="" disabled>{t("fields.choose")}</option>
            {addable.map(view => <option key={view.id} value={view.id}>{shownField(view).title}</option>)}
            <option value="__new">{t("fields.createNew")}</option>
          </NativeSelect>
          <Button type="button" variant="quiet" size="small" onClick={() => setAdding("closed")}>{t("fields.def.cancel")}</Button>
        </div> : <FieldDefEditor view={null} onCancel={() => setAdding("closed")} onSaved={def => { add(def.id); setAdding("closed"); }} />}
      </li>}
      {fields.map((id, index) => {
        const view = byId.get(id), system = isSystemField(id), expanded = open === id, bodyId = `${base}-${id}`;
        const title = view ? shownField(view).title : id, toggle = () => setOpen(expanded ? null : id);
        return <li key={id} data-schema-field={id}>
          <SettingOpenRow note={view && <span className="mt-type-close block text-sm text-muted"><KindLabel view={view} /></span>}
            toggle={{ open: expanded, onToggle: toggle, controls: bodyId, label: t(expanded ? "agentSettings.collapse" : "agentSettings.expand", { name: title }) }}
            /* Drawn back so the three marks at the row's end stand equally far apart, and over the opening press's reach. */
            control={<span className="relative z-1 -me-1.5 flex flex-none gap-0.5 [--touch-room-x:1px]">
              <Button type="button" variant="quiet" size="icon" className={ROW_ACTION} aria-label={t("settings.up")} title={t("settings.up")} disabled={index === 0} onClick={() => move(index, -1)}><Icon name="arrowUp" className="size-3.5" /></Button>
              <Button type="button" variant="quiet" size="icon" className={ROW_ACTION} aria-label={t("settings.down")} title={t("settings.down")} disabled={index === fields.length - 1} onClick={() => move(index, 1)}><Icon name="arrowDown" className="size-3.5" /></Button>
            </span>}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
          </SettingOpenRow>
          <DisclosureBody id={bodyId} open={expanded} release swap="">
            <div className="row-inset flex flex-col gap-4 pt-1 pb-3">
              {view && <FieldDefEditor key={id} view={view} onSaved={() => setOpen(null)} />}
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3">
                <FieldHint className="mt-0 min-w-0 flex-1 basis-48">{system ? t("fields.system") : t("fields.removeKeeps")}</FieldHint>
                {!system && <Button type="button" variant="outline" size="small" data-schema-remove
                  onClick={() => { change(fields.filter(field => field !== id)); setOpen(null); }}>{t("fields.remove")}</Button>}
              </div>
            </div>
          </DisclosureBody>
        </li>;
      })}
    </SettingList>
    </div>
  </SettingSection>;
}
