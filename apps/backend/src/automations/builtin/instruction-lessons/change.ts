import type { UiLocale } from '@alpacawork/core/ui-language';

/**
 * What the last change to this program means for the person whose automation it is, in one line per display language.
 * The version list shows it beside the version an update saved. Write it anew with every change to the program, and set
 * `digest` to that of the new English files. `text` is null until the program first changes after it shipped.
 */
export const lastChange: { digest: string; text: Record<UiLocale, string> | null } = {
  digest: 'a0f57e5530a5a91801fde86237ee0b65ca3e4bc92fcd2c4b52fa076a06125d0c',
  text: null,
};
