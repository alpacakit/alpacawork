import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_LIMITS, isPlaceableField, isSystemField } from "@alpacawork/contract";
import { SettingList } from "@/components/settings/SettingList";
import { SettingSection } from "@/components/settings/SettingSection";
import { AddButton } from "@/components/settings/AddButton";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { NativeSelect } from "@/components/ui/native-select";
import type { FieldView } from "@/data/fields";
import type { ReactNode } from "react";
import { shownField } from "@/domain/field-display";
import { FieldDefEditor } from "./FieldDefEditor";

/** A row's move and remove buttons: a step stronger than the lit row they sit on, so the one under the pointer stands out. */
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
  /** The workspace's definitions (`field list`). */
  views: FieldView[];
  /** Where the fields come from when inherited: a project's title, or null for the app's default. */
  inheritedFrom: string | null;
  /** The fields the project would inherit. */
  inherited: string[] | undefined;
  onChange: (fields: string[], own: boolean) => void;
  /** The group's heading line, which the add press stands at the end of. */
  heading: { id: string; title: string; note: ReactNode };
};

/**
 * The fields a project's Tasks use, in order: move one up or down, take one out (not a system field: the lock says
 * so), add one (an existing definition or a new one), open one to put its shared definition right, or inherit again.
 * Any change makes the list the project's own; it is saved with the project.
 */
export function SchemaFields({ fields, own, views, inheritedFrom, inherited, onChange, heading }: Props) {
  const { t } = useTranslation("panels");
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
  return <SettingSection {...heading} spaced
    action={<AddButton data-schema-add disabled={full || adding !== "closed"} onClick={() => setAdding(addable.length ? "choose" : "new")}>{t("fields.add")}</AddButton>}>
    <div data-schema-fields>
    <FieldHint className="mt-0 mb-2" data-schema-source>
      {own ? t("fields.own") : inheritedFrom ? t("fields.inheritsFrom", { project: inheritedFrom }) : t("fields.inheritsDefault")}
    </FieldHint>
    <SettingList as="ul">
      {fields.map((id, index) => {
        const view = byId.get(id), system = isSystemField(id), expanded = open === id, bodyId = `${base}-${id}`;
        // The whole row lights under the pointer, its buttons too. The list's one edge holds the names, and the mark that
        // says it opens stands at the right end, as on the other lists' rows.
        return <li key={id} data-schema-field={id}>
          <div className="row-press flex items-center gap-1">
            {/* The kind goes beside the name where the list has room for two columns, else under it, the same on every row. */}
            <button type="button" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setOpen(expanded ? null : id)}
              className="flex min-h-control-sm min-w-0 flex-1 cursor-pointer touch-manipulation items-center self-stretch rounded-control py-1 pr-1 text-start text-base narrow:min-h-11">
              <span className="flex min-w-0 flex-1 flex-col items-start @min-[32rem]/setting-list:flex-row @min-[32rem]/setting-list:items-center @min-[32rem]/setting-list:gap-x-2">
                <span className="min-w-0 max-w-full [overflow-wrap:anywhere] @min-[32rem]/setting-list:flex-auto">{view ? shownField(view).title : id}</span>
                <span className="mt-type-close flex max-w-full flex-none items-center gap-2 text-sm text-muted [word-break:auto-phrase] @min-[32rem]/setting-list:mt-0">
                  <span className="min-w-0">{view && <KindLabel view={view} />}</span>
                  {system && <span className="flex-none" title={t("fields.system")} aria-label={t("fields.system")} data-system-field><Icon name="lock" className="size-3.5" /></span>}
                </span>
              </span>
            </button>
            <span className="flex flex-none gap-0.5 [--touch-room-x:1px]">
              <Button type="button" variant="quiet" size="icon" className={ROW_ACTION} aria-label={t("settings.up")} title={t("settings.up")} disabled={index === 0} onClick={() => move(index, -1)}><Icon name="arrowUp" className="size-3.5" /></Button>
              <Button type="button" variant="quiet" size="icon" className={ROW_ACTION} aria-label={t("settings.down")} title={t("settings.down")} disabled={index === fields.length - 1} onClick={() => move(index, 1)}><Icon name="arrowDown" className="size-3.5" /></Button>
              <Button type="button" variant="quiet" size="icon" className={ROW_ACTION} aria-label={t("fields.remove")} title={system ? t("fields.system") : t("fields.removeHint")} disabled={system}
                onClick={() => { change(fields.filter(field => field !== id)); if (expanded) setOpen(null); }}><Icon name="close" className="size-3" /></Button>
              {/* A second place to press for the pointer; the name's button is the keyboard's and the reader's. */}
              <span aria-hidden="true" data-schema-open onClick={() => setOpen(expanded ? null : id)} className="flex cursor-pointer items-center self-stretch ps-2">
                <DisclosureChevron open={expanded} /></span>
            </span>
          </div>
          <DisclosureBody id={bodyId} open={expanded} release swap="">
            {view && <div className="row-inset pt-1 pb-3">
              <FieldDefEditor key={id} view={view} onSaved={() => setOpen(null)} />
            </div>}
          </DisclosureBody>
        </li>;
      })}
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
    </SettingList>
    {own && <div className="mt-2 flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="small" disabled={!inherited} data-schema-inherit
        onClick={() => { if (inherited) onChange([...inherited], false); setOpen(null); }}>{inheritedFrom ? t("fields.inheritFrom", { project: inheritedFrom }) : t("fields.inheritDefault")}</Button>
    </div>}
    </div>
  </SettingSection>;
}
