export function editMenuItems({ isEditable, selectionText, editFlags }) {
  const items = [];
  if (isEditable && editFlags.canCut) items.push({ role: 'cut' });
  if ((isEditable || selectionText) && editFlags.canCopy) items.push({ role: 'copy' });
  if (isEditable && editFlags.canPaste) items.push({ role: 'paste' });
  if (isEditable && editFlags.canSelectAll) items.push({ role: 'selectAll' });
  return items;
}
