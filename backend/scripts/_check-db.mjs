import "dotenv/config";
import pg from "pg";

const url = new URL(process.env.DATABASE_URL);
url.searchParams.delete("channel_binding");
const client = new pg.Client({ connectionString: url.toString() });
await client.connect();
const rows = async sql => (await client.query(sql)).rows;
console.log("migrations", (await rows("select count(*)::int as n from schema_migrations"))[0]);
console.log("tables", (await rows("select count(*)::int as n from information_schema.tables where table_schema='public'"))[0]);
console.log("triggers", (await rows("select count(*)::int as n from information_schema.triggers where trigger_schema='public'"))[0]);
console.log("accounts", (await rows("select count(*)::int as n from accounting_accounts"))[0]);
console.log("now", (await rows("select hmis_now() as t"))[0]);
await client.end();
