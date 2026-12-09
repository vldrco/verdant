/**
 * Runtime backend endpoint configuration.
 * Blank ('') uses the same-origin local Bun server (/api/*).
 * On Appwrite Sites, env-config.js injects window.__VERDANT_API_URL__ from VERDANT_API_URL.
 */
export function getApiBaseUrl() {
  const raw =
    typeof window !== 'undefined' && typeof window.__VERDANT_API_URL__ === 'string'
      ? window.__VERDANT_API_URL__.trim()
      : '';
  return raw.replace(/\/+$/, '');
}
