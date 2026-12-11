/** Ordinary durable JSON replacement shared by release records; callers own exclusion. */
import { closeSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { platform } from '@alpacawork/core';
import { openMaintenanceStage } from '@alpacawork/db';
export function atomicJson(path: string, value: unknown): void {
  const temporary = path + '.tmp', fd = openMaintenanceStage(temporary);
  try { writeFileSync(fd, JSON.stringify(value)); platform.files.syncFile(fd); } finally { closeSync(fd); }
  platform.files.replace(temporary, path); platform.files.syncDirectory(dirname(path));
}
