export interface DocRecord {
  $id: string;
  [key: string]: unknown;
}

export interface FilterClause {
  field: string;
  op: 'eq' | 'gte' | 'lte' | 'in';
  value: unknown;
}

export interface ListOptions {
  filters?: FilterClause[];
  orderDesc?: string;
  orderAsc?: string;
  limit?: number;
}

export interface DocStore {
  get(collection: string, id: string): Promise<DocRecord | null>;
  list(collection: string, opts?: ListOptions): Promise<DocRecord[]>;
  create(collection: string, id: string | null, data: Record<string, unknown>): Promise<DocRecord>;
  update(collection: string, id: string, data: Record<string, unknown>): Promise<DocRecord>;
  delete(collection: string, id: string): Promise<void>;
}

/**
 * Production Appwrite Databases adapter using the official node-appwrite SDK.
 */
export async function createAppwriteDocStore({
  endpoint,
  projectId,
  apiKey,
  databaseId
}: {
  endpoint: string;
  projectId: string;
  apiKey: string;
  databaseId: string;
}): Promise<DocStore> {
  const sdk = await import('node-appwrite');
  const client = new sdk.Client()
    .setEndpoint(endpoint)
    .setProject(projectId)
    .setKey(apiKey);
  const databases = new sdk.Databases(client);
  const Query = sdk.Query;
  const ID = sdk.ID;

  const buildQueries = (opts: ListOptions = {}): string[] => {
    const queries: string[] = [];
    for (const f of opts.filters || []) {
      if (f.op === 'eq') {
        queries.push(Query.equal(f.field, f.value as string | number | boolean));
      } else if (f.op === 'in') {
        const values = Array.isArray(f.value) ? f.value : [f.value];
        if (values.length > 0) {
          queries.push(Query.equal(f.field, values as string[]));
        }
      } else if (f.op === 'gte') {
        queries.push(Query.greaterThanEqual(f.field, f.value as string | number));
      } else if (f.op === 'lte') {
        queries.push(Query.lessThanEqual(f.field, f.value as string | number));
      }
    }
    if (opts.orderDesc) queries.push(Query.orderDesc(opts.orderDesc));
    if (opts.orderAsc) queries.push(Query.orderAsc(opts.orderAsc));
    queries.push(Query.limit(opts.limit ?? 100));
    return queries;
  };

  return {
    async get(collection, id) {
      try {
        const doc = await databases.getDocument(databaseId, collection, id);
        return doc as unknown as DocRecord;
      } catch (err: unknown) {
        const code = (err as { code?: number })?.code;
        if (code === 404) return null;
        throw err;
      }
    },

    async list(collection, opts = {}) {
      for (const f of opts.filters || []) {
        if (f.op === 'in' && Array.isArray(f.value) && f.value.length === 0) {
          return [];
        }
      }
      const res = await databases.listDocuments(databaseId, collection, buildQueries(opts));
      return (res.documents || []) as unknown as DocRecord[];
    },

    async create(collection, id, data) {
      const docId = id || ID.unique();
      const doc = await databases.createDocument(databaseId, collection, docId, data);
      return doc as unknown as DocRecord;
    },

    async update(collection, id, data) {
      const doc = await databases.updateDocument(databaseId, collection, id, data);
      return doc as unknown as DocRecord;
    },

    async delete(collection, id) {
      try {
        await databases.deleteDocument(databaseId, collection, id);
      } catch (err: unknown) {
        const code = (err as { code?: number })?.code;
        if (code === 404) return;
        throw err;
      }
    }
  };
}

/**
 * In-memory DocStore implementing identical query & CRUD semantics for local automated tests.
 */
export function createMemoryDocStore(): DocStore {
  const tables = new Map<string, Map<string, DocRecord>>();
  let seq = 1;

  const getTable = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };

  return {
    async get(collection, id) {
      const row = getTable(collection).get(id);
      return row ? structuredClone(row) : null;
    },

    async list(collection, opts = {}) {
      let rows = [...getTable(collection).values()];
      for (const f of opts.filters || []) {
        rows = rows.filter((row) => {
          const val = row[f.field];
          if (f.op === 'eq') return val === f.value;
          if (f.op === 'in') return Array.isArray(f.value) && f.value.includes(val);
          if (f.op === 'gte') return String(val ?? '') >= String(f.value ?? '');
          if (f.op === 'lte') return String(val ?? '') <= String(f.value ?? '');
          return true;
        });
      }
      if (opts.orderDesc) {
        const k = opts.orderDesc;
        rows.sort((a, b) => String(b[k] ?? '').localeCompare(String(a[k] ?? '')));
      } else if (opts.orderAsc) {
        const k = opts.orderAsc;
        rows.sort((a, b) => String(a[k] ?? '').localeCompare(String(b[k] ?? '')));
      }
      const limit = opts.limit ?? 100;
      return rows.slice(0, limit).map((r) => structuredClone(r));
    },

    async create(collection, id, data) {
      const table = getTable(collection);
      const docId = id || `doc_${seq++}_${Math.random().toString(36).slice(2, 8)}`;
      const record: DocRecord = { $id: docId, ...structuredClone(data) };
      table.set(docId, record);
      return structuredClone(record);
    },

    async update(collection, id, data) {
      const table = getTable(collection);
      const existing = table.get(id);
      if (!existing) throw new Error(`Document ${collection}/${id} not found`);
      const next: DocRecord = { ...existing, ...structuredClone(data), $id: id };
      table.set(id, next);
      return structuredClone(next);
    },

    async delete(collection, id) {
      getTable(collection).delete(id);
    }
  };
}
