import type { UiLocale } from '@alpacawork/core/ui-language';
import { PROJECT_META } from './project.js';

/**
 * A docs page for a screen language: docs/<page> in English, the default, and docs/<language>/<page> for every other
 * language the screen ships.
 */
export function documentUrl(language: string, page: string): string {
  return `${PROJECT_META.repository.url}/blob/main/docs/${language === 'en' ? '' : `${language}/`}${page}`;
}

/** The heading of docs/<language>/manage.md, as GitHub links to it. */
const UNINSTALL_HEADINGS: Record<UiLocale, string> = { en: 'uninstall', ja: 'アンインストールする', es: 'desinstalar', 'pt-BR': 'desinstalar', 'zh-CN': '卸载' };
export const uninstallGuideUrl = (language: UiLocale): string =>
  documentUrl(language, `manage.md#${encodeURIComponent(UNINSTALL_HEADINGS[language])}`);
