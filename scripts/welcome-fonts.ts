/**
 * Draws the welcome's title and line in the letters of the README's name (docs/images/wordmark.png): cuts out of
 * Noto Sans CJK only the characters those words use, in every language, and writes the font files and their @font-face
 * rules (apps/web/src/styles/fonts/). Run it after changing `welcome.title` or `welcome.lead` in any language;
 * apps/web/tests/welcome-fonts.test.ts fails until then.
 *
 *   node scripts/welcome-fonts.ts --pyftsubset <pyftsubset of fonttools[woff]> [--source <folder of NotoSansCJK-*.ttc>]
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { pyftsubset: { type: 'string', default: 'pyftsubset' },
  source: { type: 'string', default: '/usr/share/fonts/opentype/noto' } } });
const locales = new URL('../packages/i18n/src/locales/', import.meta.url).pathname;
const out = new URL('../apps/web/src/styles/fonts/', import.meta.url).pathname;

/* The files stay files (?no-inline): the page's Content-Security-Policy takes no font written into the stylesheet. */
/** The Han forms each language is drawn in, by the face's number in the .ttc; the weights are the README's name and its tagline's. */
const forms = [
  { name: 'jp', number: 0, speaks: (language: string) => !language.startsWith('zh') },
  { name: 'sc', number: 2, speaks: (language: string) => language.startsWith('zh') },
];
const words = [{ key: 'title', face: 'Black', weight: 900 }, { key: 'lead', face: 'Bold', weight: 700 }];

const rules = forms.flatMap(form => words.map(({ key, face, weight }) => {
  const text = readdirSync(locales).filter(form.speaks)
    .map(language => JSON.parse(readFileSync(join(locales, language, 'tree.json'), 'utf8')).welcome[key] as string).join('');
  // Sentences (components/ui/sentences.tsx) may hold two words together with a no-break space.
  const codes = [...new Set([...text, '\u00a0'].map(letter => letter.codePointAt(0)!))].sort((a, b) => a - b)
    .map(code => 'U+' + code.toString(16).toUpperCase().padStart(4, '0'));
  const file = `welcome-${form.name}-${weight}.woff2`;
  execFileSync(values.pyftsubset!, [join(values.source!, `NotoSansCJK-${face}.ttc`), `--font-number=${form.number}`,
    `--unicodes=${codes.join(',')}`, '--flavor=woff2', '--layout-features=kern', `--output-file=${join(out, file)}`]);
  return `@font-face {
  font-family: "Welcome ${form.name.toUpperCase()}";
  font-weight: ${weight};
  font-display: block;
  src: url("./${file}?no-inline") format("woff2");
  unicode-range: ${codes.join(', ')};
}
`;
}));
writeFileSync(join(out, 'welcome.css'),
  `/* Written by scripts/welcome-fonts.ts: Noto Sans CJK (SIL Open Font License 1.1), only the characters the welcome uses. */\n${rules.join('')}`);
