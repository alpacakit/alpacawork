import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: true,
    target: 'node24',
    emptyOutDir: false,
    outDir: 'dist/platform',
    minify: false,
    rollupOptions: {
      input: 'src/platform/windows-service-entry.ts',
      output: { entryFileNames: 'windows-service-launcher.mjs', inlineDynamicImports: true },
    },
  },
});
