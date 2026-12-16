// Production server for Railway: serves the built app from /dist and the
// /api/auth/* endpoints (on Vercel these run as serverless functions instead)
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleLogin, handleLogout, handleSession } from './api/_auth.js'

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const PORT = process.env.PORT || 3000

// The page may call only this site and the backend API (keep in step with vercel.json)
const BACKEND_ORIGIN = new URL(
  process.env.VITE_API_URL || 'https://hds-delivery-admin-backend-production.up.railway.app'
).origin

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${BACKEND_ORIGIN}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
}

const routes = {
  '/api/auth/login': handleLogin,
  '/api/auth/logout': handleLogout,
  '/api/auth/session': handleSession,
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

function serveFile(res, file) {
  const ext = path.extname(file)
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')
  res.setHeader(
    'Cache-Control',
    file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'
  )
  fs.createReadStream(file).pipe(res)
}

http
  .createServer((req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value)

    let url
    try {
      url = decodeURIComponent(req.url.split('?')[0])
    } catch {
      res.statusCode = 400
      return res.end('Bad request')
    }

    const handler = routes[url]
    if (handler) {
      return Promise.resolve()
        .then(() => handler(req, res))
        .catch((err) => {
          console.error('Auth handler error:', err.message)
          if (!res.headersSent) res.statusCode = 500
          res.end()
        })
    }

    if (url.startsWith('/api/')) {
      res.statusCode = 404
      return res.end('Not found')
    }

    // Static file if it exists, otherwise fall back to index.html (SPA routing)
    const file = path.join(DIST, path.normalize(url))
    if (file.startsWith(DIST + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return serveFile(res, file)
    }
    serveFile(res, path.join(DIST, 'index.html'))
  })
  .listen(PORT, () => console.log(`Admin frontend listening on port ${PORT}`))
