import { documentUrl } from "@alpacawork/contract";

/** Canonical automation documentation pages (currently authored in Japanese only). */
export const AUTOMATION_DOCS_ENTRY = "automation/README.md";
export const AUTOMATION_DOCS_TUTORIAL = "automation/tutorial.md";

/**
 * Returns the GitHub documentation URL for an automation guide page.
 * Automation docs currently live under docs/ja/automation/, so every UI locale links there until translations exist.
 */
export const automationDocUrl = (page: typeof AUTOMATION_DOCS_ENTRY | typeof AUTOMATION_DOCS_TUTORIAL) =>
  documentUrl("ja", page);

export const isJapaneseLocale = (language: string) => language.toLowerCase().startsWith("ja");
