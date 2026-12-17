import type { UiLocale } from '@alpacawork/core/ui-language';

type InstructionLessonsWords = {
  name: string;
  condition: string;
  run: string;
  runDetail: string;
  agentPurpose: string;
  taskPurpose: string;
  longEnough: string;
  tooShort: string;
  truncated: string;
  prompt: string;
  none: string;
  countedOne: string;
  counted: string;
  title: string;
  instruction: string;
  asked: string;
};

const en: InstructionLessonsWords = {
  name: 'Propose rules from repeated instructions',
  condition: 'Runs on instructions of 30 characters or more (skips truncated text).',
  run: 'Extracts reusable rules from instructions and counts how often they appear.',
  runDetail: 'At 3 occurrences, creates a proposal task for your review (does not edit policies or checklists automatically).',
  agentPurpose: 'Extracts rules from instructions',
  taskPurpose: 'Task that drafts the rule proposal',
  longEnough: 'Instruction is at least 30 characters and not truncated',
  tooShort: 'Instruction is under 30 characters',
  truncated: 'Instruction text was truncated',
  prompt: 'Extract only reusable rules or preferences from data.instruction that should also apply to future tasks (skip one-off instructions for this task only). '
    + 'Write each rule as one concise sentence. '
    + 'Each item in data.known has a 0-based index and a rule: return that index in known if it matches an existing rule in substance, or null if it is new. '
    + 'Answer only; do not edit files or create tasks.',
  none: 'No reusable rules found in this instruction.',
  countedOne: 'Counted 1 rule occurrence.',
  counted: 'Counted {count} rule occurrences.',
  title: 'Propose project rules from repeated instructions',
  instruction: 'The rules in the attached reference data have been given 3 or more times. '
    + 'Check them against the existing project policy and checklists, and for any rule not already covered, propose where to add it (such as the project policy or a checklist) along with suggested wording. '
    + 'Propose only; do not edit policies or checklists without approval.',
  asked: 'Created proposal task {taskId}.',
};

const ja: InstructionLessonsWords = {
  name: '繰り返される指示からルールを提案',
  condition: '30 文字以上の指示を対象にします（途中で省略された本文は除外）。',
  run: '今後の作業でも守るべきルールを指示から抽出し、出現回数を記録します。',
  runDetail: '同じルールが 3 回に達すると、プロジェクト方針やチェックリストへの追加を提案するタスクを作成します（自動で書き換えません）。',
  agentPurpose: '指示からルールを抜き出す',
  taskPurpose: 'ルールの提案をまとめるタスク',
  longEnough: '30 文字以上で本文が省略されていません',
  tooShort: '指示が 30 文字未満でした',
  truncated: '指示の本文が途中で省略されていました',
  prompt: 'data.instruction から、今後の別のタスクでも繰り返し守るべきルールや方針だけを抽出してください（このタスク限りの作業指示は除きます）。'
    + '各ルールは簡潔な 1 文にまとめてください。'
    + 'data.known の各要素には index（0 始まり）と rule があります。抽出したルールと同じ趣旨のものが data.known にあればその index を、新しいルールなら null を known に返してください。'
    + '回答のみを行い、ファイルの編集やタスクの作成はしないでください。',
  none: '再利用可能なルールは見つかりませんでした。',
  countedOne: '1 件のルールの出現回数を記録しました。',
  counted: '{count} 件のルールの出現回数を記録しました。',
  title: '繰り返された指示からプロジェクトのルールを提案',
  instruction: '添付の参考データにあるルールは 3 回以上繰り返し指示されました。'
    + '既存のプロジェクト方針やチェックリストと照らし合わせ、まだ記載がないルールについて、登録先（プロジェクト方針・チェックリストなど）と記載案を提案してください。'
    + '提案のみを行い、承認なしに方針やチェックリストを書き換えないでください。',
  asked: '提案タスク {taskId} を作成しました。',
};

const zhCN: InstructionLessonsWords = {
  name: '从重复指示中提议规则',
  condition: '仅处理不少于 30 个字符的指示（跳过被截断的正文）。',
  run: '从指示中提取可复用的规则并记录出现次数。',
  runDetail: '同一规则达到 3 次时，创建提议任务供你审核（不会自动修改项目准则或检查清单）。',
  agentPurpose: 'Extracts rules from instructions',
  taskPurpose: 'Task that drafts the rule proposal',
  longEnough: '指示不少于 30 个字符且正文未被截断',
  tooShort: '指示少于 30 个字符',
  truncated: '指示正文已被截断',
  prompt: '请仅从 data.instruction 中提取在今后其他任务中也应遵守的可复用规则或偏好（忽略仅针对当前任务的一次性指示）。'
    + '每条规则请写成一句简明的话。'
    + 'data.known 的每项包含从 0 开始的 index 和 rule：若提取的规则与已有规则实质相同，请在 known 中返回对应的 index；若为新规则，则返回 null。'
    + '仅返回回答，不要编辑文件，也不要创建任务。',
  none: '此指示中未发现可复用的规则。',
  countedOne: '已记录 1 条规则的出现次数。',
  counted: '已记录 {count} 条规则的出现次数。',
  title: '根据重复指示提议项目规则',
  instruction: '所附参考数据中的规则已被重复指示 3 次及以上。'
    + '请对照现有的项目准则和检查清单，对尚未收录的规则，提议合适的归属位置（如项目准则或检查清单）及建议措辞。'
    + '仅提出建议，未经批准请勿修改准则或检查清单。',
  asked: '已创建提议任务 {taskId}。',
};

