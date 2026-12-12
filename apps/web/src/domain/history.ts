import type { TaskHistoryDTO } from "@alpacawork/contract/control";

export type HistoryEvent = TaskHistoryDTO["events"][number];
export { logKey, historyEventKey as eventKey } from "@alpacawork/contract";
