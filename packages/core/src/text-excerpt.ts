/** Map a UTF-16 offset in folded text to the start of its code point in the original. */
export function originalTextIndex(value: string, index: number, fold: (text: string) => string): number {
  let low = 0, high = value.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fold(value.slice(0, middle + 1)).length > index) high = middle;
    else low = middle + 1;
  }
  return low > 0 && /[\uDC00-\uDFFF]/u.test(value[low] ?? '') ? low - 1 : low;
}

/** Show up to 80 code points, with up to 30 before the match and ellipses for omitted text. */
export function textExcerpt(value: string, index = 0): string {
  // Inspect only the excerpt's neighborhood, even when the matched document is 1 MiB.
  const before = [...value.slice(Math.max(0, index - 60), index)].slice(-30).join('');
  const start = index - before.length;
  const excerpt = [...value.slice(start, start + 160)].slice(0, 80).join('');
  return `${start ? '…' : ''}${excerpt.replace(/\s+/gu, ' ')}${start + excerpt.length < value.length ? '…' : ''}`;
}
