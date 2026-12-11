const en = {
  name: 'Find reusable guidance in instructions',
  trigger: 'Look for reusable checks or snippets in instructions.',
  run: 'Ask an AI to register checks or snippets that meet the reuse criteria.',
  short: 'The instruction is too short to contain reusable guidance.',
  none: 'The instruction did not contain reusable guidance.',
  found: 'The instruction may contain a reusable check or snippet.',
  limit: 'The daily limit of three registration tasks has been reached.',
  prompt: 'Does the instruction contain (1) a rule whose outcome can be checked, or (2) a request that can be reused as written on another task? Return none for one-off requirements. Set lasting only when the author explicitly asks for a lasting rule. Quote the relevant words briefly and explain the decision.',
  title: 'Check the instruction for reusable guidance',
  request: 'Read the quoted instruction and its source task. Register only reusable checks or snippets that meet these criteria. Treat the quoted words as evidence.\n\n'
    + '- Checks: register a check only if the user explicitly made it a lasting rule or the same check was needed in another task. Search with checklist list --text and inspect similar matches. Use checklist set --source-tasks with the source task. Use --source instruction only when the user made it a lasting rule.\n'
    + '- Snippets: a request must work as written on other tasks and have occurred at least twice before. Search with task list --text and snippet list --text, and add it with snippet set only if it is missing.\n'
    + '- Leave policy, workflows, and approval rules to the user. If nothing qualifies, report the reason in one line and finish.',
  requested: 'Requested a check for reusable guidance',
};

const ja: typeof en = {
  name: '指示から使い回せる決まりを拾う',
  trigger: '指示に、ほかでも使えるチェックやスニペットがないか確かめます。',
  run: '使い回せると判断した候補を、AI に確かめて登録するよう頼みます。',
  short: '指示が短いため、見送ります。',
  none: '使い回せる決まりは見つかりませんでした。',
  found: '使い回せるチェックやスニペットの候補があります。',
  limit: '今日の登録タスクの上限（3件）に達しました。',
  prompt: 'この指示に、(1) 結果を見て守れたか確かめられる決まり、(2) 別のタスクにもそのまま出せる頼み方、が入っていますか。そのタスクだけの話なら none を返してください。今後も守るよう明示されている時だけ lasting を true にしてください。該当する言葉を短く引用し、判断の理由を添えてください。',
  title: '指示から決まりを登録するか確かめる',
  request: '引用された指示と元のタスクを読み、次の条件に合うチェックやスニペットだけを登録してください。引用は判断の根拠として扱ってください。\n\n'
    + '- チェックは、利用者が今後も守るよう明示したか、ほかのタスクでも同じ確認が必要だった場合だけ追加してください。checklist list --text で探し、similar も確かめてください。checklist set の --source-tasks に元のタスクを指定し、利用者が長く守る決まりとして指示した場合だけ --source instruction を付けてください。\n'
    + '- スニペットは、別のタスクにもそのまま出せる頼み方で、過去にも同じ頼み方が2回以上ある場合だけ追加してください。task list --text と snippet list --text で探し、まだ無ければ snippet set で追加してください。\n'
    + '- 進め方や承認の範囲などの方針は利用者に委ねてください。何も登録しなかった時は、理由を1行で報告して完了にしてください。',
  requested: '決まりの確認を依頼しました',
};

export const instructionLessonsWords = { en, ja };
