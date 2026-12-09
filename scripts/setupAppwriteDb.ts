import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Idempotent one-command Appwrite Databases schema provisioner.
 * Reads appwrite.config.json and creates the "verdant" database, all 10 collections/tables,
 * every attribute, and every index via the Appwrite REST API.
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

async function appwritePost(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${endpoint}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': projectId,
      'X-Appwrite-Key': apiKey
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

async function waitForAttributesReady(databaseId: string, collectionId: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await fetch(`${endpoint}/databases/${databaseId}/collections/${collectionId}/attributes`, {
      headers: {
        'X-Appwrite-Project': projectId,
        'X-Appwrite-Key': apiKey
      }
    });
    if (res.ok) {
      const json = (await res.json()) as { attributes?: Array<{ status: string }> };
      const pending = (json.attributes || []).filter((a) => a.status !== 'available');
      if (pending.length === 0) return;
    }
    await Bun.sleep(600);
  }
}

async function main() {
  for (const dbDef of config.databases) {
    const r = await appwritePost('/databases', {
      databaseId: dbDef.$id,
      name: dbDef.name,
      enabled: true
    });
    console.log(`Database "${dbDef.$id}": ${r.alreadyExists ? 'exists' : 'created'}`);
  }

  for (const col of config.collections) {
    const r = await appwritePost(`/databases/${col.databaseId}/collections`, {
      collectionId: col.$id,
      name: col.name,
      permissions: [],
      documentSecurity: false,
      enabled: true
    });
    console.log(`Collection "${col.$id}": ${r.alreadyExists ? 'exists' : 'created'}`);

    for (const attr of col.attributes) {
      const base = `/databases/${col.databaseId}/collections/${col.$id}/attributes`;
      const isRequired = Boolean(attr.required);
      const defaultVal = isRequired ? null : (attr.default ?? null);

      if (attr.type === 'string') {
        await appwritePost(`${base}/string`, {
          key: attr.key,
          size: attr.size || 255,
          required: isRequired,
          default: defaultVal
        });
      } else if (attr.type === 'integer') {
        await appwritePost(`${base}/integer`, {
          key: attr.key,
          required: isRequired,
          default: defaultVal
        });
      } else if (attr.type === 'double') {
        await appwritePost(`${base}/float`, {
          key: attr.key,
          required: isRequired,
          default: defaultVal
        });
      } else if (attr.type === 'boolean') {
        await appwritePost(`${base}/boolean`, {
          key: attr.key,
          required: isRequired,
          default: defaultVal
        });
      }
    }

    if (col.indexes.length > 0) {
      await waitForAttributesReady(col.databaseId, col.$id);
      for (const idx of col.indexes) {
        await appwritePost(`/databases/${col.databaseId}/collections/${col.$id}/indexes`, {
          key: idx.key,
          type: idx.type,
          attributes: idx.attributes
        });
      }
    }
    console.log(`  Ready (${col.attributes.length} attributes, ${col.indexes.length} indexes)`);
  }

  console.log('\nAppwrite database setup complete!');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
