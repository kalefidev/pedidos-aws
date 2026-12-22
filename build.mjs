import { readdirSync, rmSync } from 'node:fs'
import { build } from 'esbuild'

const handlers = readdirSync('src/handlers').filter((f) => f.endsWith('.ts'))

rmSync('dist', { recursive: true, force: true })
await build({
  // Uma pasta por Lambda: dist/criar-pedido/index.mjs
  entryPoints: handlers.map((f) => ({ in: `src/handlers/${f}`, out: `${f.slice(0, -3)}/index` })),
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Versão ESM das dependências: o esbuild consegue descartar o que não é usado.
  mainFields: ['module', 'main'],
  // Dependências CommonJS dentro de um pacote ESM ainda chamam `require`.
  banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
})
