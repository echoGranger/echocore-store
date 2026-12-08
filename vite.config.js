import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/** Names of supplier images mirrored by scripts/mirror-images.mjs (empty when it has not run). */
function mirroredImageNames() {
  try {
    const list = JSON.parse(readFileSync(new URL('./public/img/m/manifest.json', import.meta.url), 'utf8'))
    return Array.isArray(list) ? list.filter((name) => typeof name === 'string' && /^[a-z0-9_.-]+$/.test(name)) : []
  } catch {
    return []
  }
}

/**
 * First paint in the store's saved theme: index.html gets the theme snapshot
 * from scripts/snapshot-site-theme.mjs, stored as the visitor's theme cache
 * when they have none yet (the boot scripts below it read that cache).
 */
function siteThemeSeed() {
  let theme = null
  try {
    theme = JSON.parse(readFileSync(new URL('./.cache/site-theme.json', import.meta.url), 'utf8'))
  } catch {
    return { name: 'site-theme-seed' }
  }
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) return { name: 'site-theme-seed' }
  const json = JSON.stringify(theme).replace(/</g, '\\u003c')
  return {
    name: 'site-theme-seed',
    transformIndexHtml: {
      order: 'pre',
      async handler(html) {
        const seed = `<script>(function(){try{if(!localStorage.getItem('echocore-theme'))localStorage.setItem('echocore-theme',JSON.stringify(${json}))}catch(e){}})()</script>`
        // The saved theme's Google font starts downloading with the page (not after the app
        // boots), without blocking the first paint. Cairo / Readex are self-hosted already.
        let fontLinks = ''
        try {
          const { FONT_PRESETS } = await import('./src/lib/fontPresets.js')
          const preset = FONT_PRESETS.find((item) => item.stack === theme['font-sans'] && item.googleId)
          if (preset) {
            const family = preset.googleId.includes(':wght@')
              ? preset.googleId
              : `${preset.googleId}:wght@${(preset.weights || [400, 600, 800]).join(';')}`
            const href = `https://fonts.googleapis.com/css2?family=${family}&display=swap`
            fontLinks = `\n    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`
              + `\n    <link rel="stylesheet" href="${href}" media="print" onload="this.media='all'">`
          }
        } catch {
          // no font hint: the app still loads the font when it applies the theme
        }
        return html.replace(/<head>/i, `<head>\n    ${seed}${fontLinks}`)
      },
    },
  }
}

// https://vite.dev/config/
// Production: VITE_BASE_PATH=/ and VITE_SITE_DOMAIN=www.echocore412.com (GitHub Actions secrets)
export default defineConfig(({ command, mode }) => {
  const useProductionBase = command === 'build' || (command === 'serve' && mode === 'production');
  const productionBase = process.env.VITE_BASE_PATH
    || (process.env.VITE_SITE_DOMAIN ? '/' : '/');

  return {
    base: useProductionBase ? productionBase : '/',
    plugins: [react(), siteThemeSeed()],
    define: {
      'import.meta.env.VITE_IMAGE_MIRROR': JSON.stringify(mirroredImageNames().join(',')),
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.js', 'worker/**/*.test.js'],
      // CI has no .env — avoid crash when suites import modules that load supabase.js
      env: {
        VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321',
        VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY || 'test-anon-key',
      },
    },
    build: {
      sourcemap: false,
      target: 'es2020',
      cssMinify: false,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('react-router-dom') || id.includes('react-router')) {
                return 'vendor-router'
              }
              if (id.includes('react-dom') || id.includes('/react/')) {
                return 'vendor-react'
              }
              if (id.includes('@base-ui') || id.includes('@radix-ui')) {
                return 'vendor-ui'
              }
              if (id.includes('framer-motion')) {
                return 'vendor-motion'
              }
              if (id.includes('@supabase')) {
                return 'vendor-supabase'
              }
              if (id.includes('embla-carousel')) {
                return 'vendor-carousel'
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons'
              }
              if (id.includes('ogl') || id.includes('/Aurora')) {
                return 'vendor-effects'
              }
              // Keep invoice export libs out of the main vendor graph
              if (id.includes('jspdf') || id.includes('html-to-image') || id.includes('html2canvas')) {
                return 'vendor-invoice-export'
              }
            }
          },
        },
      },
    },
  }
})