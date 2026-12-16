import axios from 'axios'

// Determine backend URL based on environment
const BACKEND_URL = import.meta.env.VITE_API_URL ||
  (typeof window !== 'undefined' && window.location.hostname === 'localhost'
    ? 'http://localhost:3001'
    : 'https://hds-delivery-admin-backend-production.up.railway.app')

// Session token for the backend API. Held in memory only (never localStorage),
// set after login or session check, cleared on logout.
let authToken = null
let onUnauthorized = null

export function setAuthToken(token) {
  authToken = token || null
}

// Called when the backend rejects the token (expired or revoked session)
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler
}

// Create axios instance with backend URL (include /api in baseURL)
const api = axios.create({
  baseURL: `${BACKEND_URL}/api`,
  headers: {
    'Content-Type': 'application/json',
  },
})

api.interceptors.request.use((config) => {
  if (authToken) config.headers.Authorization = `Bearer ${authToken}`
  return config
})

api.interceptors.response.use(
  response => response,
  error => {
    if (error.response?.status === 401 && onUnauthorized) onUnauthorized()
    if (import.meta.env.DEV) {
      console.error('API Error:', error.config?.url, error.response?.status, error.message)
    }
    return Promise.reject(error)
  }
)

export default api
