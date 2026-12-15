import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  publicDir: false,
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    ssr: true,
    target: 'node24',
    rolldownOptions: {
      input: mode === 'preload' ? ['electron/server-page.js', 'electron/onboarding.js'] : 'electron/main.js',
      // Sandboxed preloads require a single CommonJS file.
      output: mode === 'preload' ? { format: 'cjs', entryFileNames: '[name].cjs' } : { entryFileNames: '[name].js' },
    },
    emptyOutDir: mode !== 'preload',
  },
}));
