/** The longest start of `value` that fits in `bytes` UTF-8 bytes without splitting a character. */
export function wordsPrefix(value: string, bytes: number) {
  const encoded = Buffer.from(value);
  if (encoded.length <= bytes) return { text: value, truncated: false };
  let end = bytes;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end--;
  return { text: encoded.subarray(0, end).toString('utf8'), truncated: true };
}
