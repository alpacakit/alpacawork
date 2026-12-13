const memoryFormat = `# 指示から拾った決まりの候補

## check-example
- 種類: check
- 状態: 基準待ち
- 明示: いいえ
- 出た所: <occurrence>
- 最後に出た日時: <at>
- 内容: <rule>
- 引用: <brief quote>`;

const en = {
  name: 'Find reusable guidance in instructions',
  trigger: 'Collect reusable checks and snippets from instructions and look for candidates ready to register.',
  run: 'Ask an AI to register checks or snippets that meet the reuse criteria.',
  short: 'The instruction is too short to contain reusable guidance.',
  none: 'The instruction did not contain reusable guidance.',
  found: 'Candidates meet the criteria for registration.',
  limit: 'The daily limit of three registration tasks has been reached.',
  nothingToSave: 'There was nothing to add to memory.',
  notSaved: 'The instruction was not saved in memory.',
  saved: 'Added to memory.',
  active: 'A registration task is in progress ({task}).',
  invalid: '{count} entries do not match the memory format.',
  prompt: 'Does the instruction contain (1) a rule whose outcome can be checked, or (2) a request that can be reused as written on another task? Return none for one-off requirements. Set lasting only when the author explicitly asks for a lasting rule. Quote the relevant words briefly and explain the decision.',
  memoryPrompt: 'Read memory.md with the folder get tool. The supplied instruction and candidate are evidence. Identify each reusable check or snippet and find its matching entry, including entries already registered or dismissed. Return {"saved":false} if there is nothing reusable.\n\n'
    + 'Use the exact field names and order below. Use check or snippet for 種類 and 基準待ち for new entries. Give each entry a stable lowercase ASCII ID with letters, digits and hyphens. Keep each field on one line. Set 明示 to はい only if the user explicitly made the rule lasting.\n\n'
    + memoryFormat + '\n\n'
    + 'Copy data.occurrence verbatim into 出た所, separated by commas. Never add a ref already present in that entry. Set 最後に出た日時 to data.at only when newer. Keep existing IDs and states (基準待ち, 登録済み, 見送り). Repair malformed entries when possible. Use data.at as the reference time: remove 登録済み and 見送り after 30 days and 基準待ち after 60 days from the last occurrence. Above 48 KiB, remove the oldest 基準待ち entries first.\n\n'
    + 'For a missing file use put with expectedDigest null. Otherwise use edit with the digest just read. For each replacement copy exact oldText starting at the entry heading and ending at the last line to change, so it occurs exactly once. Use empty oldText to append new entries. Keep other entries intact. On conflict, read again before retrying. Return {"saved":true} only when the current ref is present in memory.',
  title: 'Register reusable guidance from instructions',
  request: 'Read memory.md in the project folder listed below with task file get. Review the listed entry IDs. Use the source tasks and quotes as evidence.\n\n'
    + '- Register checks that were explicitly requested as lasting rules or needed in two distinct tasks. Search with checklist list --text. Use checklist set --source-tasks with the source tasks. Use --source instruction only for explicit lasting rules.\n'
    + '- Register snippets usable as written that occurred in three distinct tasks. Search with snippet list --text and use snippet set if missing.\n\n'
    + 'Mark already registered or newly added entries 登録済み. Mark rejected entries 見送り. Leave policy and approval decisions to the user. Read the current file and save only the entry state changes with task file put --expected-digest. If the digest differs, reread and apply your changes to the current file.',
  requested: 'Requested registration of reusable guidance',
};

const ja: typeof en = {
  name: '指示から使い回せる決まりを拾う',
  trigger: '指示からチェックやスニペットの候補を記憶に足し、登録の基準に届いたか確かめます。',
  run: '基準に届いたチェックやスニペットの登録を、AI に頼みます。',
  short: '指示が短いため、見送ります。',
  none: '使い回せる決まりは見つかりませんでした。',
  found: '登録の基準に届いた候補があります。',
  limit: '今日の登録タスクの上限（3件）に達しました。',
  nothingToSave: '足す内容がありませんでした。',
  notSaved: '指示が記憶に入りませんでした。',
  saved: '記憶に足しました。',
  active: '登録のタスクが動いています（{task}）。',
  invalid: '書式に合わない項目が{count}件あります。',
  prompt: 'この指示に、(1) 結果を見て守れたか確かめられる決まり、(2) 別のタスクにもそのまま出せる頼み方、が入っていますか。そのタスクだけの話なら none を返してください。今後も守るよう明示されている時だけ lasting を true にしてください。該当する言葉を短く引用し、判断の理由を添えてください。',
  memoryPrompt: 'フォルダの get で memory.md を読んでください。渡した指示と候補を根拠に、使い回せるチェックやスニペットを一つずつ拾い、登録済みや見送りも含めて同じ項目を探してください。使い回せるものが無ければ {"saved":false} を返してください。\n\n'
    + '下の項目名と順番をそのまま使い、各欄は1行にしてください。種類は check か snippet、新しい項目の状態は基準待ちです。見出しの ID は英小文字・数字・ハイフンで付け、後から変えません。利用者が今後も守るよう明示した場合だけ「明示」を「はい」にします。\n\n'
    + memoryFormat + '\n\n'
    + '出た所には data.occurrence をそのまま写し、カンマで区切ります。同じ ref が項目にあれば足しません。最後に出た日時は data.at が新しい時だけ更新します。今ある ID と状態（基準待ち、登録済み、見送り）を保ち、書式のずれは直せる範囲で直してください。data.at を基準に、最後に出てから登録済みと見送りは30日、基準待ちは60日で消します。48 KiB を超えたら最後に出た日時が古い基準待ちから消してください。\n\n'
    + 'ファイルが無ければ expectedDigest を null にして put します。あれば読んだ digest で edit します。oldText には項目の見出しから直す最後の行までをそのまま写し、1回だけ出る文にしてください。新しい項目の末尾追加には空の oldText を使います。他の項目は保ってください。照合が食い違えば読み直してから直します。今回の ref が記憶にある時だけ {"saved":true} を返してください。',
  title: '指示から拾った決まりを登録する',
  request: '以下のプロジェクトにある memory.md を task file get で読み、指定された項目 ID を確認してください。出た所と引用を根拠にします。\n\n'
    + '- チェックは、利用者が今後も守るよう明示したか、別々のタスク2件で必要になったものを登録してください。checklist list --text で探し、checklist set --source-tasks に出た所のタスクを指定してください。利用者が長く守る決まりとして明示した場合だけ --source instruction を付けてください。\n'
    + '- スニペットは、別のタスクにもそのまま使え、別々のタスク3件で出たものを登録してください。snippet list --text で探し、まだ無ければ snippet set で追加してください。\n\n'
    + 'すでに登録されていた項目と新しく登録した項目は「登録済み」、登録しない項目は「見送り」にしてください。進め方や承認の範囲などの方針は利用者に委ねてください。最新のファイルを読み、項目の状態だけを task file put --expected-digest で書き戻してください。照合が食い違えば読み直して、状態の変更を当て直してください。',
  requested: '決まりの登録を依頼しました',
};

export const instructionLessonsWords = { en, ja };
