/// <reference types="vite/client" />
// The browser entry reads the catalogs through Vite. Node reads ./server.ts.
import i18next, { type BackendModule, type ResourceLanguage } from "i18next";
import { initReactI18next } from "react-i18next";
import { defaultUiLocale, isUiLocale, matchUiLocale, uiLocales, type UiLocale } from "@alpacawork/core/ui-language";

// Keep the fallback locale (en) in the initial bundle; load every other locale on demand.
const enCatalogs = import.meta.glob<ResourceLanguage[string]>(
  ["./locales/en/*.json", "!**/server.json", "!**/setup.json"],
  { eager: true, import: "default" },
);
const lazyCatalogs = import.meta.glob<ResourceLanguage[string]>(
  ["./locales/*/*.json", "!./locales/en/*.json", "!**/server.json", "!**/setup.json"],
  { import: "default" },
);

const enResources: ResourceLanguage = {};
for (const [path, catalog] of Object.entries(enCatalogs)) {
  const file = path.split("/").pop();
  if (file) enResources[file.slice(0, -".json".length)] = catalog;
}
const webNamespaces = Object.keys(enResources);

const localeLoaders: Partial<Record<UiLocale, Record<string, () => Promise<ResourceLanguage[string]>>>> = {};
for (const [path, load] of Object.entries(lazyCatalogs)) {
  const [, , locale, file] = path.split("/");
  if (isUiLocale(locale) && file) (localeLoaders[locale] ??= {})[file.slice(0, -".json".length)] = load;
}

const catalogBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, namespace, callback) {
    const load = isUiLocale(language) ? localeLoaders[language]?.[namespace] : undefined;
    if (!load) {
      callback(null, {});
      return;
    }
    load().then(
      (catalog) => callback(null, catalog),
      // Mark failures retryable so a later switch can retry after transient fetch errors.
      (error) => callback(error instanceof Error ? error : new Error(String(error)), true),
    );
  },
};

export async function activateLocale(locale: UiLocale): Promise<void> {
  await i18next.changeLanguage(locale);
}

/** Activate the browser's loading hint before the first render. The server owns the saved choice. */
export async function startI18n(): Promise<UiLocale> {
  const tags = navigator.languages?.length ? navigator.languages : [navigator.language];
  const locale = matchUiLocale(tags) ?? defaultUiLocale;
  // For the fallback locale (en), all bundled namespaces are ready so init settles synchronously;
  // other locales load their single chunk before the first render.
  await i18next.use(catalogBackend).use(initReactI18next).init({
    lng: locale,
    supportedLngs: [...uiLocales],
    fallbackLng: defaultUiLocale,
    load: "currentOnly",
    ns: webNamespaces,
    defaultNS: "translation",
    partialBundledLanguages: true,
    maxRetries: 0,
    maxParallelReads: Math.max(10, webNamespaces.length),
    returnEmptyString: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    resources: { [defaultUiLocale]: { ...enResources } },
  });
  return locale;
}

export { i18next as i18n };
