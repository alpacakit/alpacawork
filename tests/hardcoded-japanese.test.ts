/**
 * Text that reaches a person — on the screen, in the terminal or in a
 * notification — is written in English and translated through the catalogs
 * (packages/i18n/README.md). Japanese written straight into the code skips
 * the catalog: an English reader sees it untranslated, and `pnpm i18n:check`
 * cannot see it because it only looks at `t("…")` keys. This finds it.
 *
 * Looked at: every string, template, regular expression and JSX text in the
 * code the browser runs — `apps/web/src` and `packages/contract/src`, which
 * `apps/web` imports — and in the code that writes to the terminal and sends
 * notifications, `apps/backend/src` and `apps/cli/src`. Comments are not text
 * a person reads there and are not looked at. Tests are not looked at either:
 * they write Japanese on purpose, to check the `ja` catalog.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const project = resolve(import.meta.dirname, '..');
const SCANNED = ['apps/web/src', 'packages/contract/src', 'apps/backend/src', 'apps/cli/src'];

/** CJK punctuation and ideographic space, kana, kanji, full-width forms. */
const JAPANESE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;

/**
 * Japanese that stays as written. Each entry is one file and either the exact
 * literals allowed in it (without the line breaks and indent around JSX text) or the constants that hold its tables of
 * per-language words; anything else in that file is still found.
 */
const ALLOWED: { file: string; why: string; texts?: string[]; tables?: string[] }[] = [
  { file: 'packages/contract/src/task-tokens.ts', why: 'Task target punctuation and full-width IDs are shared input grammar.', texts: ['「', '」', '『', '』', '（', '）', '/[TtＴｔPpＰｐAＡ][0-9０-９]+/'] },
  {
    file: 'packages/contract/src/request-heading.ts',
    why: 'Request headings recognize section labels and list markers in the language of the saved input.',
    texts: ['目的', '頼みたいこと', '依頼', '概要', '背景', '目标', '目標', '请求', '請求', '委托', '委託', '摘要', '简介', '簡介', '任务', '任務',
      String.raw`/^(?:#{1,6}(?:\s+|$)|>\s*|[-*+](?:\s+|$)|[・•]\s*|\p{Nd}{1,3}[.．)）](?:\s+|$)|[①-⑳]\s*)+/u`, '/[。！？]|[.!?](?=\\s)/gu'],
  },
  { file: 'apps/web/src/features/coordinator/editor/wire.ts', why: 'Wire delimiters and full-width input recognition are protocol syntax; screen labels use i18n.', texts: ["（","＃","／","|[1-9]d*-[^s]+)(?=（|s|$)"] },
  { file: 'apps/web/src/features/coordinator/editor/LabelEditor.tsx', why: 'Full-width Task IDs and the full-width snippet mark are input grammar, not display copy.', texts: ["/[TtＴｔPpＰｐ][0-9０-９]+[\\s\\S]$/", '；'] },
  { file: 'packages/contract/src/report-diff.ts', why: 'commitTitle strips task IDs in half- or full-width brackets from commit subjects; the brackets are input syntax, not display copy.', texts: ['s*[(（]', '[)）]', '([(（])'] },
  { file: 'apps/backend/src/automations/builtin/instruction-lessons/words.ts', why: 'The words are chosen by the display language.', tables: ['ja', 'zhCN'] },
  { file: 'apps/backend/src/control/recommended-model-rows.ts', why: 'The rows are named in the display language.', tables: ['words'] },
  { file: 'apps/backend/src/receiver/history-turn-words.ts', why: 'Regular expressions that read replies written in Japanese.',
    texts: [String.raw`/^(?:[-*+・]\s*|\d+[.．)]\s*|[①-⑳]\s*)/u`, String.raw`/^(?:題|title)\s*[:：]\s*/iu`,
      String.raw`/^(?:題|タイトル|概要|結論|要約|説明|依頼|目的|title|summary|result|request|goal|objective)[:：]?$/iu`,
      String.raw`/(?<=[。！？])|(?<=[.!?])(?=\s)/u`,
      String.raw`/(?:点検しました|確認しました|確かめました|試験しました|検証しました|テストしました|触りました|読みました|見ました|試しました|撮り直しました|していません|消しました|置きました|読んだのは.*です)[。]?$|^(?:I |We )?(?:checked|verified|tested|reviewed)\b/iu`,
      String.raw`/[。.]$/u`, String.raw`/(?<=[。！？])\s+/gu`, String.raw`/[。！？]/u`] },
  { file: 'apps/web/src/components/ui/sentences.tsx', why: 'Splits words into sentences, Japanese ones too.',
    texts: [String.raw`/([^。！？.!?]+(?:[。！？.!?]+(?:<\/b>)?[)）」』”’"»]*|$))(\s*)/g`] },
  { file: 'apps/web/src/data/client.ts', why: 'Looks at how a translated phrase opens to space it.', texts: ['（'] },
  { file: 'apps/web/src/domain/history-rows.ts', why: 'Recognizes full-width Task IDs in saved words.',
    texts: ['/[[\\]<>*_`~|\\\\$&/]|www\\.|[TtＴｔPpＰｐ][0-9０-９]/'] },
  { file: 'apps/web/src/domain/questions.ts', why: 'Reads answers a person typed, with Japanese punctuation.',
    texts: [String.raw`/^\s*(?:T\d+(?:（[^\n]*?）)?\s+)?/`, String.raw`/^[。．.、,，!！?？)）]+/`, String.raw`/[。、，．]/`] },
  { file: 'apps/web/src/domain/report-labels.ts', why: 'Recognizes quoted words and labels in saved instructions.',
    texts: [String.raw`/^(?:[^\n「」:：（(]|[（(][^\n）)]*[）)]|「[^\n」]*」){1,200}[:：][ \t]*「/`,
      '/^[^\\n:：]{1,40}[:：][ \\t]*`?(?:\\/|~\\/|https?:\\/\\/)[^\\n]*(?:\\n|$)/', '「', '」', String.raw`/^[。.]\s*\S/`] },
  { file: 'packages/contract/src/checklists.ts', why: 'Japanese input accepted as a name of a check method.',
    texts: ['別のAI', '別の AI', '作業したAI', '作業した AI', '試験'] },
  { file: 'packages/contract/src/snippets.ts', why: 'A Japanese keyboard types the snippet mark and braces full width.',
    texts: ['；', String.raw`/(?:\{\{|｛｛)[^{}｛｝\r\n]{1,40}(?:\}\}|｝｝)/gu`] },
  { file: 'packages/contract/src/task-schema.ts', why: 'Reads answers a person typed, with Japanese punctuation.',
    texts: [String.raw`/^\s*(?:T\d+(?:（[^\n]*?）)?\s+)?/`, String.raw`/[。．.、,，!！?？)）]+$/`, String.raw`/[。．.、,，!！?？)）]+$/`,
      String.raw`/[。、，．]/`] },
];

