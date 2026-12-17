import type { UiLocale } from '@alpacawork/core/ui-language';
import { instructionLessonsProgram } from '@alpacawork/contract/automation-program-assets';
import { instructionLessonsWords } from './words.js';

function jsdoc(summary: string, detail?: string): string {
  return detail ? `/**\n * ${summary}\n *\n * ${detail}\n */` : `/** ${summary} */`;
}

export function instructionLessons(locale: UiLocale) {
  const { name, trigger, run, runDetail, ...words } = instructionLessonsWords[locale];
  const source = instructionLessonsProgram
    .replace('/** @triggerDescription */', () => jsdoc(trigger))
    .replace('/** @runDescription */', () => jsdoc(run, runDetail));
  return { name, files: [{ path: 'main.ts', source }, { path: 'words.ts', source: 'export const words = ' + JSON.stringify(words, null, 2) + ';\n' }] };
}
