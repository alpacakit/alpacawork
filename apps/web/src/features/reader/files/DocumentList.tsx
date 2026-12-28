import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { baseName, folderOf, type TaskFile } from "@/domain/task-files";
import { formatNoticeTime } from "@/domain/time";
import { closeView } from "@/state/history-step";
import { closeDeskTab, useVisibleTaskTab } from "../../inbox/desk-tabs";
import { iconForFile } from "../../inbox/side-preview";
import { openReaderFile } from "../../inbox/state";
import { SummaryCounts, useDiffNaming } from "../diff/DiffPages";
import { DiffTitle } from "../diff/commits";

/** The documents of a folder of `owner` (a Task or a project), a row each as a deliverable's: the mark of its kind, its path `under` the folder shown, and when it was written. */
export function DocumentList({ owner, files, under }: { owner: string; files: readonly TaskFile[]; under: string }) {
  const { t } = useTranslation("reader");
  const [shown, setShown] = useState(100);
  const relative = (name: string) => name.startsWith(under) ? name.slice(under.length) : name;
  return <>
    <ul className="m-0 flex list-none flex-col p-0">
      {files.slice(0, shown).map(file => <li key={file.name}>
        <DocumentRow taskId={owner} file={file} name={<><span className="text-muted">{folderOf(relative(file.name))}</span>{baseName(file.name)}</>} />
      </li>)}
    </ul>
    {files.length > shown && <Button variant="quiet" className="self-start" onClick={() => setShown(count => count + 100)}>
      {t("ruleTab.more", { shown, total: files.length })}
    </Button>}
  </>;
}

/** What a list's rows have open in a tab of its own now, and the way to close it, for a row pressed again. */
export function useTabRow<T>(taskId: string, select: Parameters<typeof useVisibleTaskTab<T>>[1]) {
  const { value, entry, desk } = useVisibleTaskTab(taskId, select);
  return { value, close: () => entry && desk ? closeDeskTab(desk, entry) : closeView() };
}

/**
 * A document's row; it opens the document in the viewer. A report diff's leads with its commits' title, by which it is
 * told from the others (its file is named by a hash), or how much it changes where its file names no commit; its file's
 * name under it. The row of the document read now stands on the tint, and pressed again closes it, as a report's diff row does.
 */
function DocumentRow({ taskId, file, name }: { taskId: string; file: TaskFile; name: ReactNode }) {
  const naming = useDiffNaming(taskId, file);
  const heading = naming && (naming.title ? <DiffTitle title={naming.title} className="min-w-0 truncate" /> : <SummaryCounts summary={naming.summary} className="min-w-0" />);
  const { value: shown, close } = useTabRow(taskId, ref => ref.kind === "file" && ref.path === file.name ? true : undefined);
  const toggle = () => shown ? close() : openReaderFile(taskId, file.name, { sourcePane: "files" });
  return <button type="button" aria-current={shown || undefined} data-file-row={file.name}
    className="row-press flex min-h-9 min-w-0 pointer-coarse:min-h-11 touch-manipulation items-center gap-2 py-1 text-left text-base [--row-inset:--spacing(1)] active:[--row-ground:var(--press)] aria-[current=true]:[--row-ground:var(--tint)]"
    onClick={toggle}>
    <Icon name={iconForFile(file.name)} className="size-4 text-muted" />
    {heading ? <TwoLines heading={heading} name={name} /> : <span className="min-w-0 flex-1 truncate">{name}</span>}
    <span className="flex-none text-xs text-muted tabular-nums"><FileMeta file={file} /></span>
  </button>;
}

/** A row's name over its file's path in small letters. */
const TwoLines = ({ heading, name }: { heading: ReactNode; name: ReactNode }) => <span className="flex min-w-0 flex-1 flex-col py-1">
  {heading}
  <span className="min-w-0 truncate text-xs text-muted">{name}</span>
</span>;

/** The time a file was written, or why it cannot be read. */
export function FileMeta({ file }: { file: TaskFile }) {
  const { t } = useTranslation("reader");
  return file.readable === false ? <span className="text-warn">{t("ruleTab.readFailed")}</span> : <WrittenAt at={file.at} />;
}

/** A time a file was written, as the rows show it. */
export function WrittenAt({ at }: { at: string }) {
  const { i18n } = useTranslation("reader");
  return <time dateTime={at}>{formatNoticeTime(at, i18n.language)}</time>;
}
