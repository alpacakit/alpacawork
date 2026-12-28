import type { UiLocale } from '@alpacawork/core/ui-language';

/**
 * The automations offered ready-made and turned off: each one makes tasks that ask an AI to do the upkeep, and those
 * come back for review. The programs are the smallest ones that work.
 */
export type SampleWords = { name: string; about: string; aboutDetail: string; title: string; instruction: string; summary: string };
/** `idle`: the summary of a week that left nothing to ask about. */
type WeeklyWords = SampleWords & { idle: string };

const jsdoc = (summary: string, detail: string) => `/**\n * ${summary}\n *\n * ${detail}\n */`;

function sample<Words extends SampleWords>(words: Record<UiLocale, Words>, on: string, tasksPerRun: number, body: (words: Words) => string) {
  return (locale: UiLocale) => {
    const { name, about, aboutDetail } = words[locale];
    return { name, change: null, files: [{ path: 'main.ts', source: `import type { Config, RunHandler } from 'alpacawork';

export const config = {
  on: ${on},
  limits: { perDay: 3, tasksPerRun: ${tasksPerRun} },
} satisfies Config;

${jsdoc(about, aboutDetail)}
export const run: RunHandler<typeof config> = async (event, aw) => {
${body(words[locale])}
};
` }] };
  };
}

/** One task about the result that was sent back, in that result's project. */
const aboutSendBack = ({ title, instruction, summary }: SampleWords) => `  const { taskId } = await aw.tasks.createAndRequest({
    title: ${JSON.stringify(title)},
    instruction: ${JSON.stringify(instruction)},
    data: { task: event.task.id, sentBack: event.description },
    awaitReview: true,
  });
  return { summary: ${JSON.stringify(summary)} + ' ' + taskId };`;

const weeklyProjects = 5;
/**
 * One task in each project the past week's work was in: a project's AI reads only its own project's records. Tasks an
 * automation made do not count, so these do not keep a project going by themselves.
 */
const perProject = ({ title, instruction, summary, idle }: WeeklyWords) => `  const since = new Date(Date.parse(event.scheduledAt) - 7 * 24 * 60 * 60 * 1000).toISOString();
  const projects = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await aw.tasks.list({ since, limit: 100, cursor });
    for (const task of page.tasks) if (!task.origin) projects.add(task.projectId);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && projects.size < ${weeklyProjects});

  const taskIds: string[] = [];
  for (const projectId of [...projects].slice(0, ${weeklyProjects})) {
    const { taskId } = await aw.tasks.createAndRequest({
      projectId,
      title: ${JSON.stringify(title)},
      instruction: ${JSON.stringify(instruction)},
      data: { since },
      awaitReview: true,
    });
    taskIds.push(taskId);
  }
  return { summary: taskIds.length ? ${JSON.stringify(summary)} + ' ' + taskIds.join(', ') : ${JSON.stringify(idle)} };`;

const weekly = `{ event: 'schedule', where: { cron: '0 9 * * 1' } }`;

