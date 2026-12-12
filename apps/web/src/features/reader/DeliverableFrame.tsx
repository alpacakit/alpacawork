import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { deliverableComparison, deliverableFrame, deliverablePartPath, deliverableStoredPart, deliverableSummary, fileFormat } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import { useWorkspaceInfo } from "@/data/queries";
import { api, FILE_READ_BYTES } from "@/data/resources";
import { decodeText } from "@/domain/text-bytes";
import { DiffBlock } from "./diff/DiffBlock";
import { HtmlFrame, isHtml } from "./files/HtmlFrame";

type Part = z.infer<typeof deliverableStoredPart>;
type Mode = "whole" | "change" | "compare";
type Props = {
  deliverable: string; version?: number; part?: string; against?: number; show?: Mode;
  size: "inline" | "card" | "full";
};

const listSchema = z.array(deliverableSummary);
function useDeliverableRead<T>(schema: z.ZodType<T>, params: Record<string, string>, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const search = new URLSearchParams(params).toString();
  return useQuery({ queryKey: ["deliverables", root, search, params.task ?? null], enabled: enabled && !!root,
    queryFn: ({ signal }) => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal) });
}
export function useTaskDeliverables(task?: string) {
  return useDeliverableRead(listSchema, { task: task ?? "" }, !!task);
}

function PartPreview({ id, version, part }: { id: string; version: number; part: Part }) {
  const { t } = useTranslation("reader");
  const name = part.path ?? part.label;
  const format = fileFormat(name);
  const url = deliverablePartPath(id, version, part.label);
  const readText = part.kind === "file" && !isHtml(name) && !!format && (!format.kind || format.kind === "diff");
  const bytes = useQuery({ queryKey: ["deliverable-content", useWorkspaceInfo(info => info.root), url], enabled: readText,
    staleTime: Infinity, queryFn: ({ signal }) => api.requestBytes(url, FILE_READ_BYTES, signal) });
  if (part.kind !== "file") {
    const href = part.kind === "commit" ? null : part.ref;
    return href && /^https?:\/\//i.test(href) ? <a className="inline-link break-all" href={href} target="_blank" rel="noreferrer">{href}</a> : <code className="break-all">{part.ref}</code>;
  }
  if (isHtml(name)) return <HtmlFrame url={url} name={name} />;
  if (format?.kind === "image") return <img className="mx-auto block max-h-72 max-w-full object-contain" src={url} alt={part.label} />;
  if (format?.kind === "video") return <video className="w-full" controls src={url} />;
  if (format?.kind === "audio") return <audio className="w-full" controls src={url} />;
  if (bytes.data) {
    const text = decodeText(bytes.data);
    if (text !== null) return format?.kind === "diff" ? <DiffBlock text={text} /> : <pre className="m-0 max-h-72 overflow-auto whitespace-pre-wrap text-sm">{text}</pre>;
  }
  return <a className="inline-link" href={url} target="_blank" rel="noreferrer">{name} · {typeof part.bytes === "number" && part.bytes + " B · "}{t("deliverable.open")}</a>;
}

export function DeliverableLink({ children, ...props }: Omit<Props, "size"> & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><Button variant="ref" onClick={() => setOpen(true)}>{children}</Button>
    {open && <FrameDialog {...props} onClose={() => setOpen(false)} />}</>;
}
function FrameDialog({ onClose, ...props }: Omit<Props, "size"> & { onClose: () => void }) {
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent size="large" aria-describedby={undefined}><DialogHeading title={props.deliverable} />
      <DialogBody><DeliverableFrame {...props} size="full" /></DialogBody>
    </DialogContent></Dialog>;
}

