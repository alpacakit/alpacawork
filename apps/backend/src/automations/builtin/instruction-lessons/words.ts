const en = {
  name: 'Extract reusable rules from instructions',
  condition: 'Check whether an instruction is long enough to hold a rule.',
  run: 'Record rules in memory and propose a task once a rule reaches three counts.',
  longEnough: 'Long enough to hold a rule.',
  tooShort: 'The instruction is too short to hold a rule.',
  truncated: 'The instruction was truncated, so it was skipped.',
  prompt: 'Pick the rules in data.instruction that should hold for later work. '
    + 'Each entry in data.known has an index (0-based) and a rule; for each picked rule, return that index if it matches one in data.known, or null if it is new. '
    + 'Answer only. Do not edit files and do not create tasks.',
  none: 'No rule in this instruction.',
  counted: 'Counted {count} rule(s).',
  title: 'Propose project rules from repeated instructions',
  instruction: 'The rules in the reference data were given 3 times or more. Propose where each belongs.',
  asked: 'Asked in {taskId}.',
};

const ja: typeof en = {
  name: '指示から再利用可能なルールを抽出',
  condition: '指示がルールを含みうる長さか確認します。',
  run: '指示からルールを抽出して記録・カウントし、3 回に達したルールについて、提案タスクを作成します。',
  longEnough: 'ルールを含みうる長さがあります。',
  tooShort: '指示が短いためスキップしました。',
  truncated: '指示が途中で切れているためスキップしました。',
  prompt: 'data.instruction から、今後の作業でも守るべきルールを抽出してください。'
    + 'data.known の各要素には index（0始まり）と rule が入っています。抽出したルールごとに、同じルールが data.known にあればその index、新規であれば null を返してください。'
    + '回答のみを行い、ファイルの編集やタスクの作成はしないでください。',
  none: 'この指示にはルールが含まれていませんでした。',
  counted: 'ルールを {count} 件カウントしました。',
  title: '繰り返された指示からプロジェクトのルールを提案',
  instruction: '参照データのルールは 3 回以上指示されました。各ルールの配置先を提案してください。',
  asked: '{taskId} で提案を依頼しました。',
};

export const instructionLessonsWords = { en, ja };
