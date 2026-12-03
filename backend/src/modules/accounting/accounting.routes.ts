import type { FastifyInstance, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";
import { postJournalEntry, reverseJournalEntry } from "./accounting.service.js";
import type { JournalLineInput } from "./accounting.service.js";

const viewRoles = ["system_admin", "finance", "auditor", "medical_director"];
const manageRoles = ["system_admin", "finance"];
const accountTypes = ["asset", "liability", "equity", "revenue", "expense"] as const;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

type Actor = { sub?: string; role?: string };
type JournalBody = {
  entryDate?: string;
  description?: string;
  currencyCode?: string;
  lines?: { accountId?: string; debitMinor?: number; creditMinor?: number; memo?: string }[];
};

function actorOf(request: { user: unknown }): Actor {
  return request.user as Actor;
}

function audit(actorId: string, action: string, entityId: string, metadata: Record<string, unknown>): Promise<unknown> {
  return database.execute({
    sql: "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",
    args: [randomUUID(), actorId, action, "accounting", entityId, JSON.stringify(metadata)],
  });
}

function fail(reply: FastifyReply, app: FastifyInstance, error: unknown, fallback: string) {
  if (error instanceof RangeError) return reply.code(400).send({ error: error.message });
  const message = error instanceof Error ? error.message : "";
  if (/UNIQUE|CHECK|overlap|closed|not balanced|immutable|cannot|postable|inactive|does not contain/i.test(message)) {
    return reply.code(409).send({ error: "accounting_posting_rejected", detail: message.slice(0, 300) });
  }
  app.log.error({ err: error }, fallback);
  return reply.code(500).send({ error: fallback });
}

function validateLines(lines: JournalBody["lines"]): JournalLineInput[] {
  if (!Array.isArray(lines) || lines.length < 2 || lines.length > 100) throw new RangeError("journal_entry_requires_between_2_and_100_lines");
  return lines.map((line, index) => {
    if (!line?.accountId || typeof line.accountId !== "string") throw new RangeError(`line_${index + 1}_account_required`);
    const debit = line.debitMinor ?? 0;
    const credit = line.creditMinor ?? 0;
    if (!Number.isSafeInteger(debit) || debit < 0 || !Number.isSafeInteger(credit) || credit < 0) {
      throw new RangeError(`line_${index + 1}_amount_invalid`);
    }
    if ((debit > 0) === (credit > 0)) throw new RangeError(`line_${index + 1}_must_have_one_positive_side`);
    return { accountId: line.accountId, debitMinor: debit, creditMinor: credit, memo: line.memo?.trim() || null };
  });
}

export async function registerAccountingRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/accounting/accounts", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute(
      "SELECT id,code,name_ar,name_en,type,parent_id,is_postable,is_active FROM accounting_accounts ORDER BY code",
    );
    return { items: result.rows };
  });

  app.post<{ Body: { code?: string; nameAr?: string; nameEn?: string; type?: string; parentId?: string; isPostable?: boolean } }>(
    "/api/accounting/accounts",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || actor.role !== "system_admin") return reply.code(403).send({ error: "system_admin_required" });
      const body = request.body ?? {};
      const code = body.code?.trim().toUpperCase();
      if (!code || code.length > 20 || !body.nameAr?.trim() || !body.nameEn?.trim() || !accountTypes.includes(body.type as typeof accountTypes[number])) {
        return reply.code(400).send({ error: "invalid_account_data" });
      }
      if (body.parentId) {
        const parent = await database.execute({ sql: "SELECT id FROM accounting_accounts WHERE id=?", args: [body.parentId] });
        if (!parent.rows.length) return reply.code(400).send({ error: "parent_account_not_found" });
      }
      const id = randomUUID();
      try {
        await database.execute({
          sql: "INSERT INTO accounting_accounts(id,code,name_ar,name_en,type,parent_id,is_postable) VALUES(?,?,?,?,?,?,?)",
          args: [id, code, body.nameAr.trim(), body.nameEn.trim(), body.type!, body.parentId ?? null, body.isPostable === false ? 0 : 1],
        });
      } catch {
        return reply.code(409).send({ error: "account_code_exists_or_invalid_parent" });
      }
      await audit(actor.sub, "accounting.account.created", id, { code, type: body.type, parentId: body.parentId ?? null });
      return reply.code(201).send({ id, code, type: body.type });
    },
  );

  app.get("/api/accounting/periods", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute(
      "SELECT id,start_date,end_date,status,closed_by,closed_at,created_at FROM accounting_periods ORDER BY start_date DESC LIMIT 240",
    );
    return { items: result.rows };
  });

  app.post<{ Body: { startDate?: string; endDate?: string } }>(
    "/api/accounting/periods",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !manageRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const { startDate, endDate } = request.body ?? {};
      if (!startDate || !endDate || !datePattern.test(startDate) || !datePattern.test(endDate) || endDate < startDate) {
        return reply.code(400).send({ error: "invalid_period_dates" });
      }
      const id = randomUUID();
      try {
        await database.execute({
          sql: "INSERT INTO accounting_periods(id,start_date,end_date) VALUES(?,?,?)",
          args: [id, startDate, endDate],
        });
      } catch {
        return reply.code(409).send({ error: "period_overlaps_existing_period" });
      }
      await audit(actor.sub, "accounting.period.created", id, { startDate, endDate });
      return reply.code(201).send({ id, startDate, endDate, status: "open" });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/accounting/periods/:id/close",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !manageRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const found = await database.execute({ sql: "SELECT status FROM accounting_periods WHERE id=?", args: [request.params.id] });
      if (!found.rows.length) return reply.code(404).send({ error: "period_not_found" });
      if (String(found.rows[0].status) !== "open") return reply.code(409).send({ error: "period_already_closed" });
      const updated = await database.execute({
        sql: "UPDATE accounting_periods SET status='closed',closed_by=?,closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='open'",
        args: [actor.sub, request.params.id],
      });
      if (updated.rowsAffected !== 1) return reply.code(409).send({ error: "period_close_conflict" });
      await audit(actor.sub, "accounting.period.closed", request.params.id, {});
      return { status: "closed" };
    },
  );

  app.get<{ Querystring: { from?: string; to?: string; limit?: string } }>(
    "/api/accounting/journal",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const from = request.query.from ?? "";
      const to = request.query.to ?? "";
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) return reply.code(400).send({ error: "invalid_date_filter" });
      const limit = Math.min(Math.max(Number(request.query.limit ?? 100) || 100, 1), 500);
      const result = await database.execute({
        sql: `SELECT e.id,e.entry_number,e.entry_date,e.description,e.source_type,e.source_id,e.currency_code,e.status,e.reverses_entry_id,e.posted_at,
          (SELECT COALESCE(SUM(l.debit_minor),0) FROM journal_lines l WHERE l.entry_id=e.id) AS total_debit_minor,
          (SELECT COUNT(*) FROM journal_lines l WHERE l.entry_id=e.id) AS line_count
          FROM journal_entries e
          WHERE (?='' OR e.entry_date>=?) AND (?='' OR e.entry_date<=?)
          ORDER BY e.entry_date DESC,e.entry_number DESC LIMIT ?`,
        args: [from, from, to, to, limit],
      });
      return { items: result.rows };
    },
  );

  app.get<{ Params: { id: string } }>("/api/accounting/journal/:id", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const entry = await database.execute({
      sql: "SELECT id,entry_number,entry_date,period_id,description,source_type,source_id,currency_code,status,reverses_entry_id,created_by,posted_by,posted_at,created_at FROM journal_entries WHERE id=?",
      args: [request.params.id],
    });
    if (!entry.rows.length) return reply.code(404).send({ error: "journal_entry_not_found" });
    const lines = await database.execute({
      sql: `SELECT l.id,l.line_number,l.account_id,a.code AS account_code,a.name_ar,a.name_en,l.debit_minor,l.credit_minor,l.memo
        FROM journal_lines l JOIN accounting_accounts a ON a.id=l.account_id WHERE l.entry_id=? ORDER BY l.line_number`,
      args: [request.params.id],
    });
    return { entry: entry.rows[0], lines: lines.rows };
  });

  app.post<{ Body: JournalBody }>("/api/accounting/journal", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !manageRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const body = request.body ?? {};
    const entryDate = body.entryDate || hospitalDate(env.hospitalTimezone);
    const description = body.description?.trim();
    const currencyCode = body.currencyCode?.trim().toUpperCase();
    if (!datePattern.test(entryDate) || !description || description.length > 500 || !currencyCode || !/^[A-Z]{3}$/.test(currencyCode)) {
      return reply.code(400).send({ error: "invalid_manual_journal" });
    }
    let lines: JournalLineInput[];
    try {
      lines = validateLines(body.lines);
    } catch (error) {
      return fail(reply, app, error, "manual_journal_failed");
    }
    const tx = await database.transaction("write");
    try {
      const entryId = await postJournalEntry(tx, {
        entryDate, description, currencyCode, createdBy: actor.sub, lines,
      });
      await tx.execute({
        sql: "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",
        args: [randomUUID(), actor.sub, "accounting.journal.posted", "journal_entry", entryId, JSON.stringify({ entryDate, lineCount: lines.length })],
      });
      await tx.commit();
      return reply.code(201).send({ id: entryId, status: "posted" });
    } catch (error) {
      await tx.rollback();
      return fail(reply, app, error, "manual_journal_failed");
    }
  });

  app.post<{ Params: { id: string }; Body: { entryDate?: string; description?: string } }>(
    "/api/accounting/journal/:id/reverse",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !manageRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const entryDate = request.body?.entryDate || hospitalDate(env.hospitalTimezone);
      if (!datePattern.test(entryDate)) return reply.code(400).send({ error: "invalid_entry_date" });
      const tx = await database.transaction("write");
      try {
        const reversalId = await reverseJournalEntry(tx, {
          entryId: request.params.id,
          entryDate,
          createdBy: actor.sub,
          description: request.body?.description,
        });
        await tx.execute({
          sql: "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",
          args: [randomUUID(), actor.sub, "accounting.journal.reversed", "journal_entry", request.params.id, JSON.stringify({ reversalId })],
        });
        await tx.commit();
        return reply.code(201).send({ id: reversalId, reversesEntryId: request.params.id, status: "posted" });
      } catch (error) {
        await tx.rollback();
        return fail(reply, app, error, "journal_reversal_failed");
      }
    },
  );

  app.get<{ Querystring: { from?: string; to?: string } }>(
    "/api/reports/trial-balance",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const from = request.query.from ?? "";
      const to = request.query.to ?? "";
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) return reply.code(400).send({ error: "invalid_date_filter" });
      const result = await database.execute({
        sql: `SELECT a.id,a.code,a.name_ar,a.name_en,a.type,
          COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) AS debit_minor,
          COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) AS credit_minor
          FROM accounting_accounts a
          LEFT JOIN journal_lines l ON l.account_id=a.id
          LEFT JOIN journal_entries e ON e.id=l.entry_id AND e.status='posted' AND (?='' OR e.entry_date>=?) AND (?='' OR e.entry_date<=?)
          WHERE a.is_postable=1
          GROUP BY a.id ORDER BY a.code`,
        args: [from, from, to, to],
      });
      const items = result.rows.map(row => ({
        accountId: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en, type: row.type,
        debitMinor: Number(row.debit_minor), creditMinor: Number(row.credit_minor),
        balanceMinor: Number(row.debit_minor) - Number(row.credit_minor),
      })).filter(row => row.debitMinor !== 0 || row.creditMinor !== 0);
      const totals = items.reduce((acc, row) => ({ debitMinor: acc.debitMinor + row.debitMinor, creditMinor: acc.creditMinor + row.creditMinor }), { debitMinor: 0, creditMinor: 0 });
      return { from, to, items, totals };
    },
  );

  app.get<{ Params: { accountId: string }; Querystring: { from?: string; to?: string } }>(
    "/api/reports/ledger/:accountId",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const from = request.query.from ?? "";
      const to = request.query.to ?? "";
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) return reply.code(400).send({ error: "invalid_date_filter" });
      const account = await database.execute({ sql: "SELECT id,code,name_ar,name_en,type FROM accounting_accounts WHERE id=?", args: [request.params.accountId] });
      if (!account.rows.length) return reply.code(404).send({ error: "account_not_found" });
      const result = await database.execute({
        sql: `SELECT e.id AS entry_id,e.entry_number,e.entry_date,e.description,e.source_type,e.source_id,l.debit_minor,l.credit_minor,l.memo,l.line_number
          FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
          WHERE l.account_id=? AND e.status='posted' AND (?='' OR e.entry_date>=?) AND (?='' OR e.entry_date<=?)
          ORDER BY e.entry_date,e.entry_number,l.line_number`,
        args: [request.params.accountId, from, from, to, to],
      });
      let running = 0;
      const items = result.rows.map(row => {
        const debit = Number(row.debit_minor), credit = Number(row.credit_minor);
        running += debit - credit;
        return { entryId: row.entry_id, entryNumber: row.entry_number, entryDate: row.entry_date, description: row.description, sourceType: row.source_type, sourceId: row.source_id, debitMinor: debit, creditMinor: credit, runningBalanceMinor: running, memo: row.memo };
      });
      return { account: account.rows[0], from, to, items, closingBalanceMinor: running };
    },
  );

  app.get<{ Querystring: { from?: string; to?: string } }>(
    "/api/reports/income-statement",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const from = request.query.from ?? "";
      const to = request.query.to ?? "";
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) return reply.code(400).send({ error: "invalid_date_filter" });
      const result = await database.execute({
        sql: `SELECT a.id,a.code,a.name_ar,a.name_en,a.type,
          COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) AS debit_minor,
          COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) AS credit_minor
          FROM accounting_accounts a
          LEFT JOIN journal_lines l ON l.account_id=a.id
          LEFT JOIN journal_entries e ON e.id=l.entry_id AND e.status='posted' AND (?='' OR e.entry_date>=?) AND (?='' OR e.entry_date<=?)
          WHERE a.is_postable=1 AND a.type IN ('revenue','expense')
          GROUP BY a.id ORDER BY a.code`,
        args: [from, from, to, to],
      });
      const revenue = [], expenses = [];
      let revenueTotal = 0, expenseTotal = 0;
      for (const row of result.rows) {
        const debit = Number(row.debit_minor), credit = Number(row.credit_minor);
        if (row.type === "revenue") {
          const amount = credit - debit;
          if (amount !== 0) { revenue.push({ accountId: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en, amountMinor: amount }); revenueTotal += amount; }
        } else {
          const amount = debit - credit;
          if (amount !== 0) { expenses.push({ accountId: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en, amountMinor: amount }); expenseTotal += amount; }
        }
      }
      return { from, to, revenue, expenses, totals: { revenueMinor: revenueTotal, expenseMinor: expenseTotal, profitMinor: revenueTotal - expenseTotal } };
    },
  );

  app.get<{ Querystring: { asOf?: string } }>("/api/reports/balance-sheet", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const asOf = request.query.asOf || hospitalDate(env.hospitalTimezone);
    if (!datePattern.test(asOf)) return reply.code(400).send({ error: "invalid_as_of_date" });
    const result = await database.execute({
      sql: `SELECT a.id,a.code,a.name_ar,a.name_en,a.type,
        COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit_minor ELSE 0 END),0) AS debit_minor,
        COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit_minor ELSE 0 END),0) AS credit_minor
        FROM accounting_accounts a
        LEFT JOIN journal_lines l ON l.account_id=a.id
        LEFT JOIN journal_entries e ON e.id=l.entry_id AND e.status='posted' AND e.entry_date<=?
        WHERE a.is_postable=1 AND a.type IN ('asset','liability','equity')
        GROUP BY a.id ORDER BY a.code`,
      args: [asOf],
    });
    const groups: Record<"asset" | "liability" | "equity", { accountId: unknown; code: unknown; nameAr: unknown; nameEn: unknown; amountMinor: number }[]> = { asset: [], liability: [], equity: [] };
    let assets = 0, liabilities = 0, equity = 0;
    for (const row of result.rows) {
      const debit = Number(row.debit_minor), credit = Number(row.credit_minor);
      const amount = row.type === "asset" ? debit - credit : credit - debit;
      if (amount === 0) continue;
      groups[row.type as keyof typeof groups].push({ accountId: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en, amountMinor: amount });
      if (row.type === "asset") assets += amount;
      else if (row.type === "liability") liabilities += amount;
      else equity += amount;
    }
    const income = await database.execute({
      sql: `SELECT
        COALESCE(SUM(CASE WHEN a.type='revenue' THEN l.credit_minor-l.debit_minor ELSE 0 END),0) AS revenue_minor,
        COALESCE(SUM(CASE WHEN a.type='expense' THEN l.debit_minor-l.credit_minor ELSE 0 END),0) AS expense_minor
        FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounting_accounts a ON a.id=l.account_id
        WHERE e.status='posted' AND e.entry_date<=? AND a.type IN ('revenue','expense')`,
      args: [asOf],
    });
    const profitMinor = Number(income.rows[0]?.revenue_minor ?? 0) - Number(income.rows[0]?.expense_minor ?? 0);
    return {
      asOf, groups,
      totals: { assetsMinor: assets, liabilitiesMinor: liabilities, equityMinor: equity, currentResultMinor: profitMinor, liabilitiesAndEquityMinor: liabilities + equity + profitMinor },
    };
  });
}
