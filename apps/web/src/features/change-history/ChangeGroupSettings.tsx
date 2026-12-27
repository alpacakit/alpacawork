import { CHANGE_EXCLUSIONS_LIMIT, CHANGE_GROUP_NAME_LIMIT, CHANGE_GROUP_PATHS_LIMIT, changeGroupPathSchema, changeGroupRecordSchema, PERSONAL_INSTRUCTIONS, PROJECT_INSTRUCTIONS, type ChangeGroup, type ChangeGroupInput } from "@alpacawork/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isComposingKey } from "@/components/ui/composing";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { HelpTip } from "@/components/ui/tip";
import { SavedElsewhere } from "@/features/forms/SavedElsewhere";
import { useHoldReload } from "@/features/update/reload-holds";
import { offerBack } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { changeGroupsKey } from "@/data/resources";
import { useChangeGroupEdit } from "./data";
import { useExclusionDraft } from "./exclusion-draft";
import { groupName, kindLabel } from "./format";

const HEADING = "m-0 text-sm font-medium text-muted";
const CHECK = "flex min-h-8 cursor-pointer items-center gap-2 text-sm narrow:min-h-11";

/** The groups of the change history, each changed as it is pressed. Closing hands on a group made here, to be shown. */
export function ChangeGroupSettings({ groups, first, focusExclusions, onClose }: {
  groups: readonly ChangeGroup[];
  first: number | undefined;
  focusExclusions?: boolean;
  onClose: (made?: number) => void;
}) {
  const { t } = useTranslation("changes");
  const [picked, setPicked] = useState(first);
  const [made, setMade] = useState<number>();
  const edit = useChangeGroupEdit();
  // Whether each place is there may have changed since the groups were read.
  const client = useQueryClient();
  useEffect(() => { void client.invalidateQueries({ queryKey: changeGroupsKey }); }, [client]);
  const group = groups.find(({ id }) => id === picked) ?? groups[0];
  const create = async () => {
    const known = new Set(groups.map(({ id }) => id));
    const added = (await edit.mutateAsync({ create: { name: t("group.newName") } }).catch(() => [])).find(({ id }) => !known.has(id));
    if (added) { setPicked(added.id); setMade(added.id); }
  };
  return (
    <Dialog addressed open onOpenChange={() => onClose(groups.some(({ id }) => id === made) ? made : undefined)}>
      <DialogContent aria-describedby={undefined} data-change-group-dialog onOpenAutoFocus={event => {
        if (!focusExclusions) return;
        event.preventDefault();
        const heading = document.getElementById("change-exclusions");
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView?.({ block: "start" });
      }}>
        <DialogHeading title={t("group.settings")} help={<HelpTip label={t("group.about")} trigger={{ "data-change-group-about": true }} className="w-72">
          <p className="m-0">{t("group.use")}</p>
          <p className="mt-2 mb-0">{t("group.useBuiltin", { name: t("group.builtin") })}</p>
        </HelpTip>} />
        <DialogBody>
          <div className="flex flex-col gap-5">
            <p data-change-group-autosave className="m-0 text-xs text-muted">{t("group.autosave")}</p>
            <div role="group" aria-label={t("group.pick")} className="flex flex-wrap gap-1 border-b border-line pb-3">
              {groups.map((each) => <Button key={each.id} type="button" variant="quiet" size="note" data-change-group-pick={each.id}
                aria-pressed={each === group} onClick={() => setPicked(each.id)} className="max-w-full">
                <span className="truncate">{groupName(t, each)}</span>
              </Button>)}
              <Button type="button" variant="quiet" size="note" data-change-group-add disabled={edit.isPending} onClick={() => void create()}>
                <Icon name="plus" className="size-3.5" />{t("group.add")}
              </Button>
            </div>
            {group && <GroupFields key={group.id} group={group} fresh={group.id === made} edit={edit} onRemoved={() => onClose()} />}
            <ExcludedFiles />
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/** What every view of the history leaves out, saved as the field is left. */
function ExcludedFiles() {
  const { t } = useTranslation("changes");
  const { saved, draft, type, save, replace, discard } = useExclusionDraft();
  useHoldReload(!!draft);
  // Closing takes the field away before it is left.
  const leaving = useRef(save);
  leaving.current = save;
  useEffect(() => () => leaving.current(), []);
  return <section className="flex flex-col gap-2 border-t border-line pt-5">
    <div className="flex items-center gap-1.5">
      <h3 id="change-exclusions" tabIndex={-1} className={HEADING}>{t("exclusions.title")}</h3>
      <HelpTip label={t("exclusions.examples")} heading={t("exclusions.examples")} trigger={{ "data-change-exclusions-examples": true }} className="w-72">
        <dl className="m-0 mt-1 flex flex-col gap-2">
          {EXAMPLES.map(([rule, means]) => <div key={rule}>
            <dt className="font-mono">{rule}</dt><dd className="m-0 text-muted">{t(`exclusions.example.${means}`)}</dd>
          </div>)}
        </dl>
      </HelpTip>
    </div>
    <p id="change-exclusions-note" className="m-0 text-xs text-muted">{t("exclusions.note")}</p>
    <Textarea variant="editor" name="change-exclusions" aria-labelledby="change-exclusions" aria-describedby="change-exclusions-note"
      maxLength={CHANGE_EXCLUSIONS_LIMIT} className="min-h-24 narrow:min-h-24" spellCheck={false} autoCapitalize="off" autoCorrect="off" disabled={!saved} aria-invalid={!!draft?.unsaved} value={draft?.rules ?? saved?.rules ?? ""}
      onChange={(event) => type(event.target.value)} onBlur={save} />
    {draft?.unsaved && <div data-change-exclusions-unsaved={draft.unsaved} className="flex min-w-0 flex-col items-start gap-2">
      <FieldError className="mt-0">{t(`exclusions.unsaved.${draft.unsaved}`)}</FieldError>
      <Button type="button" variant="outline" data-change-exclusions-save onClick={draft.unsaved === "changed" ? replace : save}>
        {t(draft.unsaved === "changed" ? "exclusions.replace" : "exclusions.again")}
      </Button>
      {draft.unsaved === "changed" && saved && <SavedElsewhere id="change-exclusions" text={saved.rules} label={t("exclusions.savedNow")}
        empty={t("exclusions.savedEmpty")} take={t("exclusions.takeSaved")} onTake={discard} />}
    </div>}
  </section>;
}
const EXAMPLES = [["*.tsv", "name"], ["!keep.tsv", "keep"], ["cache/", "folder"], ["docs/*.md", "within"], ["~/.claude/skills/synced/", "place"]] as const;

function GroupFields({ group, fresh, edit, onRemoved }: {
  group: ChangeGroup; fresh: boolean; edit: ReturnType<typeof useChangeGroupEdit>; onRemoved: () => void;
}) {
  const { t } = useTranslation("changes");
  const [name, setName] = useState(group.name ?? "");
  const [path, setPath] = useState("");
  const [invalid, setInvalid] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (fresh) nameField.current?.select(); }, [fresh]);
  const change = (input: Extract<Parameters<typeof edit.mutate>[0], { input: unknown }>["input"], done?: () => void) =>
    edit.mutate({ id: group.id, input }, { onSuccess: done });
  // A box pressed stands at once, and the next press adds to it.
  const [pressed, setPressed] = useState<Pick<ChangeGroupInput, "records" | "widget">>({});
  const records = pressed.records ?? group.records;
  const press = (input: typeof pressed) => {
    setPressed({ ...pressed, ...input });
    edit.mutate({ id: group.id, input }, { onError: () => setPressed({}) });
  };
  const paths = group.paths.map((each) => each.path);
  const rename = () => {
    const next = name.trim();
    if (!next) setName(group.name ?? "");
    else if (next !== group.name) change({ name: next });
  };
  // Closing takes the field away before it is left.
  const leaving = useRef(rename);
  leaving.current = rename;
  useEffect(() => () => leaving.current(), []);
  /** Deleted at once: what it showed stays in the history, and the group itself can be had back. */
  const remove = () => edit.mutate({ remove: group.id }, { onSuccess: () => {
    const { records, widget } = group, held = groupName(t, group);
    offerBack("change-group-removed", "success", t("group.removed", { name: held }), t("group.undoRemove"),
      () => edit.mutate({ create: { name: held, records, paths, widget } }));
    onRemoved();
  } });
  const addPath = () => {
    const next = path.trim(), refused = !!next && !changeGroupPathSchema.safeParse(next).success;
    setInvalid(refused);
    if (next && !refused) change({ paths: [...paths, next] }, () => setPath(""));
  };
  return <>
    {group.name !== null && <label className="flex flex-col gap-1.5">
      <span className={HEADING}>{t("group.name")}</span>
      <Input ref={nameField} name="group-name" maxLength={CHANGE_GROUP_NAME_LIMIT} value={name}
        onChange={(event) => setName(event.target.value)} onBlur={rename}
        onKeyDown={(event) => { if (event.key === "Enter" && !isComposingKey(event)) rename(); }} />
    </label>}
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={HEADING}>{t("group.records")}</legend>
      <div className="mt-1 grid grid-cols-[repeat(3,auto)] justify-start gap-x-6 narrow:grid-cols-[repeat(2,auto)] narrow:justify-stretch">
        {changeGroupRecordSchema.options.map((record) => <span key={record} className="flex items-center gap-1.5"><label className={CHECK}>
          <input type="checkbox" name="group-record" value={record} className="size-4 flex-none accent-ink" checked={records.includes(record)}
            onChange={(event) => press({ records: event.target.checked ? [...records, record] : records.filter((each) => each !== record) })} />
          {record === "instructions" ? t("group.instructions") : kindLabel(t, record)}
        </label>
        {record === "instructions" && <HelpTip label={t("group.instructionsAbout")} heading={t("group.instructionsAbout")} trigger={{ "data-change-instructions-about": true }}>
          <dl className="m-0 mt-2 flex flex-col gap-3">
            {([["home", PERSONAL_INSTRUCTIONS.map((path) => `~/${path}`)], ["project", PROJECT_INSTRUCTIONS]] as const).map(([where, paths]) => <div key={where}>
              <dt className="font-medium">{t(`group.instructionsIn.${where}`)}</dt>
              {paths.map((path) => <dd key={path} className="m-0 mt-1 font-mono text-muted">{path}</dd>)}
            </div>)}
          </dl>
        </HelpTip>}</span>)}
      </div>
    </fieldset>
    <div className="flex flex-col gap-2">
      <h3 className={HEADING}>{t("group.paths")}</h3>
      {group.paths.length > 0 && <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {group.paths.map(({ path: each, state, large }) => <li key={each} data-change-group-path={each} className="flex items-start gap-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="block font-mono [overflow-wrap:anywhere]">{each}</span>
            <span className="block text-xs text-muted">{t(`group.pathNote.${state}`)}</span>
            {large && <span className="block text-xs text-muted">{t("group.pathNote.large")}</span>}
          </span>
          <Button type="button" variant="quiet" size="icon" className="flex-none" aria-label={t("group.removePath", { path: each })} disabled={edit.isPending}
            onClick={() => change({ paths: paths.filter((kept) => kept !== each) })}><Icon name="close" className="size-3.5" /></Button>
        </li>)}
      </ul>}
      {paths.length < CHANGE_GROUP_PATHS_LIMIT && <div className="flex gap-2">
        <Input name="group-path" value={path} aria-label={t("group.pathLabel")} placeholder={t("group.pathPlaceholder")} className="flex-1" aria-invalid={invalid}
          onChange={(event) => { setPath(event.target.value); setInvalid(false); }}
          onKeyDown={(event) => { if (event.key === "Enter" && !isComposingKey(event)) { event.preventDefault(); addPath(); } }} />
        <Button type="button" variant="outline" data-change-group-path-add disabled={!path.trim() || edit.isPending} onClick={addPath}>{t("group.addPath")}</Button>
      </div>}
      {invalid && <FieldError className="mt-0">{t("group.pathInvalid")}</FieldError>}
    </div>
    <label className={cn(CHECK, "border-t border-line pt-3")}>
      <input type="checkbox" name="group-widget" className="size-4 flex-none accent-ink" checked={pressed.widget ?? group.widget}
        onChange={(event) => press({ widget: event.target.checked })} />
      {t("group.widget")}
    </label>
    {group.name !== null && <Button type="button" variant="outline" data-change-group-remove className="self-start"
      disabled={edit.isPending} onClick={remove}>{t("group.remove")}</Button>}
  </>;
}
