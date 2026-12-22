import { useCallback, useEffect, useId, useRef, useState } from "react";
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
import { REF_TOUCH } from "./AutomationMark";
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
 * Each destination the automation names: its host or that it is missing, the others using it, and entering it.
 * `onEnter` hears each entry opening (true) and closing (false).
 */
export function DestinationRows({ automation, names, onEnter }: {
  automation: Pick<Automation, "id" | "project">; names: readonly { name: string; host: string | null; ready: boolean }[]; onEnter?: (open: boolean) => void;
}) {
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
        others={others.map(user => `${user.id} ${user.name}`)} onEnter={onEnter} />;
    })}
  </div>;
}

function Destination({ project, name, host, ready, others, onEnter }: {
  project: string; name: string; host: string | null; ready: boolean; others: string[]; onEnter?: (open: boolean) => void;
}) {
  const { t } = useTranslation("automations");
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(""), [header, setHeader] = useState("");
  const save = useSetDestination(project);
  const writeDisabled = useWriteDisabled();
  const fieldId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  // The whole form, so its buttons clear the phone's floating footer.
  const focusUrl = useCallback((input: HTMLInputElement | null) => {
    input?.focus({ preventScroll: true });
    input?.form?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const close = () => {
    setEditing(false);
    setUrl("");
    setHeader("");
    save.reset();
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  };
  useEscapeLayer(editing, ESCAPE_LAYER.input, close);
  useEffect(() => {
    if (!editing || !onEnter) return;
    onEnter(true);
    return () => onEnter(false);
  }, [editing, onEnter]);
  return <div data-automation-destination={name} className="text-sm">
    <p className="m-0 grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2">
      <span className="font-mono text-xs">{name}</span>
      {ready && host ? <span data-automation-destination-address className="min-w-0 [overflow-wrap:anywhere]">{host}</span>
        : <span data-automation-destination-missing className="text-error">{t("destination.missing")}</span>}
      {!editing && <Button ref={editButton} variant="ref" data-automation-destination-edit disabled={writeDisabled} className={REF_TOUCH} onClick={() => setEditing(true)}>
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
