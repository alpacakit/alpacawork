import { useTranslation } from "react-i18next";
import { TaskIcon, TaskLabel } from "@/components/ui/state-label";
import { TaskId } from "@/components/ui/task-id";
import { useStartOrder, useWaiters } from "@/data/queries";
import type { Task } from "@/data/types";
import { asNamedItem, type NamedItem, type OrderItem } from "@/domain/start-order";
import { cn } from "@/lib/utils";

/** The list's and the tree's word in place of "Queued" while a task waits for others; null when it does not. */
export function useOrderWord(task: Task): { shown: string; items: OrderItem[] } | null {
  const { t } = useTranslation("reader");
  const order = useStartOrder(task);
  if (!order?.waitingFor.length) return null;
  const items = order.waitingFor, first = items[0]!;
  const shown = items.length <= 2 ? t("order.list.wait", { ids: items.map(each => each.id).join(t("order.separator")) })
    : t("order.list.waitMore", { id: first.id, count: items.length - 1 });
  return { shown, items };
}

/** The list's word on a row others wait for: which tasks wait for it to finish; null when none. */
export function useWaitedWord(task: Task): { shown: string; items: NamedItem[] } | null {
  const { t } = useTranslation("reader");
  const waiters = useWaiters(task.id);
  if (!waiters.length) return null;
  const items = waiters.map(asNamedItem);
  return { shown: items.length === 1 ? t("order.list.waited", { id: items[0]!.id })
    : t("order.list.waitedMore", { id: items[0]!.id, count: items.length - 1 }), items };
}

/** One task, as a press that opens it: its state icon, ID and title, then its state in words. */
export function OrderLink({ item, onFollow, word = true, className }: { item: OrderItem | NamedItem; onFollow: (id: string) => void; word?: boolean; className?: string }) {
  const { t } = useTranslation("reader");
  const prerequisite = item.kind === "prerequisite" ? item : null;
  return <button type="button" data-order-task={item.id} onClick={() => onFollow(item.id)}
    className={cn("flex min-w-0 max-w-full items-center gap-2 rounded-control text-left hover:underline", className)}>
    <span className="flex min-w-0 items-center gap-1.5">
      <TaskIcon task={item} className="size-3.5 flex-none" />
      <TaskId id={item.id} className="flex-none text-xs tabular-nums text-muted" />
      <span className="min-w-0 truncate text-ink">{item.title}</span>
    </span>
    {word && <TaskLabel task={item} />}
    {/* Done or stopped, but a Run of it has not ended: it still waits for that. */}
    {word && prerequisite && !prerequisite.finished && (item.state === "done" || item.state === "stopped")
      && <span className="flex-none text-xs text-ink">{t("order.runEnding")}</span>}
  </button>;
}

/** The list tip's body: each task named, the one to look at first on top. */
export function OrderTipBody({ items, onFollow }: { items: (OrderItem | NamedItem)[]; onFollow: (id: string) => void }) {
  return <div data-order-tip className="mt-1 grid gap-1.5">
    {items.map(each => <OrderLink key={each.id} item={each} onFollow={onFollow} />)}
  </div>;
}

/** History's structured dependency IDs, said in the reader's words with the tasks' titles. */
export function orderRecordWords(change: { after: string[]; previous: string[] }, titleOf: (id: string) => string | undefined,
  t: (key: string, values?: Record<string, unknown>) => string): { text: string; description: string } {
  const { after, previous: before } = change;
  const named = (id: string) => {
    const title = titleOf(id);
    return title ? `${id} ${title}` : id;
  };
  const previous = before.length ? t("order.history.previous", { ids: before.join(t("order.separator")) }) : "";
  if (!after.length) return { text: t("order.history.cleared"), description: previous };
  return { text: t("order.history.set", { ids: after.join(t("order.separator")) }),
    description: [...after.map(id => `- ${named(id)}`), ...(previous ? ["", previous] : [])].join("\n") };
}
