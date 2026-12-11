import { defineConfig } from 'vite';
import { nodeAppBuild } from '../../scripts/node-app-build.ts';

const config = nodeAppBuild(new URL('.', import.meta.url), { cli: 'src/cli-entry.ts' });
const output = config.build!.rollupOptions!.output;
if (output && !Array.isArray(output)) output.banner = '#!/usr/bin/env node';
export default defineConfig(config);
