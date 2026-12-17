/**
 * An AI reply read as JSON, taking off the surrounding whitespace and the one code fence that models put around the
 * whole reply. Nothing is searched for inside other words: a reply that is not JSON on its own stays unreadable.
 */
export function parseAnswerJson(text: string): unknown {
  return JSON.parse(withoutAnswerFence(text));
}

function withoutAnswerFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return fenced ? fenced[1]! : trimmed;
}
