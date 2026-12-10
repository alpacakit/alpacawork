import type { AutomationAi } from '@alpacawork/contract/automation-program';
import { instructionLessonsProgram } from '@alpacawork/contract/automation-program-assets';
import { instructionLessonsWords } from './words.js';

export function instructionLessons(locale: keyof typeof instructionLessonsWords, worker: AutomationAi | null) {
  const { name, trigger, run, ...words } = instructionLessonsWords[locale];
  const source = instructionLessonsProgram.replace('/* @worker */', () => worker ? 'worker: ' + JSON.stringify(worker) : '')
    .replace('@triggerDescription', () => trigger).replace('@runDescription', () => run);
  return { name, files: [{ path: 'main.ts', source }, { path: 'words.ts', source: 'export const words = ' + JSON.stringify(words, null, 2) + ';\n' }] };
}
