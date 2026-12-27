import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { WORK_FOLDER, baseName, type FileShelves } from "@/domain/task-files";
import type { useShelfSheet } from "./file-shelves";

/** The folders of a sheet (useShelfSheet) as its filters: every file in `root` (named `all`), each folder in it, and the work files set apart. */
export function FolderFilter({ shelves, sheet: { top, chip }, root = "", all, onChange }: {
  shelves: FileShelves; sheet: Pick<ReturnType<typeof useShelfSheet>, "top" | "chip">; root?: string; all: string; onChange: (folder: string) => void;
}) {
  const { t } = useTranslation("reader");
  const folders: [string, string, number][] = [];
  if (shelves.folder.length > 0) folders.push([root, all, shelves.folder.length]);
  for (const { path, count } of top) folders.push([path, baseName(path), count]);
  if (shelves.work.length > 0) folders.push([WORK_FOLDER, t("files.work"), shelves.work.length]);
  return <Seg label={t("files.path")} items={folders} value={chip} onChange={onChange} onAgain={() => onChange(chip)} />;
}
