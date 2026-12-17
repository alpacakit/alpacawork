import { labels } from './labels.js';

let menuLabels = labels.en;

export function editMenuItems({ isEditable, selectionText, editFlags }) {
  const items = [];
  const add = role => items.push({ role, label: menuLabels[role] });
  if (isEditable && editFlags.canCut) add('cut');
  if ((isEditable || selectionText) && editFlags.canCopy) add('copy');
  if (isEditable && editFlags.canPaste) add('paste');
  if (isEditable && editFlags.canSelectAll) add('selectAll');
  return items;
}

editMenuItems.setLabels = text => { menuLabels = text; };
