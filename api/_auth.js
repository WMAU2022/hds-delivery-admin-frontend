// Shared auth helpers for the /api/auth/* serverless functions.
// Files starting with "_" are not deployed as their own endpoints on Vercel.
import crypto from 'node:crypto'

export const COOKIE_NAME = 'hds_admin_session'
const SESSION_HOURS = 12

// AUTH_SECRET signs session tokens. The backend verifies the same tokens, so it
// must be set to the same value on both services.
const MIN_SECRET_LENGTH = 32

function config() {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, AUTH_SECRET } = process.env
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD || !AUTH_SECRET) return null
  if (AUTH_SECRET.length < MIN_SECRET_LENGTH) {
    console.error(`AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters: login disabled`)
    return null
  }
  return { username: ADMIN_USERNAME, password: ADMIN_PASSWORD, secret: AUTH_SECRET }
}

// Failed-login limit per client IP: after MAX_FAILURES within WINDOW_MS the IP
// is locked out until the window ends. In-memory, so it applies per server
// instance (one instance on Railway; per warm function on Vercel).
const MAX_FAILURES = 5
const WINDOW_MS = 15 * 60 * 1000
const failures = new Map() // ip -> { count, resetAt }

// Client IP as set by the hosting proxy (Railway / Vercel). The left-most
// X-Forwarded-For entries can be forged by the client, so use X-Real-IP or the
// right-most entry, which the proxy appends.
function clientIp(req) {
  const realIp = req.headers['x-real-ip']
  if (realIp) return String(realIp).trim()
  const forwarded = req.headers['x-forwarded-for']
  if (forwarded) return String(forwarded).split(',').pop().trim()
  return req.socket?.remoteAddress || 'unknown'
}

function lockedOutFor(ip) {
  const entry = failures.get(ip)
  if (!entry) return 0
  if (entry.resetAt <= Date.now()) {
    failures.delete(ip)
    return 0
  }
  return entry.count >= MAX_FAILURES ? entry.resetAt - Date.now() : 0
}

function recordFailure(ip) {
  const now = Date.now()
  const entry = failures.get(ip)
  if (!entry || entry.resetAt <= now) failures.set(ip, { count: 1, resetAt: now + WINDOW_MS })
  else entry.count += 1
  if (failures.size > 10000) {
    for (const [key, value] of failures) if (value.resetAt <= now) failures.delete(key)
  }
}

// Constant-time string comparison (hashing first makes lengths equal)
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

function sign(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url')
}

function createToken(username, secret) {
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: Date.now() + SESSION_HOURS * 3600 * 1000 })
  ).toString('base64url')
  return `${payload}.${sign(payload, secret)}`
}

function verifyToken(token, secret) {
  if (!token || !token.includes('.')) return null
  const [payload, signature] = token.split('.')
  if (!safeEqual(signature, sign(payload, secret))) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString())
    return data.exp > Date.now() ? data : null
  } catch {
    return null
  }
}

function readCookie(req, name) {
  const cookies = req.headers.cookie || ''
  const match = cookies.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null
}

function sessionCookie(value, maxAgeSeconds) {
  const secure = process.env.VERCEL || process.env.RAILWAY_ENVIRONMENT ? '; Secure' : ''
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`
}

async function readJsonBody(req) {
  if (req.body !== undefined) {
    return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}
  }
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 10 * 1024) throw new Error('Request body too large')
  }
  return raw ? JSON.parse(raw) : {}
}

function send(res, status, data) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

export async function handleLogin(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' })

  const cfg = config()
  if (!cfg) return send(res, 500, { error: 'Login is not configured on the server' })

  const ip = clientIp(req)
  const lockedMs = lockedOutFor(ip)
  if (lockedMs > 0) {
    res.setHeader('Retry-After', String(Math.ceil(lockedMs / 1000)))
    return send(res, 429, { error: 'Too many failed attempts. Try again in 15 minutes.' })
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch {
    return send(res, 400, { error: 'Invalid request body' })
  }

  const userOk = safeEqual(body.username || '', cfg.username)
  const passOk = safeEqual(body.password || '', cfg.password)
  if (!userOk || !passOk) {
    recordFailure(ip)
    console.warn(`Failed admin login from ${ip}`)
    // Small delay to slow down password guessing
    await new Promise((r) => setTimeout(r, 800))
    return send(res, 401, { error: 'Invalid username or password' })
  }

  failures.delete(ip)
  console.log(`Admin login: ${cfg.username} from ${ip}`)
  const token = createToken(cfg.username, cfg.secret)
  res.setHeader('Set-Cookie', sessionCookie(token, SESSION_HOURS * 3600))
  // The token is also returned so the page can send it to the backend API as
  // a bearer token. The page keeps it in memory only (never in storage).
  return send(res, 200, { authenticated: true, username: cfg.username, token })
}

export function handleLogout(req, res) {
  res.setHeader('Set-Cookie', sessionCookie('', 0))
  return send(res, 200, { authenticated: false })
}

export function handleSession(req, res) {
  const cfg = config()
  const token = readCookie(req, COOKIE_NAME)
  const session = cfg && verifyToken(token, cfg.secret)
  // Same-origin only: the cookie is SameSite=Strict and this response carries
  // no CORS headers, so other sites cannot read the token.
  return session
    ? send(res, 200, { authenticated: true, username: session.u, token })
    : send(res, 401, { authenticated: false })
}
