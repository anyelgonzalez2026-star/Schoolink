import { Pool, types } from "pg";

/**
 * Schoolink data layer.
 *
 * Node scripts connect directly to Supabase PostgreSQL over the Supavisor
 * pooler (DATABASE_URL). Cloudflare Workers cannot verify Supabase's private
 * pooler CA, so the Worker sends the same SQL through the service-role-only
 * public.schoolink_sql RPC over HTTPS. The old SQLite store is no longer opened
 * by the app; it is only read once by scripts/migrate-sqlite-to-postgres.mjs.
 */

// Keep the JSON shapes the application already uses.
types.setTypeParser(20, (v) => Number(v)); // int8 counts
types.setTypeParser(1700, (v) => Number(v)); // numeric
types.setTypeParser(1184, (v) => new Date(v).toISOString()); // timestamptz
types.setTypeParser(1114, (v) => new Date(`${v}Z`).toISOString()); // timestamp
types.setTypeParser(1082, (v) => v); // date stays YYYY-MM-DD

const g = globalThis as unknown as { __schoolinkPool?: Pool };

function isCloudflareWorkers(): boolean {
  return typeof navigator === "object" && navigator !== null && navigator.userAgent === "Cloudflare-Workers";
}

function poolConfig() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Schoolink needs the Supabase Postgres connection string (Supavisor pooler, session mode)."
    );
  }
  return {
    connectionString,
    ssl: { rejectUnauthorized: false },
    max: isCloudflareWorkers() ? 1 : Number(process.env.SCHOOLINK_DB_POOL || 8),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    // Workers cannot reuse a socket across requests. Close each client after one use.
    ...(isCloudflareWorkers() ? { maxUses: 1, allowExitOnIdle: true } : {}),
  };
}

export function getPool(): Pool {
  if (!g.__schoolinkPool) {
    g.__schoolinkPool = new Pool(poolConfig());
    g.__schoolinkPool.on("error", (err) => {
      console.error("[schoolink] idle Postgres client error:", err.message);
    });
  }
  return g.__schoolinkPool;
}

/** Convert SQLite-style `?` placeholders to Postgres `$1..$n`, skipping quoted text. */
export function toPgPlaceholders(sql: string): string {
  let out = "";
  let n = 0;
  let inSingle = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === "?" && !inSingle) {
      n += 1;
      out += `$${n}`;
      continue;
    }
    out += ch;
  }
  return out;
}

type WorkerQueryResult<T> = { rows: T[]; rowCount: number };

async function workerQuery<T>(sql: string, params: unknown[]): Promise<WorkerQueryResult<T>> {
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the Workers database bridge.");
  }
  const response = await fetch(`${base}/rest/v1/rpc/schoolink_sql`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ q: toPgPlaceholders(sql), p: params }),
    cache: "no-store",
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Schoolink database request failed (${response.status}): ${text.slice(0, 200)}`);
  }
  let data: { rows?: T[]; rowCount?: number };
  try {
    data = JSON.parse(text) as { rows?: T[]; rowCount?: number };
  } catch {
    throw new Error("Schoolink database bridge returned invalid JSON.");
  }
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return { rows, rowCount: data.rowCount ?? rows.length };
}

export async function all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
  if (isCloudflareWorkers()) {
    const result = await workerQuery<T>(sql, params);
    return result.rows;
  }
  const result = await getPool().query(toPgPlaceholders(sql), params as unknown[]);
  return result.rows as T[];
}

export async function one<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
  const rows = await all<T>(sql, ...params);
  return rows[0];
}

export async function batch(statements: Array<{ sql: string; params: unknown[] }>): Promise<void> {
  if (!statements.length) return;
  if (!isCloudflareWorkers()) {
    for (const statement of statements) await run(statement.sql, ...statement.params);
    return;
  }
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the Workers database bridge.");
  }
  const response = await fetch(`${base}/rest/v1/rpc/schoolink_batch`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      queries: statements.map((statement) => ({
        q: toPgPlaceholders(statement.sql),
        p: statement.params,
      })),
    }),
    cache: "no-store",
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Schoolink database batch failed (${response.status}): ${detail.slice(0, 200)}`);
  }
}

export async function run(sql: string, ...params: unknown[]): Promise<{ changes: number }> {
  if (isCloudflareWorkers()) {
    const result = await workerQuery(sql, params);
    return { changes: result.rowCount };
  }
  const result = await getPool().query(toPgPlaceholders(sql), params as unknown[]);
  return { changes: result.rowCount ?? 0 };
}

export async function transaction<T>(fn: (q: (sql: string, ...params: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  if (isCloudflareWorkers()) {
    // PostgREST has no cross-request transaction. The only caller is the deck
    // save, so keep the same ordered writes and surface any failed statement.
    const q = async (sql: string, ...params: unknown[]) => {
      const result = await workerQuery<Record<string, unknown>>(sql, params);
      return result.rows;
    };
    return fn(q);
  }
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const q = async (sql: string, ...params: unknown[]) => {
      const res = await client.query(toPgPlaceholders(sql), params);
      return res.rows as Record<string, unknown>[];
    };
    const out = await fn(q);
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Compatibility facade for the old better-sqlite3 call sites.
 * Methods return promises, so every caller must await them.
 */
export const db = {
  prepare(sql: string) {
    return {
      get: <T = Record<string, unknown>>(...params: unknown[]) => one<T>(sql, ...params),
      all: <T = Record<string, unknown>>(...params: unknown[]) => all<T>(sql, ...params),
      run: (...params: unknown[]) => run(sql, ...params),
    };
  },
};

export function uid(prefix = ""): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
}

export function now(): string {
  return new Date().toISOString();
}

export function addDays(days: number, base = new Date()): string {
  return new Date(base.getTime() + days * 86400000).toISOString();
}

export async function audit(
  actorId: string | null,
  schoolId: string | null,
  action: string,
  target: string,
  meta?: unknown
): Promise<void> {
  await run(
    "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"),
    schoolId,
    actorId,
    action,
    target,
    meta ? JSON.stringify(meta) : null,
    now()
  );
}

export async function closePool(): Promise<void> {
  if (g.__schoolinkPool) {
    await g.__schoolinkPool.end();
    g.__schoolinkPool = undefined;
  }
}