const es: InstructionLessonsWords = {
  name: 'Proponer reglas de instrucciones repetidas',
  condition: 'Evalúa instrucciones de 30 caracteres o más (omite las recortadas).',
  run: 'Extrae reglas reutilizables y cuenta cuántas veces aparecen.',
  runDetail: 'Cuando una regla llega a 3 apariciones, crea una tarea de propuesta para tu revisión (no edita políticas ni listas automáticamente).',
  agentPurpose: 'Extracts rules from instructions',
  taskPurpose: 'Task that drafts the rule proposal',
  longEnough: 'La instrucción tiene al menos 30 caracteres y no está recortada',
  tooShort: 'La instrucción tiene menos de 30 caracteres',
  truncated: 'El texto de la instrucción se recortó',
  prompt: 'Extrae de data.instruction solo las reglas o preferencias reutilizables que también deban aplicarse en tareas futuras (omite las indicaciones puntuales de esta tarea). '
    + 'Escribe cada regla en una frase concisa. '
    + 'Cada elemento de data.known tiene un index (empezando en 0) y una rule: devuelve ese index en known si coincide en esencia con una regla existente, o null si es nueva. '
    + 'Responde únicamente con el resultado; no edites archivos ni crees tareas.',
  none: 'No se encontraron reglas reutilizables en esta instrucción.',
  countedOne: 'Se registró la aparición de 1 regla.',
  counted: 'Se registró la aparición de {count} reglas.',
  title: 'Proponer reglas del proyecto a partir de instrucciones repetidas',
  instruction: 'Las reglas en los datos de referencia adjuntos se han indicado 3 o más veces. '
    + 'Compáralas con la política del proyecto y la lista de comprobaciones existentes y, para las que aún no figuren, propón dónde añadirlas (como la política del proyecto o la lista de comprobaciones) junto con una redacción sugerida. '
    + 'Limítate a proponer; no modifiques la política ni la lista de comprobaciones sin aprobación.',
  asked: 'Se creó la tarea de propuesta {taskId}.',
};

const ptBR: InstructionLessonsWords = {
  name: 'Propor regras de instruções repetidas',
  condition: 'Avalia instruções com 30 caracteres ou mais (ignora textos truncados).',
  run: 'Extrai regras reutilizáveis e conta quantas vezes aparecem.',
  runDetail: 'Quando uma regra atinge 3 ocorrências, cria uma tarefa de proposta para sua revisão (não altera políticas nem listas automaticamente).',
  agentPurpose: 'Extracts rules from instructions',
  taskPurpose: 'Task that drafts the rule proposal',
  longEnough: 'A instrução tem pelo menos 30 caracteres e não está truncada',
  tooShort: 'A instrução tem menos de 30 caracteres',
  truncated: 'O texto da instrução foi truncado',
  prompt: 'Extraia de data.instruction apenas regras ou preferências reutilizáveis que também devam valer para tarefas futuras (ignore orientações pontuais desta tarefa). '
    + 'Escreva cada regra em uma frase concisa. '
    + 'Cada item de data.known tem um index (começando em 0) e uma rule: retorne esse index em known se corresponder na essência a uma regra existente, ou null se for nova. '
    + 'Apenas responda; não edite arquivos nem crie tarefas.',
  none: 'Nenhuma regra reutilizável foi encontrada nesta instrução.',
  countedOne: 'Registrada a ocorrência de 1 regra.',
  counted: 'Registradas as ocorrências de {count} regras.',
  title: 'Propor regras do projeto a partir de instruções repetidas',
  instruction: 'As regras nos dados de referência anexados foram indicadas 3 ou mais vezes. '
    + 'Compare-as com a política do projeto e a lista de verificações existentes e, para as que ainda não estiverem registradas, proponha onde adicioná-las (como a política do projeto ou a lista de verificações) junto com uma sugestão de redação. '
    + 'Apenas proponha; não altere políticas nem listas de verificações sem aprovação.',
  asked: 'Tarefa de proposta {taskId} criada.',
};

export const instructionLessonsWords: Record<UiLocale, InstructionLessonsWords> = {
  en,
  ja,
  'zh-CN': zhCN,
  es,
  'pt-BR': ptBR,
};