export const sendBackCheck = sample({
  en: { name: 'Register checks', about: 'Reads a result you sent back and registers a check that catches that failure.',
    aboutDetail: 'An AI writes the check and registers it, then reports in a task that comes back for your review. When an existing check already covers the failure, it changes nothing.',
    title: 'Register a check from a send-back',
    instruction: 'The attached data is a result the user sent back. Write one check that would have caught the failure and register it with alpacawork checklist set. If an existing check already covers it, change nothing and say so.',
    summary: 'Asked for a check in' },
  ja: { name: 'チェックの登録', about: '直しに出した結果を AI が読み、同じ失敗を次に止めるチェックを登録します。',
    aboutDetail: '登録した物は、確認待ちのタスクで報告します。今あるチェックで足りるときは、何も変えません。',
    title: '直しになった理由からチェックを登録する',
    instruction: '添付の参考データは、利用者が直しに出した結果です。その失敗を次に止めるチェックを1つ書き、alpacawork checklist set で登録してください。今あるチェックで足りるなら、何も変えずにそう報告してください。',
    summary: 'チェックの登録を頼みました：' },
  'zh-CN': { name: '登记检查', about: 'AI 读取你退回的结果，登记一项检查，下次拦住同样的失误。',
    aboutDetail: '登记后会在等待你确认的任务中报告。现有检查已经覆盖时，不做任何改动。',
    title: '根据退回原因登记检查',
    instruction: '附带的参考数据是用户退回的结果。请写一项能在下次拦住该失误的检查，并用 alpacawork checklist set 登记。如果现有检查已经覆盖，就不要做任何改动，并如实报告。',
    summary: '已请求登记检查：' },
  es: { name: 'Registrar comprobaciones', about: 'Registra una comprobación que evita repetir el fallo del resultado devuelto.',
    aboutDetail: 'La IA escribe la comprobación, la registra e informa en una tarea que vuelve para tu revisión. Si una comprobación existente ya cubre el fallo, no cambia nada.',
    title: 'Registrar una comprobación a partir de una devolución',
    instruction: 'Los datos adjuntos son un resultado que el usuario devolvió. Escribe una comprobación que habría detectado el fallo y regístrala con alpacawork checklist set. Si una comprobación existente ya lo cubre, no cambies nada y dilo.',
    summary: 'Comprobación pedida en' },
  'pt-BR': { name: 'Registrar verificações', about: 'Registra uma verificação que evita repetir a falha do resultado devolvido.',
    aboutDetail: 'A IA escreve a verificação, registra-a e informa em uma tarefa que volta para sua revisão. Se uma verificação existente já cobre a falha, não muda nada.',
    title: 'Registrar uma verificação a partir de uma devolução',
    instruction: 'Os dados anexados são um resultado que o usuário devolveu. Escreva uma verificação que teria pegado a falha e registre-a com alpacawork checklist set. Se uma verificação existente já cobre o caso, não mude nada e diga isso.',
    summary: 'Verificação pedida em' },
}, `{ event: 'report', where: { action: 'sent_back' } }`, 1, aboutSendBack);

export const weeklySnippet = sample({
  en: { name: 'Register snippets', about: 'Registers the sentences you repeat in your instructions as snippets.',
    aboutDetail: "An AI reads the past week's instructions in each project with new tasks (up to 5), then reports what it registered in a task that comes back for your review. It skips sentences already registered.",
    title: 'Register often sent instructions as snippets',
    instruction: 'Read the instructions the user sent in this project in the past week. Register the sentences they repeat as snippets with alpacawork snippet set, skipping ones already registered.',
    summary: 'Asked for snippets in', idle: 'No project had new tasks in the past week, so nothing was asked.' },
  ja: { name: 'スニペットの登録', about: 'この1週間に送った指示を AI が読み、繰り返し使っている文をスニペットに登録します。',
    aboutDetail: 'タスクができたプロジェクトごとに（5件まで）行い、登録した物を確認待ちのタスクで報告します。登録済みの文は足しません。',
    title: 'よく送る指示をスニペットに登録する',
    instruction: 'この1週間にこのプロジェクトで利用者が送った指示を読み、繰り返し使っている文を alpacawork snippet set でスニペットに登録してください。登録済みの文は足さないでください。',
    summary: 'スニペットの登録を頼みました：', idle: 'この1週間にタスクができたプロジェクトが無いため、何も頼んでいません。' },
  'zh-CN': { name: '登记快捷短语', about: 'AI 读取你过去一周发送的指示，把反复使用的句子登记为快捷短语。',
    aboutDetail: '在有新任务的每个项目中（最多 5 个）进行，登记后会在等待你确认的任务中报告。已登记的句子不会重复添加。',
    title: '把常发的指示登记为快捷短语',
    instruction: '请读取用户过去一周在本项目中发送的指示，用 alpacawork snippet set 把反复使用的句子登记为快捷短语。已登记的句子不要重复添加。',
    summary: '已请求登记快捷短语：', idle: '过去一周没有项目新增任务，因此没有发出请求。' },
  es: { name: 'Guardar fragmentos', about: 'Guarda como fragmentos las frases que repites en tus instrucciones.',
    aboutDetail: 'La IA lee las instrucciones de la última semana en cada proyecto con tareas nuevas (hasta 5) e informa de lo guardado en una tarea que vuelve para tu revisión. Omite las frases ya guardadas.',
    title: 'Guardar como fragmentos las instrucciones frecuentes',
    instruction: 'Lee las instrucciones que el usuario envió en este proyecto la semana pasada. Registra como fragmentos las frases que repite con alpacawork snippet set, sin repetir las ya registradas.',
    summary: 'Fragmentos pedidos en', idle: 'Ningún proyecto tuvo tareas nuevas la semana pasada, así que no se pidió nada.' },
  'pt-BR': { name: 'Salvar trechos', about: 'Salva como trechos as frases que você repete nas suas instruções.',
    aboutDetail: 'A IA lê as instruções da última semana em cada projeto com tarefas novas (até 5) e informa o que salvou em uma tarefa que volta para sua revisão. Ignora as frases já salvas.',
    title: 'Salvar como trechos as instruções frequentes',
    instruction: 'Leia as instruções que o usuário enviou neste projeto na última semana. Registre como trechos as frases repetidas com alpacawork snippet set, sem repetir as já registradas.',
    summary: 'Trechos pedidos em', idle: 'Nenhum projeto teve tarefas novas na última semana, então nada foi pedido.' },
}, weekly, weeklyProjects, perProject);

