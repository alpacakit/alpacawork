import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine, WidgetDisclosure } from "@/components/ui/disclosure";
import { TURN_SUMMARY_ROW, TurnRowHead } from "@/features/reader/turns/TurnRowHead";
import { turnTitle } from "@/features/reader/turns/turn-checks";
import type { DeliverableTurn, DeliverableTurnIndex, TurnDeliverable } from "./deliverable-turns";
import type { DeliverableSummary } from "./side-shared";

/** How many deliverables a turn shows before its "more" line. */
const ROWS = 3;

type Entry = TurnDeliverable | { item: DeliverableSummary; version?: undefined };
type Row = (entry: Entry) => ReactNode;
/** Whether a row is unread. */
type Fresh = (entry: Entry) => boolean;

function TurnGroup({ taskId, turn, row, fresh }: { taskId: string; turn: DeliverableTurn; row: Row; fresh: Fresh }) {
  const { t } = useTranslation(["ui", "reader"]);
  const [more, setMore] = useState(false);
  const shown = turn.rows.slice(0, ROWS);
  const rest = turn.rows.slice(ROWS);
  const head = turn.turn.number === null ? null : turn.turn;
  const title = head ? turnTitle(taskId, head.headings) : "";
  return (
    <div data-deliverable-turn={turn.turn.number ?? "after-report"}>
      {/* The same head as a turn's checks, with the report on one line: the rows under it carry what changed. */}
      <div className={`${TURN_SUMMARY_ROW} pb-1`}>
        <TurnRowHead
          number={turn.turn.number ?? t("reader:deliverable.afterReport")}
          live={head?.live ?? false}
          at={head?.from ?? turn.rows[0]?.version.created_at ?? null}
          title={title || (head && !head.live ? t("reader:turns.checklist.turnView.noReport") : "")}
          quiet={!title}
          lines={1}
        />
      </div>
      <div className="px-2">
        <ul className="m-0 flex list-none flex-col p-0">{shown.map(row)}</ul>
        {rest.length > 0 && (
          <>
            <DisclosureBody open={more}>
              <ul className="m-0 flex list-none flex-col p-0">{rest.map(row)}</ul>
            </DisclosureBody>
            <MoreLine
              data-motion-key="more"
              label={more ? t("inbox.widgets.collapse") : t("inbox.widgets.more", { n: rest.length })}
              open={more}
              fresh={!more && rest.some(fresh)}
              onClick={() => setMore(open => !open)}
            />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The deliverables by the turn that added their versions, as the checks are listed by turn: the newest such turn (or
 * what was added after the newest report) first, then the older ones, folded under "earlier turns", and at
 * their end the deliverables no turn added.
 */
export function DeliverableTurnList({ taskId, index, row, fresh }: {
  taskId: string;
  index: DeliverableTurnIndex;
  row: Row;
  fresh: Fresh;
}) {
  const { t } = useTranslation("reader");
  const [newest, ...older] = index.turns;
  const turnList = (turns: readonly DeliverableTurn[]) => (
    <ul data-turn-index-list className="my-0 list-none p-0">
      {turns.map(turn => (
        <li key={turn.turn.number ?? "after-report"} data-motion-key={`turn:${turn.turn.number ?? "after-report"}`} data-motion-holder className="relative py-1">
          <TurnGroup taskId={taskId} turn={turn} row={row} fresh={fresh} />
        </li>
      ))}
    </ul>
  );
  const earlierFresh = index.earlier.some(item => fresh({ item }));
  // Like the checks' earlier items, the deliverables no turn added close the earlier turns, or stand alone without them.
  const before = index.earlier.length > 0 && (
    <div data-deliverable-earlier data-motion-key="earlier">
      <WidgetDisclosure key={taskId} label={t("deliverable.beforeTurns")} count={index.earlier.length} fresh={earlierFresh}>
        <ul className="m-0 flex list-none flex-col p-0">{index.earlier.map(item => row({ item }))}</ul>
      </WidgetDisclosure>
    </div>
  );
  return (
    <div data-deliverable-turns data-deliverable-turns-task={taskId} className="@container/turns">
      {newest && turnList([newest])}
      {older.length > 0 ? (
        <div data-motion-key="older">
          <WidgetDisclosure key={taskId} data-turn-older-toggle label={t("turns.checklist.turnView.olderTurns")} count={older.length}
            fresh={earlierFresh || older.some(({ rows }) => rows.some(fresh))}>
            {turnList(older)}
            {before}
          </WidgetDisclosure>
        </div>
      ) : before}
    </div>
  );
}
