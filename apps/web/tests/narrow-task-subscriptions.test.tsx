import { Profiler } from "react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import { TooltipProvider } from "../src/features/inbox/ui/tooltip";
import { queryClient } from "../src/data/query-client";
import { indexPeople } from "../src/domain/people";
import { mapWorkspace } from "../src/data/map";
import { useReaderIndex, useStartOrder, useTask, useTaskIndexFor, useWaiters } from "../src/data/queries";
import { createWorkspaceStore, publishWorkspace, WorkspaceContext, type WorkspaceData } from "../src/data/workspace-store";
import { useMessageParts } from "../src/features/coordinator/SentMessage";
import { MentionMarks } from "../src/features/coordinator/parts";
import { MarkdownBody } from "../src/features/reader/MarkdownBody";
import { OrderList, useWaitedWord } from "../src/features/reader/StartOrder";
import { StatusTime, WaitedNote } from "../src/features/tree/RowStatus";
import { baselines, dto, indexOf, tree } from "./fixtures";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import type { Task } from "../src/data/types";

const NO_SKILLS: readonly { name: string }[] = [];
const NOOP = () => {};

// The row works out what waits on the task and hands it to WaitedNote; render them together as the row does.
function WaitedFor({ task }: { task: Task }) {
  return <WaitedNote waited={useWaitedWord(task)} />;
}

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); });

function toWorkspaceData(index: ProjectedIndexDTO): WorkspaceData {
  const mapped = mapWorkspace(index, baselines([]));
  return {
    ...mapped,
    people: indexPeople(index),
    liveTurnStarts: index.liveTurnStarts,
    drawing: { root: index.root, restoredAt: null },
    finishedMarksVersion: `${index.generation}:${index.finishedMarksPv}`,
    info: {
      root: index.root,
      rev: index.rev,
      checkpointAt: "",
      automationsVersion: index.automationsVersion,
      writable: true,
      migrationVerify: false,
      errors: [],
      staleIds: index.staleIds,
      runs: index.runs,
      profiles: [],
      attachmentBytes: 1024,
      projects: index.projects,
      presence: index.presence,
      host: index.host,
      coordinatorWork: index.coordinatorWork,
      counts: index.counts,
      home: index.home,
    },
  };
}

