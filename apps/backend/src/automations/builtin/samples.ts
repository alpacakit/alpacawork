import type { UiLocale } from '@alpacawork/core/ui-language';

/**
 * The automations offered ready-made and turned off: each one makes a task that asks an AI to do the upkeep, and the
 * task comes back for review. The programs are the smallest ones that work.
 */
export type SampleWords = { name: string; condition: string; runDetail: string; title: string; instruction: string; summary: string };

const jsdoc = (summary: string, detail: string) => `/**\n * ${summary}\n *\n * ${detail}\n */`;

function sample(words: Record<'en' | 'ja', SampleWords>, on: string, data: string) {
  // The other languages read the English words until the direction of these samples is settled.
  return (locale: UiLocale) => {
    const { name, condition, runDetail, title, instruction, summary } = words[locale === 'ja' ? 'ja' : 'en'];
    return { name, files: [{ path: 'main.ts', source: `import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: ${on},
  limits: { perDay: 3, tasksPerRun: 1 },
} satisfies Config;

${jsdoc(condition, runDetail)}
export const run: RunHandler<typeof config> = async (event, aw) => {
  const { taskId } = await aw.tasks.createAndRequest({
    title: ${JSON.stringify(title)},
    instruction: ${JSON.stringify(instruction)},
    data: ${data},
    awaitReview: true,
  });
  return { summary: ${JSON.stringify(summary)} + ' ' + taskId };
};
` }] };
  };
}

const weekly = `{ event: 'schedule', where: { cron: '0 9 * * 1' } }`;

export const sendBackCheck = sample({
  en: { name: 'Register a check from each send-back', condition: 'When you send a result back.',
    runDetail: 'Asks an AI to register a check that would stop the same failure next time.',
    title: 'Register a check from a send-back',
    instruction: 'The attached data is a result the user sent back. Write one check that would have caught the failure and register it with alpacawork checklist set. If an existing check already covers it, change nothing and say so.',
    summary: 'Asked for a check in' },
  ja: { name: '直しになった理由からチェックを登録', condition: '結果を直しに出したとき',
    runDetail: '同じ失敗を次に止めるチェックを、AI が登録します。',
    title: '直しになった理由からチェックを登録する',
    instruction: '添付の参考データは、利用者が直しに出した結果です。その失敗を次に止めるチェックを1つ書き、alpacawork checklist set で登録してください。今あるチェックで足りるなら、何も変えずにそう報告してください。',
    summary: 'チェックの登録を頼みました：' },
}, `{ event: 'task.message', where: { by: 'human', type: 'send_back' } }`, `{ task: event.task.id, sentBack: event.description }`);

export const weeklySnippet = sample({
  en: { name: 'Register the instructions you often send as snippets', condition: 'Every Monday at 9:00.',
    runDetail: 'An AI reads what you sent and registers the sentences you repeat as snippets.',
    title: 'Register often sent instructions as snippets',
    instruction: 'Read the instructions the user sent in the past week. Register the sentences they repeat as snippets with alpacawork snippet set, skipping ones already registered.',
    summary: 'Asked for snippets in' },
  ja: { name: 'よく送る指示をスニペットに登録', condition: '毎週月曜 9:00',
    runDetail: '送った指示を AI が読み、繰り返し使っている文をスニペットに登録します。',
    title: 'よく送る指示をスニペットに登録する',
    instruction: 'この1週間に利用者が送った指示を読み、繰り返し使っている文を alpacawork snippet set でスニペットに登録してください。登録済みの文は足さないでください。',
    summary: 'スニペットの登録を頼みました：' },
}, weekly, `{ since: event.scheduledAt }`);

export const weeklySkill = sample({
  en: { name: 'Turn procedures that worked into skills', condition: 'Every Monday at 9:00.',
    runDetail: 'An AI reads the finished tasks and writes or updates a skill for a repeated procedure.',
    title: 'Turn a procedure that worked into a skill',
    instruction: 'Read the tasks finished in the past week. When the same procedure was repeated, write it as a skill, or update the skill that covers it, and report what changed.',
    summary: 'Asked for a skill in' },
  ja: { name: 'うまくいった手順をスキルにまとめる', condition: '毎週月曜 9:00',
    runDetail: '終わったタスクを AI が読み、繰り返している手順をスキルとして作るか直します。',
    title: 'うまくいった手順をスキルにまとめる',
    instruction: 'この1週間に終わったタスクを読み、同じ手順を繰り返していたら、その手順をスキルとして作るか、今あるスキルを直して、何を変えたか報告してください。',
    summary: 'スキルの作成を頼みました：' },
}, weekly, `{ since: event.scheduledAt }`);
