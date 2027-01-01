import { useComposedRefs } from "radix-ui/internal";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useQuery } from "@tanstack/react-query";
import { deliverableFrame, deliverableGitDiff, deliverableGitDiffPath, deliverablePartPath } from "@alpacawork/contract";
import { REPORT_DIFF_SECONDS } from "@alpacawork/contract/report-diff";
import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { api } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { decodeText } from "@/domain/text-bytes";
import type { DeliverableDiffView } from "@/domain/viewer-target";
import { useDeliverableBytes, useDeliverableRead } from "./deliverable-data";
import { gitReference } from "./deliverable-git";
import { UnifiedFileDiff } from "./diff/DiffPages";
import { ExternalLinkLine } from "./ExternalLinkLine";
import { useViewerReading, useViewerScroll } from "./viewer/reading";

export function DeliverableGitDiff({ target, onFollow, inPanel }: {
  target: DeliverableDiffView;
  onFollow: (task: string) => void;
  inPanel: boolean;
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const { deliverableId: id, version, part: label, gitKind } = target;
  const frame = useDeliverableRead(deliverableFrame, { id, version: String(version) });
  const part = frame.data?.parts.find(item => item.label === label);
  const reference = gitReference(part);
  const available = reference?.kind === gitKind;
  const saved = available && part?.kind === "file";
  const bytes = useDeliverableBytes(saved ? deliverablePartPath(id, version, label) : null);
  const diffPath = deliverableGitDiffPath(id, version, label);
  const requested = useQuery({
    queryKey: ["deliverable-git-diff", root, diffPath],
    enabled: !!root && available && !saved,
    queryFn: ({ signal }) => api.readWithin(diffPath, deliverableGitDiff, (REPORT_DIFF_SECONDS + 2) * 1000, signal),
  });
  const diff = saved ? bytes.data && decodeText(bytes.data) : requested.data?.diff;
  const query = !available ? frame : saved ? bytes : requested;
  const scroll = useViewerScroll(useViewerReading());
  const scroller = useComposedRefs<HTMLDivElement>(scroll, measureScrollGutter);
  const heading = t(gitKind === "pr" ? "deliverable.gitPr" : "deliverable.gitCommit");

  return (
    <div data-deliverable-git-diff={gitKind} className="flex min-h-0 flex-1 flex-col bg-surface text-ink">
      {!inPanel && <header data-inbox-subbar="" className="flex flex-none flex-wrap items-baseline gap-x-2 border-b border-line py-2">
        <h2 className="text-sm font-semibold">{heading}{reference && ` ${reference.ref}`}</h2>
        <span className="text-xs text-muted">{t("deliverable.version", { n: version })}</span>
      </header>}
      {/* A message standing for the whole diff brings its own room above. */}
      <div ref={scroller} data-sheet-scroll="" className="min-h-0 flex-1 overflow-y-auto pt-(--page-top) pb-3 scroll-gutter [--page-top:--spacing(3)] has-[>[data-message-size=region]]:[--page-top:0px]">
        {query.isError ? (
          <ReadFailure error={query.error} retry={() => query.refetch()} size="region" />
        ) : query.isPending ? (
          <RegionSkeleton shape="text" />
        ) : diff ? (
          <UnifiedFileDiff diff={diff} fileName={part?.path ?? label} full onFollow={onFollow} />
        ) : (
          <Message
            tone="empty"
            title={t("deliverable.gitUnavailable")}
            description={reference?.url && <ExternalLinkLine href={reference.url} />}
          />
        )}
      </div>
    </div>
  );
}
