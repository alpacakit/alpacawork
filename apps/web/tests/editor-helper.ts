import { fireEvent, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

export type MountedEditorField = HTMLElement & { editor: Editor };

/** Focuses the coordinator input so the deferred Tiptap editor mounts and returns the live ProseMirror field. */
export async function activateEditor(root: ParentNode = document): Promise<MountedEditorField> {
  const initial = root.querySelector<HTMLElement>('[data-one-input]');
  if (initial && !(initial as Partial<MountedEditorField>).editor) {
    fireEvent.focus(initial);
  }
  return waitFor(() => {
    const field = root.querySelector<MountedEditorField>('[data-one-input]');
    if (!field?.editor) throw new Error('Deferred LabelEditor has not mounted yet');
    return field;
  });
}
