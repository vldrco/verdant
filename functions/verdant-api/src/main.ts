import { createAppwriteDocStore, type DocStore } from './dbAdapter.ts';
import { buildCorsHeaders, createAppwriteHandler, type HandlerEnv, type IncomingHttp } from './handler.ts';

let cachedStore: DocStore | null = null;

function readHeader(headers: Record<string, string> | undefined, name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === lower) return String(v || '');
  }
  return '';
}

async function getStore(reqHeaders?: Record<string, string>): Promise<DocStore> {
  const staticApiKey = (process.env.APPWRITE_API_KEY || process.env.APPWRITE_FUNCTION_API_KEY || '').trim();
  if (cachedStore && staticApiKey) return cachedStore;

  const endpoint =
    process.env.APPWRITE_FUNCTION_API_ENDPOINT ||
    process.env.APPWRITE_ENDPOINT ||
    'https://cloud.appwrite.io/v1';
  const projectId = (process.env.APPWRITE_FUNCTION_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || '').trim();
  const dynamicApiKey = readHeader(reqHeaders, 'x-appwrite-key').trim();
  const apiKey = staticApiKey || dynamicApiKey;
  const databaseId = (process.env.APPWRITE_DATABASE_ID || 'verdant').trim();

  if (!projectId || !apiKey) {
    throw new Error('Missing APPWRITE_FUNCTION_PROJECT_ID or APPWRITE_API_KEY environment variable.');
  }

  const store = await createAppwriteDocStore({ endpoint, projectId, apiKey, databaseId });
  if (staticApiKey) {
    cachedStore = store;
  }
  return store;
}

interface AppwriteContext {
  req: {
    method: string;
    path: string;
    url?: string;
    scheme?: string;
    host?: string;
    query?: Record<string, string>;
    headers?: Record<string, string>;
    bodyText?: string;
    body?: string | Record<string, unknown>;
  };
  res: {
    json: (data: unknown, statusCode?: number, headers?: Record<string, string>) => unknown;
    text: (body: string, statusCode?: number, headers?: Record<string, string>) => unknown;
    empty?: () => unknown;
  };
  log: (msg: string) => void;
  error: (msg: string) => void;
}

/**
 * Appwrite Bun 1.1 Function Entrypoint.
 */
export default async ({ req, res, error }: AppwriteContext) => {
  const reqHeaders = req.headers || {};
  const handlerEnv: HandlerEnv = {
    cartoApiKey: process.env.CARTO_BASEMAPS_API_KEY || '',
    resendApiKey: process.env.RESEND_API_KEY || '',
    fromEmail: process.env.VERDANT_FROM_EMAIL || '',
    siteUrl: process.env.VERDANT_SITE_URL || '',
    allowedOrigin: process.env.ALLOWED_ORIGIN || ''
  };
  const corsHeaders = buildCorsHeaders(reqHeaders, handlerEnv);

  // Answer CORS preflight before initializing DB connections
  if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
    return res.text('', 200, corsHeaders);
  }

  try {
    const store = await getStore(reqHeaders);
    const handler = createAppwriteHandler(store, handlerEnv);

    const bodyText =
      typeof req.bodyText === 'string'
        ? req.bodyText
        : typeof req.body === 'string'
          ? req.body
          : req.body
            ? JSON.stringify(req.body)
            : '';

    const originUrl =
      req.url && /^https?:\/\//.test(req.url)
        ? new URL(req.url).origin
        : `${req.scheme || 'https'}://${req.host || 'localhost'}`;

    const incoming: IncomingHttp = {
      method: req.method || 'GET',
      path: req.path || '/',
      query: req.query || {},
      headers: reqHeaders,
      bodyText,
      originUrl
    };

    const result = await handler(incoming);
    if (result.isJson) {
      return res.json(result.body, result.status, result.headers);
    }
    return res.text(String(result.body || ''), result.status, result.headers);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    error(`Verdant API error: ${message}`);
    return res.json({ error: message }, 500, corsHeaders);
  }
};
