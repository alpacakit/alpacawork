/** Both tabs share the draft and the controls for saving it, including while either tab awaits a read. */
export function serverDraftActions({ dirty, writeDisabled, awaited, writes }: {
  dirty: boolean; writeDisabled: boolean; awaited: boolean;
  writes: { pending: boolean; busy: boolean; blocked: boolean };
}) {
  const edit = !writeDisabled && !writes.busy && !writes.blocked;
  const reread = !writes.pending && !awaited;
  return { edit, discard: dirty && !writes.pending, save: dirty && edit && reread, reread };
}
