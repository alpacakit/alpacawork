import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAiInstructions } from '../apps/backend/test-dist/automations/ai-instructions.js';

/** What the calls in `body` tell AI, as `text` or `[purpose] text`. */
function told(top: string, body: string, { params = 'event, ctx', files = {} as Record<string, string> } = {}) {
  const main = `${top}\nexport const config = {};\n/** Runs. */\nexport async function run(${params}) {\n${body}\n}\n`;
  return readAiInstructions([{ path: 'main.ts', source: main }, ...Object.entries(files).map(([path, source]) => ({ path, source }))])
    .map(({ purpose, text }) => purpose === null ? text : `[${purpose}] ${text}`);
}
const ask = (instruction: string, rest = '') => `await ctx.agent.run({ ai: 'judge', instruction: ${instruction}${rest} });\n`;
const code = (...parts: string[]) => parts.join('\n\n');

test('words the code settles are read as words, wherever they are written', () => {
  const files = {
    'words.ts': "export const sorting = (note: string) => `Sort ${note}`;\nexport const closing = { prompt: `Close` };\nexport { inner as renamed } from './inner.ts';\n",
    'inner.ts': "export const inner = 'Inner words';\n",
  };
  assert.deepEqual(told("import { closing, renamed, sorting } from './words.ts';\nimport * as words from './words.ts';",
    ask('closing.prompt') + ask('sorting(event.note)') + ask('renamed') + ask('`Then ${words.closing.prompt}`'), { files }),
  ['Close', 'Sort ${note}', 'Inner words', 'Then Close']);

  // What a call hands over is part of the words, also for a function that works something out first.
  assert.deepEqual(told("const say = (lang: string) => `Answer in ${lang}.`;\nfunction list(rows) { const head = 'Rows'; const all = rows.map(row => row.id); return `${head}: ${all}`; }",
    ask("say('Japanese')") + ask('list(event.rows)')), ['Answer in Japanese.', 'Rows: ${all}']);
  assert.deepEqual(told("const LINES = ['First', 'Second'];\nconst MOST = 3;", ask("LINES.join('\\n')") + ask('`Up to ${MOST} of ${event.n + 1}` + "."')),
    ['First\nSecond', 'Up to 3 of ${event.n + 1}.']);
  // The last value written for a field is the one a call gets.
  assert.deepEqual(told("const more = { text: 'New' };\nconst WORDS = { text: 'Old', ...more };\nconst base = { ai: 'judge', instruction: 'Old' };",
    `${ask('WORDS.text')}await ctx.agent.run({ ...base, instruction: 'Own' });\n${ask("'Kept'", ', ...(event.data ? { data: event.data } : {})')}`),
  ['New', 'Own', 'Kept']);
});

test('words the run settles are shown as code, with the code that holds them', () => {
  assert.deepEqual(told('', `let text = 'Review.';\nif (event.merge) text += ' Then merge.';\n${ask('text')}`),
    [code('text', "let text = 'Review.';", "text += ' Then merge.';")]);
  assert.deepEqual(told("const WORDS = { a: 'Alpha', b: 'Beta' };\nconst TONE = 'Be strict';", ask('WORDS[event.kind]') + ask("`Go. ${event.strict ? TONE : 'Be kind'}`")),
    [code('WORDS[event.kind]', "const WORDS = { a: 'Alpha', b: 'Beta' };"), `Go. \${event.strict ? TONE : 'Be kind'}\n\n${code("const TONE = 'Be strict';")}`]);
  assert.deepEqual(told("const LINES = ['First'];\nLINES.push('Second');\nfunction pick(kind) { if (kind) return 'Yes'; return 'No'; }", ask("LINES.join(' ')") + ask('pick(event.kind)')),
    [code("LINES.join(' ')", "const LINES = ['First'];", "LINES.push('Second');"),
      code('pick(event.kind)', "function pick(kind) { if (kind) return 'Yes'; return 'No'; }")]);
  assert.deepEqual(told("const KINDS = [{ words: 'One' }];", `for (const kind of KINDS) ${ask('kind.words')}await Promise.all(KINDS.map(async each => { ${ask('each.words')} }));`),
    [code('kind.words', 'kind of KINDS', "const KINDS = [{ words: 'One' }];"), code('each.words', 'each of KINDS', "const KINDS = [{ words: 'One' }];")]);
  // An input that can replace the words is shown whole, and what a run waits for is data.
  assert.deepEqual(told('', `const memo = await ctx.tasks.get({ taskId: 'Told elsewhere' });\n${ask("'Own'", ', ...event.input')}${ask('`Use ${memo.title}`')}`),
    [code("{ ai: 'judge', instruction: 'Own', ...event.input }"), 'Use ${memo.title}']);
  // Words written in a circle end.
  assert.equal(told('const a = `${b}x`;\nconst b = `${a}y`;\nconst again = n => `${again(n - 1)}r`;', ask('a') + ask('again(3)')).length, 2);
});

test('a call to AI is found whatever holds the context, and one that cannot be traced is still listed', () => {
  assert.deepEqual(told("async function helper(context, kind, { tone = 'calm' } = {}) {\n  return context.agent.run({ purpose: kind, instruction: `Do ${kind}, ${tone}` });\n}",
    "await helper(ctx, 'sorting');\nawait helper(ctx, 'closing', { tone: 'short' });"), ['[sorting] Do sorting, calm', '[closing] Do closing, short']);
  assert.deepEqual(told('', "const { agent } = ctx;\nconst { run: start } = ctx.agent;\nconst input = { prompt: 'Three' };\nawait agent.run({ instruction: 'One' });\nawait start({ instruction: 'Two' });\nawait ctx.coordinator.run(input);"),
    ['One', 'Two', 'Three']);
  assert.deepEqual(told('', "await agent.run({ instruction: 'One' });\nawait work.createAndRequest({ instruction: 'Two' });", { params: 'event, { agent, tasks: work }' }), ['One', 'Two']);
  assert.deepEqual(told("const handlers = { a: context => context.agent.run({ instruction: 'Handled' }) };", 'await handlers[event.kind](ctx);'), ['Handled']);
  // Data handed to a call is not told to AI as its instruction.
  assert.deepEqual(told('', ask("'Read the data'", ', data: { instruction: event.text }')), ['Read the data']);
  assert.deepEqual(told('', "return { summary: 'ok' };"), []);
});
