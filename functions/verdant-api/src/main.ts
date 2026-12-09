import { createAppwriteDocStore, type DocStore } from './dbAdapter.ts';
import { createAppwriteHandler, type IncomingHttp } from './handler.ts';

let cachedStore: DocStore | null = null;

async function getStore(): Promise<DocStore> {
  if (cachedStore) return cachedStore;

  const endpoint =
    process.env.APPWRITE_FUNCTION_API_ENDPOINT ||
    process.env.APPWRITE_ENDPOINT ||
    'https://cloud.appwrite.io/v1';
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || '';
  const apiKey = process.env.APPWRITE_API_KEY || process.env.APPWRITE_FUNCTION_API_KEY || '';
  const databaseId = process.env.APPWRITE_DATABASE_ID || 'verdant';

  if (!projectId || !apiKey) {
    throw new Error('Missing APPWRITE_FUNCTION_PROJECT_ID or APPWRITE_API_KEY environment variable.');
  }

  cachedStore = await createAppwriteDocStore({ endpoint, projectId, apiKey, databaseId });
  return cachedStore;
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
  try {
    const store = await getStore();
    const handler = createAppwriteHandler(store, {
      cartoApiKey: process.env.CARTO_BASEMAPS_API_KEY || '',
      resendApiKey: process.env.RESEND_API_KEY || '',
      fromEmail: process.env.VERDANT_FROM_EMAIL || '',
      siteUrl: process.env.VERDANT_SITE_URL || '',
      allowedOrigin: process.env.ALLOWED_ORIGIN || ''
    });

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
      headers: req.headers || {},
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
    return res.json(
      { error: message },
      500,
      {
        'Access-Control-Allow-Origin': process.env.ALLOWED_ORIGIN || process.env.VERDANT_SITE_URL || '*',
        'Access-Control-Allow-Headers': 'Content-Type, X-Verdant-Device-Token',
        'Access-Control-Expose-Headers': 'X-Verdant-Device-Token'
      }
    );
  }
};
