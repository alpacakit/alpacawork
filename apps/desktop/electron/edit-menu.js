export function editMenuItems({ isEditable, selectionText, editFlags }, text) {
  const items = [];
  const add = role => items.push({ role, label: text[role] });
  if (isEditable && editFlags.canCut) add('cut');
  if ((isEditable || selectionText) && editFlags.canCopy) add('copy');
  if (isEditable && editFlags.canPaste) add('paste');
  if (isEditable && editFlags.canSelectAll) add('selectAll');
  return items;
}