export const weeklySkill = sample({
  en: { name: 'Create skills', about: 'Turns the procedures you repeat into skills, or updates the skills you have.',
    aboutDetail: 'An AI reads the tasks finished in the past week in each project with new tasks (up to 5), then reports what it changed in a task that comes back for your review.',
    title: 'Turn a procedure that worked into a skill',
    instruction: 'Read the tasks of this project finished in the past week. When the same procedure was repeated, write it as a skill, or update the skill that covers it, and report what changed.',
    summary: 'Asked for a skill in', idle: 'No project had new tasks in the past week, so nothing was asked.' },
  ja: { name: 'スキルの作成', about: 'この1週間に終わったタスクを AI が読み、繰り返している手順をスキルとして作るか直します。',
    aboutDetail: 'タスクができたプロジェクトごとに（5件まで）行い、何を変えたかを確認待ちのタスクで報告します。',
    title: 'うまくいった手順をスキルにまとめる',
    instruction: 'この1週間にこのプロジェクトで終わったタスクを読み、同じ手順を繰り返していたら、その手順をスキルとして作るか、今あるスキルを直して、何を変えたか報告してください。',
    summary: 'スキルの作成を頼みました：', idle: 'この1週間にタスクができたプロジェクトが無いため、何も頼んでいません。' },
  'zh-CN': { name: '创建技能', about: 'AI 读取过去一周完成的任务，为反复执行的步骤创建技能或修改现有技能。',
    aboutDetail: '在有新任务的每个项目中（最多 5 个）进行，改动会在等待你确认的任务中报告。',
    title: '把行之有效的步骤整理成技能',
    instruction: '请读取本项目过去一周完成的任务。如果同样的步骤反复出现，请把它写成技能，或修改已有的相关技能，并报告改了什么。',
    summary: '已请求创建技能：', idle: '过去一周没有项目新增任务，因此没有发出请求。' },
  es: { name: 'Crear skills', about: 'Convierte en skills los procedimientos repetidos o actualiza las que ya tienes.',
    aboutDetail: 'La IA lee las tareas terminadas la última semana en cada proyecto con tareas nuevas (hasta 5) e informa de los cambios en una tarea que vuelve para tu revisión.',
    title: 'Convertir en skill un procedimiento que funcionó',
    instruction: 'Lee las tareas de este proyecto terminadas la semana pasada. Si se repitió el mismo procedimiento, escríbelo como skill o actualiza la que ya lo cubre, e informa de lo que cambiaste.',
    summary: 'Skill pedida en', idle: 'Ningún proyecto tuvo tareas nuevas la semana pasada, así que no se pidió nada.' },
  'pt-BR': { name: 'Criar skills', about: 'Transforma em skills os procedimentos repetidos ou atualiza as que você já tem.',
    aboutDetail: 'A IA lê as tarefas concluídas na última semana em cada projeto com tarefas novas (até 5) e informa o que mudou em uma tarefa que volta para sua revisão.',
    title: 'Transformar em skill um procedimento que deu certo',
    instruction: 'Leia as tarefas deste projeto concluídas na última semana. Se o mesmo procedimento se repetiu, escreva-o como skill ou atualize a que já o cobre, e informe o que mudou.',
    summary: 'Skill pedida em', idle: 'Nenhum projeto teve tarefas novas na última semana, então nada foi pedido.' },
}, weekly, weeklyProjects, perProject);
