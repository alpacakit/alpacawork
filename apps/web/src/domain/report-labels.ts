export const firstReportLine = (text: string) => {
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    const label = line.replace(/^[-*>#\s]+|\*\*|`/g, '').trim();
    if (label) return label;
  }
  return '';
};
