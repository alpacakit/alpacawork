import { instructionLessonsProgram } from '@alpacawork/contract/automation-program-assets';
import { instructionLessonsWords } from './words.js';

export function instructionLessons(locale: keyof typeof instructionLessonsWords) {
  const { name, condition, run, ...words } = instructionLessonsWords[locale];
  const source = instructionLessonsProgram
    .replace('@conditionDescription', () => condition).replace('@runDescription', () => run);
  return { name, files: [{ path: 'main.ts', source }, { path: 'words.ts', source: 'export const words = ' + JSON.stringify(words, null, 2) + ';\n' }] };
}
