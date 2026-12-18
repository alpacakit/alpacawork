import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatLogTime } from "@/domain/time";
import { REF_TOUCH } from "./AutomationMark";
import type { Review } from "./shape";

export function ReviewSummary({ review }: { review: Review }) {
  const { t, i18n } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  if (review.state === "running") return <span>{t("review.running")}</span>;
  if (review.state === "unavailable") return <span>{t("review.unavailable")}</span>;
  if (!review.findings.length) return <span>{t("review.ok")}</span>;
  const must = review.findings.filter(finding => finding.level === "must");
  const notes = review.findings.filter(finding => finding.level === "note");
  return <div data-automation-review>
    {!must.length && <p data-automation-review-conclusion className="m-0">{t("review.noRequiredFixes")}</p>}
    {must.map((finding, at) => <div key={at} data-automation-finding="must" className="mb-1">
      <p className="m-0 font-semibold">{t("review.must", { text: finding.title ?? finding.text })}</p>
      {finding.title && finding.text !== finding.title && <p className="m-0">{finding.text}</p>}
    </div>)}
    <Button variant="ref" data-automation-review-open aria-expanded={open} className={REF_TOUCH} onClick={() => setOpen(!open)}>
      {t(open ? "review.close" : "review.open")}
    </Button>
    {open && <div className="mt-1">
      {review.summary && <p className="m-0 mb-1 text-muted">{review.summary}</p>}
      {notes.map((finding, at) => <div key={at} data-automation-finding="note" className="mb-1">
        <p className="m-0">{t("review.note", { text: finding.title ?? finding.text })}</p>
        {finding.title && finding.text !== finding.title && <p className="m-0 text-muted">{finding.text}</p>}
        <span className="font-mono text-xs text-muted">{finding.file}{finding.line ? `:${finding.line}` : ""}</span>
      </div>)}
      {review.model && review.at && <p className="m-0 text-xs text-muted">{review.model}{t("join")}{formatLogTime(review.at, i18n.language)}</p>}
    </div>}
  </div>;
}