test("updating an unrelated task does not re-render task-scoped hooks or markdown/row views", () => {
  const initialIndex = indexOf(tree({
    tasks: [
      dto({ id: "T1", title: "Alpha", state: "doing" }),
      dto({ id: "T2", title: "Unrelated", state: "doing" }),
      dto({ id: "T3", title: "Prerequisite", state: "doing" }),
    ],
    startOrder: {
      T1: {
        waiting: true,
        started: false,
        after: [{ task: "T3", title: "Prerequisite", state: "doing", lifecycle: "active", finished: false }],
      },
    },
  }));
  const initialData = toWorkspaceData(initialIndex);
  const store = createWorkspaceStore(initialData);
  const initialT1 = initialData.tasks.find((task) => task.id === "T1")!;
  const initialMarkdownTask = { ...initialT1, files: [] };

  const renders = { hooks: 0, markdown: 0, status: 0, waited: 0, order: 0, mentions: 0 };
  let observedTitle = "";
  let observedOrderCount = 0;
  let observedMessageTitle = "";
  let observedChildLive = 0;

  function ScopedHooks({ task }: { task: Task }) {
    renders.hooks += 1;
    const row = useTask(task.id);
    const order = useStartOrder(task);
    useWaiters(task.id);
    const readerIndex = useReaderIndex(task);
    const subtreeIndex = useTaskIndexFor(task.id);
    const parts = useMessageParts("Check T1", NO_SKILLS);
    observedTitle = row?.title ?? "";
    observedOrderCount = order?.after.length ?? 0;
    observedChildLive = subtreeIndex.childCounts?.T1?.live ?? readerIndex.childCounts?.T1?.live ?? 0;
    const label = parts.find((part) => part.kind === "task");
    observedMessageTitle = label?.kind === "task" ? (label.title ?? "") : "";
    return null;
  }

  render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceContext value={store}>
        <TooltipProvider>
          <ScopedHooks task={initialT1} />
          <Profiler id="mentions" onRender={() => { renders.mentions += 1; }}>
            <MentionMarks text="Check T1" />
          </Profiler>
          <Profiler id="markdown" onRender={() => { renders.markdown += 1; }}>
            <MarkdownBody task={initialMarkdownTask} text={`See T1 and ${location.origin}/?task=T1`} onFollow={NOOP} />
          </Profiler>
          <Profiler id="status" onRender={() => { renders.status += 1; }}>
            <StatusTime task={initialT1} />
          </Profiler>
          <Profiler id="waited" onRender={() => { renders.waited += 1; }}>
            <WaitedFor task={initialT1} />
          </Profiler>
          <Profiler id="order" onRender={() => { renders.order += 1; }}>
            <OrderList task={initialT1} form="beside" onFollow={NOOP} onClose={NOOP} />
          </Profiler>
        </TooltipProvider>
      </WorkspaceContext>
    </QueryClientProvider>,
  );

  expect(observedTitle).toBe("Alpha");
  expect(observedOrderCount).toBe(1);
  expect(observedMessageTitle).toBe("Alpha");
  const afterMount = { ...renders };

  // Patch only unrelated task T2 (preserving untouched row references, as resources.patchRecord does).
  const unrelatedUpdate: ProjectedIndexDTO = {
    ...initialIndex,
    rev: initialIndex.rev + 1,
    tasks: initialIndex.tasks.map((row) => (row.id === "T2" ? { ...row, title: "Unrelated changed" } : row)),
    counts: {
      ...initialIndex.counts,
      children: {
        ...initialIndex.counts.children,
        T2: { live: 1, finished: 1, states: { todo: 0, doing: 1, error: 0, waiting: 0, held: 0, done: 1, stopped: 0 }, runningBelow: 0, below: 2 },
      },
    },
  };
  act(() => { publishWorkspace(store, toWorkspaceData(unrelatedUpdate)); });

  expect(renders).toEqual(afterMount);

  // Patch prerequisite T3: start-order / reader-index consumers of T1 must re-render.
  const prerequisiteUpdate: ProjectedIndexDTO = {
    ...unrelatedUpdate,
    rev: unrelatedUpdate.rev + 1,
    tasks: unrelatedUpdate.tasks.map((row) => (row.id === "T3" ? { ...row, state: "done" } : row)),
  };
  act(() => { publishWorkspace(store, toWorkspaceData(prerequisiteUpdate)); });
  expect(renders.hooks).toBeGreaterThan(afterMount.hooks);

  // Patch T1 itself: task-scoped hooks and sent-message mention resolution must observe the new title,
  // while MentionMarks stays unsubscribed from task titles.
  const targetUpdate: ProjectedIndexDTO = {
    ...prerequisiteUpdate,
    rev: prerequisiteUpdate.rev + 1,
    tasks: prerequisiteUpdate.tasks.map((row) => (row.id === "T1" ? { ...row, title: "Alpha updated" } : row)),
  };
  act(() => { publishWorkspace(store, toWorkspaceData(targetUpdate)); });
  expect(observedTitle).toBe("Alpha updated");
  expect(observedMessageTitle).toBe("Alpha updated");
  expect(renders.mentions).toBe(afterMount.mentions);

  // Patch T1's child counts: scoped indexes compare ChildCount by reference and must observe the replacement.
  const childCountUpdate: ProjectedIndexDTO = {
    ...targetUpdate,
    rev: targetUpdate.rev + 1,
    counts: {
      ...targetUpdate.counts,
      children: {
        ...targetUpdate.counts.children,
        T1: { live: 2, finished: 0, states: { todo: 1, doing: 1, error: 0, waiting: 0, held: 0, done: 0, stopped: 0 }, runningBelow: 1, below: 2 },
      },
    },
  };
  act(() => { publishWorkspace(store, toWorkspaceData(childCountUpdate)); });
  expect(observedChildLive).toBe(2);
});
