import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true, external: ['electron'] },
  build: {
    ssr: true,
    target: 'node24',
    rolldownOptions: {
      input: { main: 'electron/main.js', connection: 'electron/connection.js' },
      output: { entryFileNames: '[name].js' },
    },
  },
});
