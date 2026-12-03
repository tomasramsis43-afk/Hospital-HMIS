import pg from "pg";
import { env } from "../../config/env.js";

// Server-side only. Never expose this client or its credentials to the browser.
//
// The application was originally written against the libSQL client API. This
// adapter keeps that small surface (execute/batch/transaction/executeMultiple)
// on top of PostgreSQL so the domain queries stay unchanged. It converts the
// libSQL `?` placeholders to PostgreSQL `$1..$n` positionally and translates
// boolean parameters to the integer flags used by the schema.

const { Pool, types } = pg;

// libSQL returned INTEGER and SUM(...) values as JavaScript numbers. PostgreSQL
// returns int8 and numeric as strings, which would silently break arithmetic
// such as `paid_amount_minor + amount`. Keep the original numeric contract.
types.setTypeParser(20, value => Number(value)); // int8 / bigint / count / sum
types.setTypeParser(1700, value => Number(value)); // numeric / decimal

export type SqlArg = string | number | bigint | boolean | null | undefined | Date | Uint8Array;
export type Statement = string | { sql: string; args?: SqlArg[] };
export type Row = Record<string, Exclude<SqlArg, undefined>>;
export type ResultSet = {
  rows: Row[];
  rowsAffected: number;
  lastInsertRowid: number;
};
export type Transaction = {
  execute(statement: Statement): Promise<ResultSet>;
  batch(statements: Statement[]): Promise<ResultSet[]>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
};

function normalizeConnectionString(raw: string): string {
  try {
    const url = new URL(raw);
    // node-postgres ignores the DSN-only option and Neon accepts the
    // connection without it. Removing it avoids sending an unknown startup
    // parameter to the server.
    url.searchParams.delete("channel_binding");
    return url.toString();
  } catch {
    return raw;
  }
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) {
    throw new Error("DATABASE_SCHEMA must be a lowercase SQL identifier");
  }
  return `"${value}"`;
}

const poolConfig: pg.PoolConfig = {
  connectionString: normalizeConnectionString(env.databaseUrl),
  max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 20_000,
  application_name: "hospital-hmis-api",
};
const pool = new Pool(poolConfig);

if (env.databaseSchema) {
  // Neon's connection pooler rejects `search_path` as a startup parameter, so
  // select the schema with a statement on every new pooled connection instead.
  // The statement is queued ahead of any application query on that client.
  pool.on("connect", client => {
    client.query(`SET search_path TO ${quoteIdentifier(env.databaseSchema!)}`).catch(() => {
      // The client will fail its next statement with a clear error if the
      // schema cannot be selected; nothing else can be done from the hook.
    });
  });
}

let readyPromise: Promise<void> | null = null;

function ensureReady(): Promise<void> {
  if (!readyPromise) readyPromise = initialize();
  return readyPromise;
}

async function initialize(): Promise<void> {
  if (!env.databaseSchema) return;
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(env.databaseSchema)}`);
}

/**
 * Replace positional `?` placeholders with `$1..$n` without touching question
 * marks inside string literals, identifiers, comments or dollar-quoted bodies.
 */
export function rewritePlaceholders(sql: string): string {
  let output = "";
  let index = 0;
  let parameter = 0;
  let state: "plain" | "single" | "double" | "line" | "block" | "dollar" = "plain";
  let dollarTag = "";

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (state === "plain") {
      if (char === "'") {
        state = "single";
        output += char;
        index += 1;
        continue;
      }
      if (char === '"') {
        state = "double";
        output += char;
        index += 1;
        continue;
      }
      if (char === "-" && next === "-") {
        state = "line";
        output += "--";
        index += 2;
        continue;
      }
      if (char === "/" && next === "*") {
        state = "block";
        output += "/*";
        index += 2;
        continue;
      }
      if (char === "$") {
        const match = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(index));
        if (match) {
          dollarTag = match[0];
          state = "dollar";
          output += dollarTag;
          index += dollarTag.length;
          continue;
        }
      }
      if (char === "?") {
        parameter += 1;
        output += `$${parameter}`;
        index += 1;
        continue;
      }
      output += char;
      index += 1;
      continue;
    }

    if (state === "single") {
      output += char;
      if (char === "'" && next === "'") {
        output += next;
        index += 2;
        continue;
      }
      if (char === "'") state = "plain";
      index += 1;
      continue;
    }

    if (state === "double") {
      output += char;
      if (char === '"' && next === '"') {
        output += next;
        index += 2;
        continue;
      }
      if (char === '"') state = "plain";
      index += 1;
      continue;
    }

    if (state === "line") {
      output += char;
      if (char === "\n") state = "plain";
      index += 1;
      continue;
    }

    if (state === "block") {
      output += char;
      if (char === "*" && next === "/") {
        output += "/";
        index += 2;
        state = "plain";
        continue;
      }
      index += 1;
      continue;
    }

    // Dollar-quoted string (used by PL/pgSQL function bodies).
    if (sql.startsWith(dollarTag, index)) {
      output += dollarTag;
      index += dollarTag.length;
      state = "plain";
      continue;
    }
    output += char;
    index += 1;
  }

  return output;
}

function prepare(statement: Statement): { text: string; values: SqlArg[] } {
  const sql = typeof statement === "string" ? statement : statement.sql;
  const rawArgs = typeof statement === "string" ? [] : statement.args ?? [];
  const values = rawArgs.map(value => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    return value;
  });
  return { text: rewritePlaceholders(sql), values };
}

async function executeOn(
  executor: Pick<pg.Pool | pg.PoolClient, "query">,
  statement: Statement,
): Promise<ResultSet> {
  const { text, values } = prepare(statement);
  const result = await executor.query(text, values);
  return {
    rows: result.rows as Row[],
    rowsAffected: result.rowCount ?? 0,
    lastInsertRowid: 0,
  };
}

async function batchOn(
  executor: Pick<pg.Pool | pg.PoolClient, "query">,
  statements: Statement[],
): Promise<ResultSet[]> {
  const results: ResultSet[] = [];
  for (const statement of statements) {
    results.push(await executeOn(executor, statement));
  }
  return results;
}

async function openTransaction(): Promise<Transaction> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
  } catch (error) {
    client.release(error as Error);
    throw error;
  }

  let finished = false;
  const finish = async (command: "COMMIT" | "ROLLBACK"): Promise<void> => {
    if (finished) return;
    finished = true;
    try {
      await client.query(command);
    } finally {
      client.release();
    }
  };

  return {
    execute: statement => executeOn(client, statement),
    batch: statements => batchOn(client, statements),
    commit: () => finish("COMMIT"),
    rollback: () => finish("ROLLBACK"),
    close: () => finish("ROLLBACK"),
  };
}

export const database = {
  async execute(statement: Statement): Promise<ResultSet> {
    await ensureReady();
    return executeOn(pool, statement);
  },

  async batch(statements: Statement[], _mode: "write" | "read" = "write"): Promise<ResultSet[]> {
    await ensureReady();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const results = await batchOn(client, statements);
      await client.query("COMMIT");
      return results;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    } finally {
      client.release();
    }
  },

  async transaction(_mode: "write" | "read" = "write"): Promise<Transaction> {
    await ensureReady();
    return openTransaction();
  },

  async executeMultiple(sql: string): Promise<void> {
    await ensureReady();
    // A multi-statement simple query runs as one implicit transaction, so a
    // failing migration cannot leave a half-applied schema behind.
    await pool.query(sql);
  },

  async close(): Promise<void> {
    await pool.end();
  },
};

export async function verifyDatabaseConnection(): Promise<void> {
  await database.execute("SELECT 1 AS health");
}
