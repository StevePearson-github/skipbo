import { resolve } from 'path'
import { defineConfig } from 'vite'

// Standalone multiplayer server, bundled into one file with no runtime dependencies.
export default defineConfig({
  build: {
    ssr: resolve(__dirname, 'src/server/cli.ts'),
    outDir: resolve(__dirname, 'out/server'),
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: { output: { entryFileNames: 'index.js', format: 'cjs' } },
  },
  ssr: { noExternal: true, target: 'node' },
})
