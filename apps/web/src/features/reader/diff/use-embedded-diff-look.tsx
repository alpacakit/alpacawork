import { useMemo } from "react";
import { SourceViewToggle } from "../viewer/Viewer";
import { chooseLook, useLookChoice } from "../viewer/viewer-look";
import { diffLooks, type DiffEntry } from "./diff-files";

/**
 * Shared prose-vs-source reading look for embedded `UnifiedFileDiff` panels,
 * backed by the same `useLookChoice` device preference as the full diff viewer.
 */
export function useEmbeddedDiffLook(files: readonly DiffEntry[]) {
  const choice = useLookChoice();
  const looks = useMemo(() => diffLooks(files), [files]);
  const showSource = choice.source;
  const actions = looks.source ? (
    <SourceViewToggle showSource={showSource} onChange={(next) => chooseLook({ source: next })} />
  ) : null;
  return { showSource, actions };
}
