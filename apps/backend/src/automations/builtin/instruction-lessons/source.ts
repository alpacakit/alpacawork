import type { UiLocale } from '@alpacawork/core/ui-language';
import { instructionLessonsProgram } from '@alpacawork/contract/automation-program-assets';
import { lastChange } from './change.js';
import { instructionLessonsWords } from './words.js';

function jsdoc(summary: string, detail?: string): string {
  return detail ? `/**\n * ${summary}\n *\n * ${detail}\n */` : `/** ${summary} */`;
}

export function instructionLessons(locale: UiLocale) {
  const { name, condition, run, runDetail, agentPurpose, taskPurpose, ...words } = instructionLessonsWords[locale];
  const source = instructionLessonsProgram
    .replace('/** @conditionDescription */', () => jsdoc(condition))
    .replace('/** @runDescription */', () => jsdoc(run, runDetail))
    .replace("'__AGENT_PURPOSE__'", () => JSON.stringify(agentPurpose))
    .replace("'__TASK_PURPOSE__'", () => JSON.stringify(taskPurpose));
  return { name, change: lastChange.text?.[locale] ?? null, files: [{ path: 'main.ts', source }, { path: 'words.ts', source: 'export const words = ' + JSON.stringify(words, null, 2) + ';\n' }] };
}
