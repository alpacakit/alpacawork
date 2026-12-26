import { defineConfig } from 'vite';

const preloads = new Set(['server-page', 'onboarding', 'find-bar-page']);

export default defineConfig(({ mode }) => {
  const preload = preloads.has(mode);
  return {
    publicDir: false,
    ssr: { noExternal: true, external: ['electron', 'electron-updater'] },
    build: {
      ssr: true,
      target: 'node24',
      rolldownOptions: {
        input: preload ? `electron/${mode}.js` : 'electron/main.js',
        // Each sandboxed preload must be a standalone CommonJS file.
        output: preload
          ? { format: 'cjs', entryFileNames: '[name].cjs', codeSplitting: false }
          : { entryFileNames: '[name].js' },
      },
      emptyOutDir: !preload,
    },
  };
});
