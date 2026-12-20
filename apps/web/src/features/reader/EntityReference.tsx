import { useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { deliverableFrame } from "@alpacawork/contract";
import type { CatalogCheck } from "@alpacawork/contract";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { referenceCheckOptions } from "@/data/checks";
import { retryUnlessMissing } from "@/data/client";
import { readerTask, taskIndex, useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceStore } from "@/data/workspace-store";
import { isDeliverableReferenceText, type EntityReference as Reference } from "@/domain/entity-references";
import { projectWithin } from "@/domain/tasks";
import { checkCatalogAddress, deliverableAddress, type CheckCatalogView } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import { followReference } from "@/state/reader-position";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { ReferenceCard, ReferenceCardBody, ReferenceOpenButton, useReferenceCardOn, type ReferenceCardSurface } from "../coordinator/ReferenceCard";
import { useTaskCardOn } from "../coordinator/TaskCard";
import { openInboxCheckCatalog, openInboxDeliverable } from "../inbox/state";
import { deliverableReadOptions } from "./deliverable-data";

type Place = {
  task: string | null;
  origin: string;
  onFollow: (id: string, href?: string) => void;
};

export function EntityReference({ reference, label, labelText, ...place }: Place & {
  reference: Reference; label?: ReactNode; labelText?: string;
}) {
  if (reference.kind === "deliverable") {
    const hoverPreview = isDeliverableReferenceText((labelText ?? reference.text).trim());
    return <DeliverableReference reference={reference} place={place} label={label} hoverPreview={hoverPreview} />;
  }
  if (reference.kind === "check") return <CheckReference id={reference.id} place={place} label={label} />;
  return <TaskReference id={reference.id} label={label ?? reference.id} onFollow={place.onFollow} />;
}

export function TaskReference({ id, label, onFollow }: { id: string; label: ReactNode; onFollow: (id: string) => void }) {
  const { anchor, trigger, card } = useTaskCardOn<HTMLButtonElement>(id, from => {
    if (from) followReference(from, id, () => onFollow(id));
    else onFollow(id);
  });
  return <><Button ref={anchor} variant="ref" data-task-reference={id} {...trigger}>{label}</Button>{card}</>;
}

function followView(place: Place, owner: string, view: string) {
  const href = new URL("/", place.origin);
  href.search = new URLSearchParams({ task: owner, view }).toString();
  return () => place.onFollow(owner, href.href);
}

function DeliverableReference({ reference, place, label, hoverPreview }: {
  reference: Extract<Reference, { kind: "deliverable" }>; place: Place; label?: ReactNode; hoverPreview: boolean;
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const { id, text, version, against, part, show: mode } = reference;
  const view = { version, against, part, mode };
  const params: Record<string, string> = version === undefined ? { id } : { id, version: String(version) };
  return <ReadReference opens hoverPreview={hoverPreview} kind="deliverable" name={text} label={label} options={deliverableReadOptions(root, deliverableFrame, params)}
    destination={({ deliverable }) => {
      if (place.task) return () => openInboxDeliverable(place.task, id, view);
      const owner = deliverable.task_id;
      return typeof owner === "string" ? followView(place, owner, deliverableAddress(id, view)) : undefined;
    }}
    summary={data => ({
      header: <><Icon name="file" className="size-3.5 flex-none" /><span>{text}</span>
        {version === undefined && data?.latest != null && <span>{t("deliverable.version", { n: data.latest })}</span>}
        {typeof data?.deliverable.task_id === "string" && <span>{data.deliverable.task_id}</span>}</>,
      body: data && <Summary title={data.deliverable.name} dropped={!!data.deliverable.dropped_at}
        detail={data.version ? data.version.change || data.deliverable.note : t("deliverable.noVersion")} />,
    })} />;
}

function CheckReference({ id, place, label }: { id: string; place: Place; label?: ReactNode }) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const workspace = useWorkspaceStore();
  const client = useQueryClient();
  const openCheck = (check: CatalogCheck) => {
    const { tasks, info } = workspace.getState();
    const { task } = place;
    // A project may follow a global check under a different number. Open the global list for the original.
    const view: CheckCatalogView = { check: id, ...(check.project === null && { scope: "global" }) };
    if (task !== null) {
      const row = taskIndex(tasks).byId.get(task) ?? readerTask(client, root, task);
      const owner = check.project === null || projectWithin(row?.projectId, check.project, info.projects) ? task : check.project;
      return () => openInboxCheckCatalog(owner, view);
    }
    const current = useViewStore.getState();
    const owner = check.project ?? storedReaderTask(current) ?? current.project ?? info.projects[0]?.id ?? check.sourceTasks[0];
    return owner ? followView(place, owner, checkCatalogAddress(owner, view)) : undefined;
  };
  return <ReadReference kind="check" name={id} label={label} options={referenceCheckOptions(root, id)}
    destination={({ check }) => openCheck(check)}
    summary={data => {
      const check = data?.check;
      const location = check?.project === null ? t("checkCatalog.scopeGlobal") : check?.path || check?.project;
      return {
        header: <><Icon name="checks" className="size-3.5 flex-none" /><span>{id}</span>
          {location && <span className="min-w-0 wrap-anywhere">{location}</span>}</>,
        body: check && <Summary title={check.text} detail={check.when} />,
      };
    }} />;
}

function Summary({ title, detail, dropped }: { title: string; detail: string; dropped?: boolean }) {
  return <><strong className={cn("mt-1 block wrap-anywhere", dropped && "line-through opacity-60")}>{title}</strong>
    {detail && <div className="mt-1 line-clamp-2 whitespace-pre-line wrap-anywhere text-muted">{detail}</div>}</>;
}

type ReadReferenceProps<T, Key extends QueryKey> = {
  kind: "deliverable" | "check";
  name: string;
  options: UseQueryOptions<T, Error, T, Key>;
  destination: (data: T) => (() => void) | undefined;
  summary: (data: T | undefined) => { header: ReactNode; body: ReactNode };
};

function ReadReference<T, Key extends QueryKey>({ label, opens = false, hoverPreview, ...props }: ReadReferenceProps<T, Key> & {
  label?: ReactNode; opens?: boolean; hoverPreview?: boolean;
}) {
  const { kind, name, options, destination } = props;
  const client = useQueryClient();
  const { anchor, trigger, card } = useReferenceCardOn<HTMLButtonElement>((_, previewed) => {
    const read = previewed ? client.getQueryState<T>(options.queryKey) : undefined;
    if (read?.status === "success" && read.fetchStatus === "idle" && read.data !== undefined) {
      const follow = destination(read.data);
      if (follow) return follow;
    }
    return client.fetchQuery(options).then(destination, () => undefined);
  }, surface => <ReadReferenceCard {...props} surface={surface} />, { opens, hoverPreview });
  return <><Button ref={anchor} variant="ref" {...{ [`data-${kind}-reference`]: name }} {...trigger}>{label ?? name}</Button>{card}</>;
}

function ReadReferenceCard<T, Key extends QueryKey>({ surface, kind, name, options, destination, summary }: ReadReferenceProps<T, Key> & {
  surface: ReferenceCardSurface;
}) {
  const read = useQuery({ ...options, retryOnMount: false });
  const data = read.isError ? undefined : read.data;
  const { header, body } = summary(data);
  const follow = data === undefined ? undefined : destination(data);
  return <ReferenceCard {...surface} name={name} header={header} action={follow && <ReferenceOpenButton kind={kind}
    open={() => { surface.close(); follow(); }} />}>
    <ReferenceCardBody error={read.error} retry={retryUnlessMissing(read.error, read.refetch)} pending={read.isPending}>
      {body}
    </ReferenceCardBody>
  </ReferenceCard>;
}
