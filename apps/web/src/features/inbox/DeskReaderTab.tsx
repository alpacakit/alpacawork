import { useState } from "react";
import { useReaderTask } from "@/data/queries";
import { Reader } from "@/features/reader/Reader";
import { OpenTaskTabBody } from "./TaskTabs";
import { isItemTab, tabOwner, type ItemKind, type TabRef } from "./tab-kinds";

export function DeskReaderTab({ tab }: { tab: TabRef }) {
  if (tab.kind === "task") return <Reader mode="embedded" chrome="history" taskTab={tab} />;
  const owner = tabOwner("", tab);
  return isItemTab(tab) && owner ? <ItemBody owner={owner} tab={tab} /> : null;
}

function ItemBody({ owner, tab }: { owner: string; tab: TabRef<ItemKind> }) {
  const task = useReaderTask(owner);
  const [source, setSource] = useState(false);
  return <OpenTaskTabBody task={owner} project={task?.projectId ?? ""} activeTab={tab} showSource={source} onShowSource={setSource} />;
}
