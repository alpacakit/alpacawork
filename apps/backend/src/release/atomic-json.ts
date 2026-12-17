/** Ordinary durable JSON replacement shared by release records; callers own exclusion. */
import { platform } from '@alpacawork/core';
export function atomicJson(path: string, value: unknown): void {
  platform.files.writePrivate(path, JSON.stringify(value));
}
