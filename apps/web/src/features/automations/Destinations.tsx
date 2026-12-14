import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { automationDestinationListSchema } from "@alpacawork/contract/automation-program";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { errorText } from "@/data/client";
import { api } from "@/data/resources";
import { workspaceWriteBasis } from "@/data/connection";
import { useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import type { Automation } from "./shape";

/**
 * Where an automation may send, as its project keeps them: each by its name, its host once entered, and the
 * automations using it. The address and authorization header are write-only.
 */
export function useDestinations(project: string) {
  const root = useWorkspaceInfo(info => info.root), version = useWorkspaceInfo(info => info.automationsVersion);
  return useQuery({ queryKey: ["automation-destinations", root, project, version], enabled: !!root && !!project, staleTime: Infinity,
    queryFn: ({ signal }) => api.request(`${commandRoute("automation/destination/list")}?under=${encodeURIComponent(project)}`, automationDestinationListSchema, signal)
      .then(answer => answer.destinations) });
}

function useSetDestination(project: string) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false }, mutationFn: ({ name, url, header }: { name: string; url: string; header: string }) =>
    api.request(commandRoute("automation/destination/set"), automationDestinationListSchema, undefined,
      { under: project, name, url, ...header ? { header } : {} }, crypto.randomUUID(), workspaceWriteBasis()),
    onSuccess: () => { for (const key of ["automation-destinations", "automations", "automation"]) void client.invalidateQueries({ queryKey: [key, root] }); } });
}

/**
 * Which of an automation's destinations have their entry form open. The part that shows the rows holds it, so what
 * stands beside them (the band's turn-on, on a phone) can give way while a form is open.
 */
export type DestinationEntry = { open: ReadonlySet<string>; toggle: (name: string, on: boolean) => void };

export function useDestinationEntry(): DestinationEntry {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((name: string, on: boolean) => setOpen(current => {
    if (current.has(name) === on) return current;
    const next = new Set(current);
    if (on) next.add(name);
    else next.delete(name);
    return next;
  }), []);
  return useMemo(() => ({ open, toggle }), [open, toggle]);
}

/** Each destination the automation names: its host or that it is missing, the others using it, and entering it. */
export function DestinationRows({ automation, names, entry }: { automation: Pick<Automation, "id" | "project">; names: readonly { name: string; host: string | null; ready: boolean }[]; entry: DestinationEntry }) {
  const { t } = useTranslation("automations");
  const project = automation.project;
  const destinations = useDestinations(project ?? "");
  if (project === null) return null;
  const listed = destinations.data;
  return <div data-automation-destinations className="flex flex-col gap-1.5">
    {names.map(each => {
      const kept = listed?.find(item => item.name === each.name);
      const others = (kept?.usedBy ?? []).filter(user => user.id !== automation.id);
      return <Destination key={each.name} project={project} name={each.name} host={kept?.host ?? each.host} ready={kept?.ready ?? each.ready}
        others={others.map(user => `${user.id} ${user.name}`)}
        editing={entry.open.has(each.name)} onEditing={on => entry.toggle(each.name, on)} />;
    })}
  </div>;
}

function Destination({ project, name, host, ready, others, editing, onEditing }: {
  project: string; name: string; host: string | null; ready: boolean; others: string[]; editing: boolean; onEditing: (on: boolean) => void;
}) {
  const { t } = useTranslation("automations");
  const [url, setUrl] = useState(""), [header, setHeader] = useState("");
  const save = useSetDestination(project);
  const writeDisabled = useWriteDisabled();
  const fieldId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const focusUrl = useCallback((input: HTMLInputElement | null) => { input?.focus({ preventScroll: true }); }, []);
  const close = () => {
    onEditing(false);
    setUrl("");
    setHeader("");
    save.reset();
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  };
  useEscapeLayer(editing, ESCAPE_LAYER.input, close);
  return <div data-automation-destination={name} className="text-sm">
    <p className="m-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 narrow:pe-(--sheet-close-room)">
      <span className="font-mono text-xs">{name}</span>
      {ready && host ? <span data-automation-destination-address className="min-w-0 [overflow-wrap:anywhere]">{host}</span>
        : <span data-automation-destination-missing className="text-error">{t("destination.missing")}</span>}
      {!editing && <Button ref={editButton} variant="ref" data-automation-destination-edit disabled={writeDisabled} className="narrow:min-h-11" onClick={() => onEditing(true)}>
        {t(ready ? "destination.reenter" : "destination.enter")}</Button>}
    </p>
    {others.length > 0 && <p className="m-0 text-xs text-muted">{t("destination.usedBy", { list: others.join(t("listJoin")) })}</p>}
    {editing && <form data-automation-destination-form className="mt-1.5 flex flex-col gap-1.5" onSubmit={event => {
      event.preventDefault();
      if (!writeDisabled && !save.isPending) save.mutate({ name, url, header }, { onSuccess: close });
    }}>
      <Field label={t("destination.url")} htmlFor={fieldId} className="my-0">
        <Input id={fieldId} type="password" autoComplete="off" inputMode="url" data-automation-destination-url
          ref={focusUrl} required value={url}
          aria-describedby={`${fieldId}-note`} onChange={change => setUrl(change.target.value)}
          className="font-mono narrow:min-h-11" />
      </Field>
      <Field label={t("destination.header")} htmlFor={`${fieldId}-header`} optional className="my-0">
        <Input id={`${fieldId}-header`} type="password" data-automation-destination-header value={header} placeholder={t("destination.headerExample")}
          aria-describedby={`${fieldId}-note`} onChange={change => setHeader(change.target.value)} className="font-mono narrow:min-h-11" />
      </Field>
      <p id={`${fieldId}-note`} className="m-0 text-xs text-muted">{t("destination.note")}</p>
      {save.error && <FieldError>{errorText(save.error)}</FieldError>}
      <span className="flex gap-2">
        <Button type="submit" data-automation-destination-save disabled={!url || writeDisabled || save.isPending} className="narrow:min-h-11">{t("destination.save")}</Button>
        <Button type="button" variant="outline" className="narrow:min-h-11" onClick={close}>{t("cancel")}</Button>
      </span>
    </form>}
  </div>;
}
