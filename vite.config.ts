import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

/**
 * Ships kuromoji's Japanese dictionary (used to romanize kanji) at /kuromoji-dict/, straight from
 * node_modules so the 17 MB of data never lands in git. Served as plain bytes: kuromoji gunzips the
 * .dat.gz files itself, so they must not get a Content-Encoding header.
 */
function kuromojiDict(): Plugin {
  const dir = join(dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')), 'dict')
  const files = readdirSync(dir).filter((f) => f.endsWith('.dat.gz'))
  return {
    name: 'kuromoji-dict',
    configureServer(server) {
      server.middlewares.use('/kuromoji-dict', (req, res, next) => {
        const name = (req.url ?? '').replace(/^\//, '').split('?')[0]
        if (!files.includes(name)) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.end(readFileSync(join(dir, name)))
      })
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: `kuromoji-dict/${f}`, source: readFileSync(join(dir, f)) })
    },
  }
}

// Spotify only accepts loopback IP redirect URIs (not "localhost"), so pin the dev host.
export default defineConfig({
  plugins: [react(), tailwindcss(), kuromojiDict()],
  // kuromoji's loader needs path.join in the browser (see src/shims/path.ts).
  resolve: { alias: { path: fileURLToPath(new URL('./src/shims/path.ts', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 5173, strictPort: true },
})
