/**
 * api.js — QueueFlow API service layer
 *
 * Token strategy:
 *   • Access token  — short-lived (15 min), stored in Redux memory only (never localStorage)
 *   • Refresh token — long-lived (7 days), stored in httpOnly cookie (JS cannot read it)
 *
 * On every fetch that returns 401, fetchAPI automatically calls /auth/refresh to get a
 * fresh access token (cookie is sent automatically by the browser), updates the Redux store,
 * and retries the original request once.
 */

let store;
export const injectStore = (_store) => {
  store = _store;
};

const url = import.meta.env.VITE_API_URL;
const BASE_URL = url[url.length - 1] === '/' ? url.slice(0, -1) + '/api' : url + '/api';

// ─── Public auth endpoints ────────────────────────────────────────────────────

export const loginAPI = async (email, password) => {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',          // ← receive the httpOnly refresh cookie
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Login failed');
  return data;
};

export const registerAPI = async (name, email, password, role) => {
  const res = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password, role })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Registration failed');
  return data;
};

/**
 * Silently exchange the httpOnly refresh cookie for a fresh access token.
 * Called by App.jsx on boot and by fetchAPI on every 401 response.
 * Returns { token, user } or throws on failure.
 */
export const refreshTokenAPI = async () => {
  const res = await fetch(`${BASE_URL}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',          // ← send the httpOnly cookie
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Session expired');
  return data.data; // { token, user }
};

/** Clear the httpOnly refresh cookie server-side */
export const logoutAPI = async () => {
  await fetch(`${BASE_URL}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });
};

let refreshPromise = null;

/**
 * Thread-safe single-flight token refresh.
 * If multiple requests receive a 401 at the same time, only ONE call to
 * /auth/refresh is made; all other waiting callers reuse the same promise.
 */
const requestFreshToken = async () => {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const fresh = await refreshTokenAPI();
        if (store) {
          store.dispatch({ type: 'auth/setTokenAndUser', payload: fresh });
        }
        return fresh;
      } catch (err) {
        if (store) {
          store.dispatch({ type: 'auth/logout' });
        }
        throw err;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
};

export const fetchUserAPI = async () => {
  return fetchAPI('/auth/me');
};

// ─── Authenticated fetch wrapper with auto-refresh on 401 ────────────────────

/**
 * Generic fetch that:
 *   1. Injects the in-memory access token as Bearer header
 *   2. Sends cookies with every request (credentials: 'include')
 *   3. On 401: single-flight token refresh, updates Redux, retries once
 *   4. On failure: dispatches logout and terminates
 */
export const fetchAPI = async (endpoint, options = {}, _isRetry = false) => {
  const token = store?.getState()?.auth?.token ?? null;

  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers,
    credentials: 'include',          // always send cookies (refresh token flows automatically)
  });

  // ── Auto-refresh on 401 ───────────────────────────────────────────────────
  if (res.status === 401 && !_isRetry) {
    try {
      await requestFreshToken();
      return fetchAPI(endpoint, options, true);          // retry once with fresh token
    } catch {
      throw new Error('Session expired. Please log in again.');
    }
  }

  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'API request failed');
  return data;
};

// ─── Project APIs ─────────────────────────────────────────────────────────────

export const createProjectAPI = async (name, description) =>
  fetchAPI('/projects', { method: 'POST', body: JSON.stringify({ name, description }) });

export const fetchProjectsAPI = async () =>
  fetchAPI('/projects');

// ─── Build a query string ─────────────────────────────────────────────────────
const buildQuery = (params = {}) => {
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return qs ? `?${qs}` : '';
};

// ─── Tasks ────────────────────────────────────────────────────────────────────

export const fetchProjectTasksAPI = async (projectId, { page = 1, limit = 30 } = {}) =>
  fetchAPI(`/tasks/project/${projectId}${buildQuery({ page, limit })}`);

export const fetchUserQueueAPI = async (userId, { page = 1, limit = 20 } = {}) =>
  fetchAPI(`/tasks/queue/${userId}${buildQuery({ page, limit })}`);

export const fetchTaskNotesAPI = async (taskId, { page = 1, limit = 20 } = {}) =>
  fetchAPI(`/tasks/${taskId}/notes${buildQuery({ page, limit })}`);

export const generateInviteCodeAPI = async (projectId, expiresInHours) =>
  fetchAPI(`/projects/${projectId}/generate-invite`, {
    method: 'POST',
    body: JSON.stringify({ expiresInHours: parseFloat(expiresInHours) })
  });

export const createStickyNoteAPI = async (taskId, text) =>
  fetchAPI(`/tasks/${taskId}/notes`, { method: 'POST', body: JSON.stringify({ text }) });

export const updateStickyNoteAPI = async (noteId, text) =>
  fetchAPI(`/tasks/notes/${noteId}`, { method: 'PUT', body: JSON.stringify({ text }) });

export const deleteStickyNoteAPI = async (noteId) =>
  fetchAPI(`/tasks/notes/${noteId}`, { method: 'DELETE' });

export const joinProjectAPI = async (code, role) =>
  fetchAPI('/projects/join', { method: 'POST', body: JSON.stringify({ code, role }) });

export const fetchProjectMembersAPI = async (projectId) =>
  fetchAPI(`/projects/${projectId}/members`);

export const fetchProjectActivitiesAPI = async (projectId, { page = 1, limit = 20 } = {}) =>
  fetchAPI(`/projects/${projectId}/activities${buildQuery({ page, limit })}`);

export const removeProjectMemberAPI = async (projectId, userId) =>
  fetchAPI(`/projects/${projectId}/members/${userId}`, { method: 'DELETE' });

export const fetchProjectAnalyticsAPI = async (projectId) =>
  fetchAPI(`/projects/${projectId}/analytics`);

export const deleteTaskAPI = async (taskId) =>
  fetchAPI(`/tasks/${taskId}`, { method: 'DELETE' });

export const verifyPasswordAPI = async (password) =>
  fetchAPI('/auth/verify-password', { method: 'POST', body: JSON.stringify({ password }) });

export const updateProfileAPI = async ({ name, email }) =>
  fetchAPI('/auth/profile', { method: 'PUT', body: JSON.stringify({ name, email }) });

export const changePasswordAPI = async ({ oldPassword, newPassword }) =>
  fetchAPI('/auth/change-password', { method: 'PUT', body: JSON.stringify({ oldPassword, newPassword }) });
