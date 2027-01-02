import { useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { deliverableFrame } from "@alpacawork/contract";
import type { CatalogCheck } from "@alpacawork/contract";
import type { ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { OpensHereMark } from "@/components/ui/text-mark";
import { referenceCheckOptions } from "@/data/checks";
import { retryUnlessMissing } from "@/data/client";
import { readerTask, taskIndex, useWorkspaceInfo } from "@/data/queries";
import { useWorkspaceStore } from "@/data/workspace-store";
import { isDeliverableReferenceText, type EntityReference as Reference } from "@/domain/entity-references";
import { projectWithin } from "@/domain/tasks";
import { checkCatalogAddress, deliverableAddress, type CheckCatalogView } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import type { FollowLink } from "@/state/bootstrap";
import { followReference } from "@/state/reader-position";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { AutomationMark } from "../automations/AutomationMark";
import { useAutomationList } from "../automations/home-data";
import type { ListedAutomation } from "../automations/shape";
import { whenText } from "../automations/words";
import { ReferenceCard, ReferenceCardBody, ReferenceOpenButton, useReferenceCardOn, type ReferenceCardSurface } from "../coordinator/ReferenceCard";
import { useTaskCardOn } from "../coordinator/TaskCard";
import { deskSourceSlot } from "../inbox/desk-tabs";
import type { PressedAt } from "../inbox/tab-kinds";
import { openAutomationBeside, openInboxCheckCatalog, openInboxDeliverable } from "../inbox/state";
import { CheckFolderTag } from "./turns/Checklist";
import { deliverableReadOptions } from "@/data/deliverables";

type Place = {
  task: string | null;
  origin: string;
  onFollow: FollowLink;
};

export function EntityReference({ reference, label, ...place }: Place & { reference: Reference; label?: ReactNode }) {
  if (reference.kind === "deliverable") return <DeliverableReference reference={reference} place={place} label={label} />;
  if (reference.kind === "check") return <CheckReference id={reference.id} place={place} label={label} />;
  if (reference.kind === "automation") return <AutomationReference id={reference.id} label={label ?? reference.id} />;
  return <TaskReference id={reference.id} label={label ?? reference.id} onFollow={place.onFollow} />;
}

export function TaskReference({ id, label, onFollow }: { id: string; label: ReactNode; onFollow: FollowLink }) {
  const { anchor, trigger, card } = useTaskCardOn<HTMLButtonElement>(id, from => {
    if (from) followReference(from, id, () => onFollow(id), deskSourceSlot(from));
    else onFollow(id);
  });
  return <><Button ref={anchor} variant="ref" data-task-reference={id} {...trigger}>{label}</Button>{card}</>;
}

function followView(place: Place, owner: string, view: string) {
  const href = new URL("/", place.origin);
  href.search = new URLSearchParams({ task: owner, view }).toString();
  return (fromSlot: PressedAt | null) => place.onFollow(owner, href.href, { fromSlot });
}

function DeliverableReference({ reference, place, label }: {
  reference: Extract<Reference, { kind: "deliverable" }>; place: Place; label?: ReactNode;
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const { id, text, version, against, part, show: mode } = reference;
  const view = { version, against, part, mode };
  const params: Record<string, string> = version === undefined ? { id } : { id, version: String(version) };
  return <ReadReference opens kind="deliverable" name={text} label={label} options={deliverableReadOptions(root, deliverableFrame, params)}
    canPreview={anchor => isDeliverableReferenceText(anchor.innerText.trim())}
    destination={({ deliverable }) => {
      if (place.task) return (fromSlot: PressedAt | null) => openInboxDeliverable(place.task, id, { ...view, fromSlot });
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
      return (fromSlot: PressedAt | null) => openInboxCheckCatalog(owner, view, { fromSlot });
    }
    const current = useViewStore.getState();
    const owner = check.project ?? storedReaderTask(current) ?? current.project ?? info.projects[0]?.id ?? check.sourceTasks[0];
    return owner ? followView(place, owner, checkCatalogAddress(owner, view)) : undefined;
  };
  return <ReadReference kind="check" name={id} label={label} options={referenceCheckOptions(root, id)}
    destination={({ check }) => openCheck(check)}
    summary={data => {
      const check = data?.check;
      const scope = check?.project === null ? t("checkCatalog.scopeGlobal") : check?.path ? undefined : check?.project;
      return {
        header: <><Icon name="checks" className="size-3.5 flex-none" /><span>{id}</span>
          {scope && <span className="min-w-0 wrap-anywhere">{scope}</span>}<CheckFolderTag path={check?.path} /></>,
        body: check && <Summary title={check.text} detail={check.when} />,
      };
    }} />;
}

/**
 * An automation's number is also an everyday word (A4 paper, plan A1), so only one that names an automation is a link.
 * The list of automations is small and already read for the screen's own marks, so its row tells which, and fills the card.
 */
function AutomationReference({ id, label }: { id: string; label: ReactNode }) {
  const automation = useAutomationList().data?.automations.find(each => each.id === id);
  return automation ? <ListedAutomationReference automation={automation} label={label} /> : label;
}

function ListedAutomationReference({ automation, label }: { automation: ListedAutomation; label: ReactNode }) {
  const { t } = useTranslation("automations");
  const { id, name } = automation;
  const open = (from: HTMLElement | null) => openAutomationBeside(id, { fromSlot: deskSourceSlot(from) });
  const { anchor, trigger, card } = useReferenceCardOn<HTMLElement>(from => () => open(from), surface => {
    const { when, timezone } = automation.live ?? automation.latest;
    return <ReferenceCard {...surface} name={id}
      header={<><Icon name="automation" className="size-3.5 flex-none" /><span>{id}</span><AutomationMark automation={automation} /></>}
      action={<ReferenceOpenButton kind="automation" open={() => { surface.close(); open(surface.anchor.current); }} />}>
      <Summary title={name} detail={whenText(t, when, timezone)} />
    </ReferenceCard>;
  });
  return <><ReferenceName anchor={anchor} kind="automation" name={id} {...trigger}>{label}</ReferenceName>{card}</>;
}

function Summary({ title, detail, dropped }: { title: string; detail: string; dropped?: boolean }) {
  return <><strong className={cn("mt-1 block wrap-anywhere", dropped && "line-through opacity-60")}>{title}</strong>
    {detail && <div className="mt-1 line-clamp-2 whitespace-pre-line wrap-anywhere text-muted">{detail}</div>}</>;
}

type ReadReferenceProps<T, Key extends QueryKey> = {
  kind: "deliverable" | "check";
  name: string;
  options: UseQueryOptions<T, Error, T, Key>;
  destination: (data: T) => ((fromSlot: PressedAt | null) => void) | undefined;
  summary: (data: T | undefined) => { header: ReactNode; body: ReactNode };
};

function ReadReference<T, Key extends QueryKey>({ label, opens = false, canPreview, ...props }: ReadReferenceProps<T, Key> & {
  label?: ReactNode; opens?: boolean; canPreview?: (anchor: HTMLElement) => boolean;
}) {
  const { kind, name, options, destination } = props;
  const client = useQueryClient();
  const { anchor, trigger, card } = useReferenceCardOn<HTMLElement>((source, previewed) => {
    const fromSlot = deskSourceSlot(source);
    const resolve = (data: T) => {
      const follow = destination(data);
      return follow && (() => follow(fromSlot));
    };
    const read = previewed ? client.getQueryState<T>(options.queryKey) : undefined;
    if (read?.status === "success" && read.fetchStatus === "idle" && read.data !== undefined) {
      const follow = resolve(read.data);
      if (follow) return follow;
    }
    return client.fetchQuery(options).then(resolve, () => undefined);
  }, surface => <ReadReferenceCard {...props} surface={surface} />, { opens, canPreview });
  return <><ReferenceName anchor={anchor} kind={kind} name={name} {...trigger}>{label ?? name}{opens && <OpensHereMark />}</ReferenceName>{card}</>;
}

/**
 * The name folds with the sentence, its mark after the last letter: `inline` in place of the button's box, on a span
 * because a <button> is laid out as a box whatever its display.
 */
function ReferenceName({ anchor, kind, name, children, ...trigger }: Omit<ComponentProps<"span">, "ref"> & {
  anchor: RefObject<HTMLElement | null>; kind: "deliverable" | "check" | "automation"; name: string;
}) {
  return <Button asChild variant="ref" className="inline"><span ref={anchor} role="button" tabIndex={0} {...{ [`data-${kind}-reference`]: name }} {...trigger}
    onKeyDown={pressByKey}>{children}</span></Button>;
}

/** Enter and Space press a reference as they press a button. */
function pressByKey(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.click();
}

function ReadReferenceCard<T, Key extends QueryKey>({ surface, kind, name, options, destination, summary }: ReadReferenceProps<T, Key> & {
  surface: ReferenceCardSurface;
}) {
  const read = useQuery({ ...options, retryOnMount: false });
  const data = read.isError ? undefined : read.data;
  const { header, body } = summary(data);
  const follow = data === undefined ? undefined : destination(data);
  return <ReferenceCard {...surface} name={name} header={header} action={follow && <ReferenceOpenButton kind={kind}
    open={() => { const fromSlot = deskSourceSlot(surface.anchor.current); surface.close(); follow(fromSlot); }} />}>
    <ReferenceCardBody error={read.error} retry={retryUnlessMissing(read.error, read.refetch)} pending={read.isPending}>
      {body}
    </ReferenceCardBody>
  </ReferenceCard>;
}
