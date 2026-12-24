import { navigate } from "@/lib/history";
import { faceOf, storedReaderTask, useViewStore } from "@/state/view-store";

const taskPlace = () => {
  const state = useViewStore.getState();
  const task = storedReaderTask(state);
  const { pane, summary } = state.reader;
  return { list: state.list, project: state.project, task, pane, summary, view: state.view,
    path: state.filePath?.taskId === task ? state.filePath?.path : undefined };
};

/** The list and the task last read beside it: coming back from another face finds them so. */
let left: ReturnType<typeof taskPlace> | undefined;
useViewStore.subscribe(state => { if (faceOf(state) === "use") left = taskPlace(); });

/** Shows the list of tasks where it was last left, as the other faces open where they were. */
export function returnToTasks() {
  const place = left;
  navigate(() => {
    const view = useViewStore.getState();
    view.showAutomations(null);
    view.setList(place?.list ?? "inbox");
    // Another project was chosen since: its list is what the person comes to.
    if (!place?.task || place.project !== view.project) return;
    // From the base up, as they stood over one another: History or the summary, the tab, its folder, the item opened.
    view.openTask(place.task, { reader: true, event: null });
    view.setReaderSummary(place.summary);
    if (place.pane !== "task") view.setReaderPane(place.pane);
    if (place.path !== undefined) view.showFileList(place.task, place.path);
    if (place.view) view.setView(place.view);
  });
}