export function DeliverableFrame(props: Props) {
  const { t } = useTranslation("reader");
  const { deliverable: id, size } = props;
  const [version, setVersion] = useState(props.version);
  const [show, setShow] = useState<Mode>(props.show ?? "whole");
  const [label, setLabel] = useState(props.part);
  const [opened, setOpened] = useState(false);
  const [metadata, setMetadata] = useState(false);
  const read = useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id });
  const data = read.data, current = data?.version, run = data?.run;
  const base = props.against ?? current?.based_on;
  const comparison = useDeliverableRead(deliverableComparison, { id, from: String(base), to: String(current?.number) },
    show === "compare" && !!base && !!current);
  if (!data) return <span>{read.error ? read.error.message : id}</span>;
  const parts = data.parts.filter(p => p.role === (show === "change" ? "change" : "whole"));
  const pairs = comparison.data?.parts.filter(p => p.from?.role === "whole" || p.to?.role === "whole") ?? [];
  const options = (show === "compare" ? pairs : parts).map(p => p.label);
  const selected = label && options.includes(label) ? label : options[0];
  const part = parts.find(p => p.label === selected);
  const pair = pairs.find(p => p.label === selected);
  const preview = (p: Part, n: number) => <PartPreview id={id} version={n} part={p} />;
  const canChange = !!current?.change || data.parts.some(p => p.role === "change");
  return <section data-deliverable={id} className="my-2 flex min-w-0 flex-col gap-2 rounded-md border border-line bg-paper p-3 text-ink">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <strong className="font-medium"><span className="mr-2 text-sm text-muted">{id}</span>{data.deliverable.name}</strong>
      {current && <Button variant="quiet" disabled={current.number === data.latest} onClick={() => setVersion(undefined)}>
        @{current.number}{current.number !== data.latest && " · " + t("deliverable.latest", { n: data.latest })}
      </Button>}
    </header>
    {options.length > 1 && !(size === "inline" && props.part) && <div className="flex flex-wrap gap-1">{options.map(option =>
      <Button key={option} variant={option === selected ? "outline" : "quiet"} aria-pressed={option === selected} onClick={() => setLabel(option)}>{option}</Button>)}</div>}
    {show === "compare" && current && base && pair ? pair.diff ? <DiffBlock text={pair.diff} /> :
      <div className="grid grid-cols-2 gap-2">{([["from", base], ["to", current.number]] as const).map(([side,n]) =>
        <div className="min-w-0" key={side}><div className="mb-1 text-xs text-muted">@{n}</div>
          {pair[side] ? preview(pair[side], n) : t(side === "from" ? "deliverable.added" : "deliverable.removed")}</div>)}</div>
      : show === "compare" ? comparison.error?.message : current && part ? preview(part, current.number) : null}
    {current?.change && show !== "compare" && <div className="text-sm">{current.change}</div>}
    {!current && <div className="text-sm text-muted">{data.deliverable.note || t("deliverable.noVersion")}</div>}
    <footer className="flex flex-wrap items-center gap-1 border-t border-rule pt-1">
      {size !== "inline" && current && <>{(["whole","change","compare"] as const).map(mode =>
        <Button key={mode} aria-pressed={show === mode} variant={show === mode ? "outline" : "quiet"}
          disabled={mode === "change" && !canChange || mode === "compare" && !base} onClick={() => setShow(mode)}>{t("deliverable." + mode)}</Button>)}
        <Button variant="quiet" aria-expanded={metadata} onClick={() => setMetadata(!metadata)}>{t("deliverable.production")}</Button></>}
      {size !== "full" && <Button variant="quiet" className="ml-auto" onClick={() => setOpened(true)}>{t("deliverable.open")}</Button>}
    </footer>
    {metadata && current && <div className="grid gap-1 text-sm text-muted">
      <div>{[current.created_at, run?.id ?? t("deliverable." + current.source)].join(" · ")}</div>
      {run && <>
        <div>{[run.observedModel || (run.launch.modelId && t("deliverable.launchModel") + " · " + run.launch.modelId),
          run.launch.effort, ...(run.skills ?? [])].filter(Boolean).join(" · ")}</div>
        <div>{[run.started_at, run.ended_at].filter(Boolean).join(" – ")} · {t("deliverable.runVersions")} {run.versionCount}</div>
        <div>{t("deliverable.tokenCounts")}</div>
        {Object.entries(run.usage).map(([key, counts]) => <div key={key}>
          {t("turns.stats." + key)} · {[counts.run, counts.observed, counts.unallocated].map(n => n?.toLocaleString() ?? "—").join(" · ")}
        </div>)}
      </>}
    </div>}
    {opened && <FrameDialog {...props} version={current?.number} part={selected} show={show} onClose={() => setOpened(false)} />}
  </section>;
}
