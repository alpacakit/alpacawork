const en = {
  name: 'Find reusable guidance in instructions',
  trigger: 'Check whether an instruction is long enough to hold a rule.',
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
  name: '指示から使い回せる決まりを拾う',
  trigger: '指示が決まりを含みうる長さかどうかを確かめます。',
  run: '指示から決まりを拾って記憶に数え、3回になった決まりの提案タスクを作ります。',
  longEnough: '決まりを含みうる長さがあります。',
  tooShort: '指示が短いため、見送ります。',
  truncated: '指示が途中で切れているため、見送ります。',
  prompt: 'data.instruction から、今後の作業でも守るべき決まりを拾ってください。'
    + 'data.known の各要素には index（0始まり）と rule が入っています。拾った決まりごとに、同じ決まりが data.known にあればその index、新しければ null を返してください。'
    + '答えるだけにしてください。ファイルの編集やタスクの作成はしないでください。',
  none: 'この指示には決まりがありませんでした。',
  counted: '決まりを {count} 件数えました。',
  title: '繰り返された指示からプロジェクトの決まりを提案する',
  instruction: '参照データの決まりは3回以上指示されました。それぞれの決まりをどこに置くべきか提案してください。',
  asked: '{taskId} で提案を依頼しました。',
};

export const instructionLessonsWords = { en, ja };
