import { defineConfig } from 'vite';

export default defineConfig({
  // The service runs a copy of this file outside any release, where no package can be resolved.
  ssr: { noExternal: true },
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
