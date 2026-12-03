import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "hmis-test-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db")}`;
process.env.TURSO_AUTH_TOKEN = "test-token";
process.env.JWT_SECRET = "test-secret-with-more-than-thirty-two-bytes";

const { runMigrations } = await import("../dist/infrastructure/database/migrate.js");
const { database } = await import("../dist/infrastructure/database/client.js");

before(async () => { await runMigrations(); });
after(async () => { await database.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

let seq = 0;
const run = (sql, args = []) => database.execute({ sql, args });
async function rejects(sql, args, pattern) {
  await assert.rejects(() => run(sql, args), error => { assert.match(String(error.message), pattern); return true; });
}
async function period(id, from, to) {
  await run("INSERT INTO accounting_periods(id,start_date,end_date) VALUES(?,?,?)", [id, from, to]);
}
async function draft(periodId, date, lines, source) {
  const id = `je-${++seq}`;
  await run("INSERT INTO journal_entries(id,entry_number,entry_date,period_id,description,currency_code,created_by,source_type,source_id) VALUES(?,?,?,?,?,?,?,?,?)",
    [id, seq, date, periodId, "test entry", "EGP", "u1", source?.[0] ?? null, source?.[1] ?? null]);
  let n = 0;
  for (const [account, debit, credit] of lines) {
    await run("INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor) VALUES(?,?,?,?,?,?)", [`${id}-l${++n}`, id, n, account, debit, credit]);
  }
  return id;
}
const post = id => run("UPDATE journal_entries SET status='posted',posted_by='u2',posted_at='2026-01-15T00:00:00Z' WHERE id=?", [id]);

test("seeded chart: group accounts are not postable and codes are unique", async () => {
  const groups = await run("SELECT COUNT(*) AS n FROM accounting_accounts WHERE parent_id IS NULL AND is_postable=0");
  assert.equal(Number(groups.rows[0].n), 5);
  const postable = await run("SELECT COUNT(*) AS n FROM accounting_accounts WHERE is_postable=1");
  assert.ok(Number(postable.rows[0].n) > 25);
  await rejects("INSERT INTO accounting_accounts(id,code,name_ar,name_en,type) VALUES('x','1110','x','x','asset')", [], /UNIQUE/);
});

test("periods cannot overlap and a closed period is frozen", async () => {
  await period("p-2026-01", "2026-01-01", "2026-01-31");
  await rejects("INSERT INTO accounting_periods(id,start_date,end_date) VALUES('p-x','2026-01-31','2026-02-15')", [], /overlap/);
  await period("p-2026-02", "2026-02-01", "2026-02-28");
  await run("UPDATE accounting_periods SET status='closed',closed_by='u',closed_at='2026-03-01T00:00:00Z' WHERE id='p-2026-02'");
  await rejects("UPDATE accounting_periods SET end_date='2026-03-05' WHERE id='p-2026-02'", [], /closed/);
  await rejects("DELETE FROM accounting_periods WHERE id='p-2026-01'", [], /cannot be deleted/);
});

test("an unbalanced or single-line entry cannot be posted", async () => {
  const unbalanced = await draft("p-2026-01", "2026-01-10", [["acc-1110", 1000, 0], ["acc-4110", 0, 900]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [unbalanced], /not balanced/);
  const single = await draft("p-2026-01", "2026-01-10", [["acc-1110", 1000, 0]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [single], /two lines/);
});

test("a line cannot carry both debit and credit, or negative amounts", async () => {
  const id = await draft("p-2026-01", "2026-01-10", []);
  await rejects("INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor) VALUES('bad1',?,1,'acc-1110',5,5)", [id], /CHECK/);
  await rejects("INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor) VALUES('bad2',?,1,'acc-1110',-5,0)", [id], /CHECK/);
  await rejects("INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor) VALUES('bad3',?,1,'acc-1110',0,0)", [id], /CHECK/);
});

test("group, inactive accounts and closed periods block posting", async () => {
  const group = await draft("p-2026-01", "2026-01-10", [["acc-1000", 500, 0], ["acc-4110", 0, 500]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [group], /non-postable/);
  await run("UPDATE accounting_accounts SET is_active=0 WHERE id='acc-5600'");
  const inactive = await draft("p-2026-01", "2026-01-10", [["acc-5600", 500, 0], ["acc-1110", 0, 500]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [inactive], /inactive/);
  await run("UPDATE accounting_accounts SET is_active=1 WHERE id='acc-5600'");
  const closed = await draft("p-2026-02", "2026-02-10", [["acc-1110", 500, 0], ["acc-4110", 0, 500]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [closed], /closed/);
  const outside = await draft("p-2026-01", "2026-03-10", [["acc-1110", 500, 0], ["acc-4110", 0, 500]]);
  await rejects("UPDATE journal_entries SET status='posted',posted_by='u',posted_at='t' WHERE id=?", [outside], /does not contain/);
});

test("a balanced entry posts, then lines and header are immutable and undeletable", async () => {
  const id = await draft("p-2026-01", "2026-01-15", [["acc-1110", 10000, 0], ["acc-4110", 0, 7000], ["acc-2140", 0, 3000]]);
  await post(id);
  await rejects("UPDATE journal_lines SET debit_minor=1 WHERE entry_id=? AND line_number=1", [id], /immutable/);
  await rejects("DELETE FROM journal_lines WHERE entry_id=?", [id], /immutable/);
  await rejects("INSERT INTO journal_lines(id,entry_id,line_number,account_id,debit_minor,credit_minor) VALUES('late',?,9,'acc-1110',1,0)", [id], /draft/);
  await rejects("UPDATE journal_entries SET description='changed' WHERE id=?", [id], /immutable/);
  await rejects("DELETE FROM journal_entries WHERE id=?", [id], /cannot be deleted/);
  await rejects("UPDATE accounting_accounts SET type='expense' WHERE id='acc-1110'", [], /locked/);
});

test("duplicate automatic posting for the same business event is rejected", async () => {
  await draft("p-2026-01", "2026-01-20", [["acc-1110", 100, 0], ["acc-4110", 0, 100]], ["payment", "pay-1"]);
  await assert.rejects(() => draft("p-2026-01", "2026-01-20", [["acc-1110", 100, 0], ["acc-4110", 0, 100]], ["payment", "pay-1"]), /UNIQUE/);
});

test("correction by reversal: original becomes reversed, and it can only be reversed once", async () => {
  const original = await draft("p-2026-01", "2026-01-25", [["acc-1110", 400, 0], ["acc-4120", 0, 400]]);
  await post(original);
  const reversal = await draft("p-2026-01", "2026-01-26", [["acc-4120", 400, 0], ["acc-1110", 0, 400]]);
  await run("UPDATE journal_entries SET reverses_entry_id=? WHERE id=?", [original, reversal]);
  await post(reversal);
  await run("UPDATE journal_entries SET status='reversed' WHERE id=?", [original]);
  const second = await draft("p-2026-01", "2026-01-27", [["acc-4120", 400, 0], ["acc-1110", 0, 400]]);
  await rejects("UPDATE journal_entries SET reverses_entry_id=? WHERE id=?", [original, second], /UNIQUE/);
  await rejects("UPDATE journal_entries SET status='posted' WHERE id=?", [original], /immutable/);
});

test("trial balance of all posted entries is balanced", async () => {
  const totals = await run(`SELECT COALESCE(SUM(l.debit_minor),0) AS d, COALESCE(SUM(l.credit_minor),0) AS c
    FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE e.status IN ('posted','reversed')`);
  assert.ok(Number(totals.rows[0].d) > 0);
  assert.equal(Number(totals.rows[0].d), Number(totals.rows[0].c));
});