type Hit = { line: number; text: string; declared: string | undefined };

/** Every literal in the source whose text contains Japanese. */
export function japaneseLiterals(source: string, fileName = 'source.tsx'): Hit[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const hits: Hit[] = [];
  // `declared`: the outermost variable the literal is written in.
  const visit = (node: ts.Node, outer?: string): void => {
    const declared = outer ?? (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? node.name.text : undefined);
    // `.text` rather than `getText()`: the scanner counts U+3000 as trivia, so a
    // JSX text that is only an ideographic space has an empty `getText()`.
    const text =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateLiteralToken(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)
        ? node.text
        : undefined;
    if (text !== undefined && JAPANESE.test(text)) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      // Only the layout whitespace around JSX text is dropped; `trim()` would
      // also drop U+3000, which is itself what is being looked for.
      hits.push({ line: line + 1, text: text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''), declared });
    }
    ts.forEachChild(node, child => visit(child, declared));
  };
  visit(file);
  return hits;
}

test('no Japanese is written straight into the code whose text reaches a person', () => {
  const tracked = execSync(`git ls-files ${SCANNED.join(' ')}`, { cwd: project, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((f) => /\.tsx?$/.test(f) && existsSync(join(project, f)));
  for (const folder of SCANNED) assert.ok(tracked.some((f) => f.startsWith(folder + '/')), `expected ${folder} to be scanned`);
  const offenders: string[] = [];
  for (const file of tracked) {
    const entry = ALLOWED.find((a) => a.file === file), allowed = new Set(entry?.texts);
    for (const hit of japaneseLiterals(readFileSync(join(project, file), 'utf8'), file)) {
      if (!allowed.has(hit.text) && !entry?.tables?.includes(hit.declared ?? '')) {
        offenders.push(`${file}:${hit.line}: ${JSON.stringify(hit.text)}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Write text for people in English and translate it through the catalogs (packages/i18n/README.md):\n${offenders.join('\n')}`,
  );
});

test('the allow list names only literals that are still there', () => {
  const stale: string[] = [];
  for (const { file, texts = [], tables = [] } of ALLOWED) {
    const hits = japaneseLiterals(readFileSync(join(project, file), 'utf8'), file);
    const found = new Set(hits.map((h) => h.text));
    for (const text of texts) if (!found.has(text)) stale.push(`${file}: ${JSON.stringify(text)}`);
    for (const table of tables) if (!hits.some((h) => h.declared === table)) stale.push(`${file}: the ${table} table`);
  }
  assert.deepEqual(stale, [], `remove these from ALLOWED:\n${stale.join('\n')}`);
});
