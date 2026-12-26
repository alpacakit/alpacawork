import type { UiLocale } from '@alpacawork/core/ui-language';

/**
 * What the last change to this program means for the person whose automation it is, in one line per display language.
 * The version list shows it beside the version an update saved. Write it anew with every change to the program, and set
 * `digests` to those of the new files. `text` is null until the program first changes after it shipped.
 */
export const lastChange: { digests: Record<UiLocale, string>; text: Record<UiLocale, string> | null } = {
  digests: {
    en: 'a0f57e5530a5a91801fde86237ee0b65ca3e4bc92fcd2c4b52fa076a06125d0c',
    ja: '6bded920338d7e72a558e9d4ab1da3bb528af25244a21115c205560f56989a69',
    es: 'c4c67d05e9938f6a644e971f3c7ed89665f7d0cf283c92a7351c6612ff7360ca',
    'pt-BR': '8ce1a1e0ff701bd04f4ec3e63e69ad574bfd0356f7b3f59b25dfa259d60792b2',
    'zh-CN': 'e3858833edce16d6822821d68836dcc153642f508283ceb1fcb6e6ae4d45dc64',
  },
  text: null,
};
