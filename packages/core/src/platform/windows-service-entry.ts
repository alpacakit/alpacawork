import { launchScheduledService } from './windows-service-launcher.js';

const path = process.argv[2];
if (!path) throw new Error('A scheduled service definition is required');
process.exitCode = await launchScheduledService(path);
