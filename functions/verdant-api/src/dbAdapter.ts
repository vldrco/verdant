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

function generateAppwriteId(): string {
  const now = Date.now();
  const sec = Math.floor(now / 1000).toString(16);
  const msec = (now % 1000).toString(16).padStart(5, '0');
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 7);
  return `${sec}${msec}${rand}`;
}

function stripSystemFields(data: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (!k.startsWith('$') && v !== undefined) {
      clean[k] = v;
    }
  }
  return clean;
}

export function buildTablesDbQueries(opts: ListOptions = {}): string[] {
  const queries: string[] = [];
  for (const f of opts.filters || []) {
    if (f.op === 'eq') {
      queries.push(JSON.stringify({ method: 'equal', attribute: f.field, values: [f.value] }));
    } else if (f.op === 'in') {
      const values = Array.isArray(f.value) ? f.value : [f.value];
      if (values.length > 0) {
        queries.push(JSON.stringify({ method: 'equal', attribute: f.field, values }));
      }
    } else if (f.op === 'gte') {
      queries.push(JSON.stringify({ method: 'greaterThanEqual', attribute: f.field, values: [f.value] }));
    } else if (f.op === 'lte') {
      queries.push(JSON.stringify({ method: 'lessThanEqual', attribute: f.field, values: [f.value] }));
    }
  }
  if (opts.orderDesc) {
    queries.push(JSON.stringify({ method: 'orderDesc', attribute: opts.orderDesc }));
  }
  if (opts.orderAsc) {
    queries.push(JSON.stringify({ method: 'orderAsc', attribute: opts.orderAsc }));
  }
  queries.push(JSON.stringify({ method: 'limit', values: [opts.limit ?? 100] }));
  return queries;
}

/**
 * Production Appwrite TablesDB REST adapter (Appwrite Cloud 2.x+).
 * Uses native fetch with zero external npm dependencies for fast, reliable Bun 1.1 execution.
 */
export async function createAppwriteDocStore({
  endpoint,
  projectId,
  apiKey,
  databaseId,
  fetchImpl = fetch
}: {
  endpoint: string;
  projectId: string;
  apiKey: string;
  databaseId: string;
  fetchImpl?: typeof fetch;
}): Promise<DocStore> {
  const base = endpoint.replace(/\/+$/, '');
  const dbSegment = encodeURIComponent(databaseId);
  const authHeaders: Record<string, string> = {
    Accept: 'application/json',
    'X-Appwrite-Project': projectId,
    'X-Appwrite-Key': apiKey
  };

  async function apiFetch(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
    queryList?: string[]
  ): Promise<{ status: number; data: Record<string, unknown> | null }> {
    const url = new URL(`${base}${path}`);
    if (queryList && queryList.length > 0) {
      queryList.forEach((q, idx) => {
        url.searchParams.append(`queries[${idx}]`, q);
      });
    }

    const headers: Record<string, string> = { ...authHeaders };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const res = await fetchImpl(url.toString(), init);
    if (res.status === 204) {
      return { status: 204, data: null };
    }

    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { message: text };
      }
    }

    if (!res.ok) {
      if (res.status === 404) {
        return { status: 404, data: parsed };
      }
      const msg =
        (parsed && typeof parsed.message === 'string' && parsed.message) ||
        `Appwrite TablesDB ${method} ${path} failed (${res.status})`;
      throw new Error(msg);
    }

    return { status: res.status, data: parsed };
  }

  return {
    async get(table, id) {
      const tableSeg = encodeURIComponent(table);
      const rowSeg = encodeURIComponent(id);
      const res = await apiFetch('GET', `/tablesdb/${dbSegment}/tables/${tableSeg}/rows/${rowSeg}`);
      if (res.status === 404 || !res.data) return null;
      return res.data as DocRecord;
    },

    async list(table, opts = {}) {
      for (const f of opts.filters || []) {
        if (f.op === 'in' && Array.isArray(f.value) && f.value.length === 0) {
          return [];
        }
      }
      const tableSeg = encodeURIComponent(table);
      const queries = buildTablesDbQueries(opts);
      const res = await apiFetch('GET', `/tablesdb/${dbSegment}/tables/${tableSeg}/rows`, undefined, queries);
      const rows = (res.data?.rows as DocRecord[] | undefined) || [];
      return rows;
    },

    async create(table, id, data) {
      const tableSeg = encodeURIComponent(table);
      const rowId = id || generateAppwriteId();
      const res = await apiFetch('POST', `/tablesdb/${dbSegment}/tables/${tableSeg}/rows`, {
        rowId,
        data: stripSystemFields(data)
      });
      return (res.data || { $id: rowId, ...stripSystemFields(data) }) as DocRecord;
    },

    async update(table, id, data) {
      const tableSeg = encodeURIComponent(table);
      const rowSeg = encodeURIComponent(id);
      const res = await apiFetch('PATCH', `/tablesdb/${dbSegment}/tables/${tableSeg}/rows/${rowSeg}`, {
        data: stripSystemFields(data)
      });
      return (res.data || { $id: id, ...stripSystemFields(data) }) as DocRecord;
    },

    async delete(table, id) {
      const tableSeg = encodeURIComponent(table);
      const rowSeg = encodeURIComponent(id);
      await apiFetch('DELETE', `/tablesdb/${dbSegment}/tables/${tableSeg}/rows/${rowSeg}`);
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
      const record: DocRecord = { $id: docId, ...structuredClone(stripSystemFields(data)) };
      table.set(docId, record);
      return structuredClone(record);
    },

    async update(collection, id, data) {
      const table = getTable(collection);
      const existing = table.get(id);
      if (!existing) throw new Error(`Document ${collection}/${id} not found`);
      const next: DocRecord = { ...existing, ...structuredClone(stripSystemFields(data)), $id: id };
      table.set(id, next);
      return structuredClone(next);
    },

    async delete(collection, id) {
      getTable(collection).delete(id);
    }
  };
}
