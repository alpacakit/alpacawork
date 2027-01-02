import { writeFileSync } from 'node:fs';

/** The file a turn's reply goes to: a finished turn's always, a failed one's as far as it came, when it said anything. */
export function saveReply(file: string | null, reply: string, failed: boolean): void {
  if (file && (reply || !failed)) writeFileSync(file, reply);
}
