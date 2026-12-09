import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Idempotent one-command Appwrite TablesDB schema provisioner (Appwrite Cloud 2.x+).
 * Reads appwrite.config.json and creates the "verdant" database, all 10 tables,
 * every column, and every index via the Appwrite TablesDB REST API.
 *
 * Usage:
 *   APPWRITE_ENDPOINT=https://fra.cloud.appwrite.io/v1 \
 *   APPWRITE_PROJECT_ID=your_project_id \
 *   APPWRITE_API_KEY=your_server_api_key \
 *   bun run appwrite:setup
 */
const endpoint = (process.env.APPWRITE_ENDPOINT || 'https://fra.cloud.appwrite.io/v1').replace(/\/+$/, '');
const projectId = (process.env.APPWRITE_PROJECT_ID || '').trim();
const apiKey = (process.env.APPWRITE_API_KEY || '').trim();

if (!projectId || !apiKey) {
  console.error('Missing APPWRITE_PROJECT_ID or APPWRITE_API_KEY.');
  console.error(
    'Run: APPWRITE_ENDPOINT=https://fra.cloud.appwrite.io/v1 APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... bun run appwrite:setup'
  );
  process.exit(1);
}

interface AttrDef {
  key: string;
  type: 'string' | 'integer' | 'double' | 'boolean';
  size?: number;
  required?: boolean;
  default?: unknown;
}

interface IndexDef {
  key: string;
  type: 'key' | 'unique';
  attributes: string[];
}

interface CollectionDef {
  $id: string;
  databaseId: string;
  name: string;
  attributes: AttrDef[];
  indexes: IndexDef[];
}

const config = JSON.parse(readFileSync(join(import.meta.dir, '..', 'appwrite.config.json'), 'utf-8')) as {
  databases: Array<{ $id: string; name: string }>;
  collections: CollectionDef[];
};

const baseHeaders = {
  Accept: 'application/json',
  'X-Appwrite-Project': projectId,
  'X-Appwrite-Key': apiKey
};

async function appwritePost(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${endpoint}${path}`, {
    method: 'POST',
    headers: {
      ...baseHeaders,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (res.status === 409) return { alreadyExists: true };
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST ${path} failed (${res.status}): ${text}`);
  }
  return { alreadyExists: false, data: await res.json() };
}

async function waitForColumnsReady(databaseId: string, tableId: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await fetch(`${endpoint}/tablesdb/${databaseId}/tables/${tableId}/columns`, {
      headers: baseHeaders
    });
    if (res.ok) {
      const json = (await res.json()) as { columns?: Array<{ status: string }> };
      const pending = (json.columns || []).filter((c) => c.status !== 'available');
      if (pending.length === 0) return;
    }
    await Bun.sleep(600);
  }
}

async function main() {
  for (const dbDef of config.databases) {
    const r = await appwritePost('/tablesdb', {
      databaseId: dbDef.$id,
      name: dbDef.name,
      enabled: true
    });
    console.log(`Database "${dbDef.$id}": ${r.alreadyExists ? 'exists' : 'created'}`);
  }

  for (const table of config.collections) {
    const r = await appwritePost(`/tablesdb/${table.databaseId}/tables`, {
      tableId: table.$id,
      name: table.name,
      permissions: [],
      rowSecurity: false,
      enabled: true
    });
    console.log(`Table "${table.$id}": ${r.alreadyExists ? 'exists' : 'created'}`);

    for (const col of table.attributes) {
      const base = `/tablesdb/${table.databaseId}/tables/${table.$id}/columns`;
      const isRequired = Boolean(col.required);
      const hasDefault = !isRequired && col.default !== undefined && col.default !== null;

      if (col.type === 'string') {
        const size = col.size || 255;
        if (size > 255) {
          // Use mediumtext for large JSON payloads (origin_json, destination_json, mode_json)
          const payload: Record<string, unknown> = {
            key: col.key,
            required: isRequired
          };
          if (hasDefault) payload.default = col.default;
          await appwritePost(`${base}/mediumtext`, payload);
        } else {
          const payload: Record<string, unknown> = {
            key: col.key,
            size,
            required: isRequired
          };
          if (hasDefault) payload.default = col.default;
          await appwritePost(`${base}/varchar`, payload);
        }
      } else if (col.type === 'integer') {
        const payload: Record<string, unknown> = {
          key: col.key,
          required: isRequired
        };
        if (hasDefault) payload.default = col.default;
        await appwritePost(`${base}/integer`, payload);
      } else if (col.type === 'double') {
        const payload: Record<string, unknown> = {
          key: col.key,
          required: isRequired
        };
        if (hasDefault) payload.default = col.default;
        await appwritePost(`${base}/float`, payload);
      } else if (col.type === 'boolean') {
        const payload: Record<string, unknown> = {
          key: col.key,
          required: isRequired
        };
        if (hasDefault) payload.default = col.default;
        await appwritePost(`${base}/boolean`, payload);
      }
    }

    if (table.indexes.length > 0) {
      await waitForColumnsReady(table.databaseId, table.$id);
      for (const idx of table.indexes) {
        await appwritePost(`/tablesdb/${table.databaseId}/tables/${table.$id}/indexes`, {
          key: idx.key,
          type: idx.type,
          columns: idx.attributes
        });
      }
    }
    console.log(`  Ready (${table.attributes.length} columns, ${table.indexes.length} indexes)`);
  }

  console.log('\nAppwrite TablesDB setup complete!');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
