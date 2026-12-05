/**
 * A docs page for a screen language: docs/<page> in English, the default, and docs/<language>/<page> for every other
 * language the screen ships.
 */
export function documentUrl(language: string, page: string): string {
  return `https://github.com/alpacakit/alpacawork/blob/main/docs/${language === 'en' ? '' : `${language}/`}${page}`;
}
