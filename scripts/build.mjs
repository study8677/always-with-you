import { build } from 'esbuild'
import { cpSync, mkdirSync } from 'node:fs'

mkdirSync('dist', { recursive: true })
await Promise.all([
  build({
    entryPoints: ['src/main.ts', 'src/preload.ts'],
    outdir: 'dist',
    platform: 'node',
    target: 'node22',
    bundle: true,
    external: ['electron'],
  }),
  build({
    entryPoints: ['src/renderer/app.tsx'],
    outdir: 'dist',
    platform: 'browser',
    external: ['*.png'],
    target: 'chrome135',
    bundle: true,
    jsx: 'automatic',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
])
cpSync('src/renderer/index.html', 'dist/index.html')
cpSync('assets', 'dist/assets', { recursive: true })
