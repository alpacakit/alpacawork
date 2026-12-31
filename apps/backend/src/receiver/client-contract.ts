import type { MiddlewareHandler } from 'hono';
import { fileURLToPath } from 'node:url';
import { packageVersionForEntry } from '@alpacawork/core';
import { clientContractRefusal, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { TIME_ZONE_HEADER } from '@alpacawork/contract/zoned-time';
import { agentTimeZone } from './person-state.js';
import { cliRepairCommand } from '../installation/skills-update-command.js';

/** Refuse before admission, caller import or any command/file handler can read or save data. */
export function clientContract(root: string): MiddlewareHandler {
  const version = packageVersionForEntry(fileURLToPath(import.meta.url));
  return async (c, next) => {
    if (c.req.header('x-alpacawork-client') === 'cli') {
      const refusal = clientContractRefusal(c.req.header(CONTRACT_HEADER) ?? null, version, () => cliRepairCommand(version));
      if (refusal) throw refusal;
      // The CLI prints an answer's times in this zone (apps/cli/src/transport.ts printable).
      c.header(TIME_ZONE_HEADER, agentTimeZone(root));
    }
    await next();
  };
}
