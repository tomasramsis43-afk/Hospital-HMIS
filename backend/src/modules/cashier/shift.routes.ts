import type { FastifyInstance, FastifyReply } from "fastify";
import type { Transaction } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { database } from "../../infrastructure/database/client.js";
import { requireAuth } from "../auth/auth.routes.js";
import { env } from "../../config/env.js";
import { hospitalDate } from "../../shared/hospital-time.js";
import { postShiftExpense } from "../accounting/accounting.service.js";

type Actor = { sub?: string; role?: string };
type ShiftRow = {
  id: string;
  cashier_user_id: string;
  currency_code: string;
  opening_float_minor: number;
  status: string;
  opened_at: string;
  closed_at: string | null;
  counted_cash_minor: number | null;
  expected_cash_minor: number | null;
  variance_minor: number | null;
  approved_by: string | null;
  approved_at: string | null;
  note: string | null;
};

const cashierRoles = ["system_admin", "cashier"];
const viewRoles = ["system_admin", "cashier", "finance", "auditor", "medical_director"];

function actorOf(request: { user: unknown }): Actor {
  return request.user as Actor;
}

function audit(actorId: string, action: string, shiftId: string, metadata: Record<string, unknown>): Promise<unknown> {
  return database.execute({
    sql: "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",
    args: [randomUUID(), actorId, action, "cashier_shift", shiftId, JSON.stringify(metadata)],
  });
}

async function shiftTotals(tx: Transaction | typeof database, shift: ShiftRow) {
  const result = await tx.execute({
    sql: `SELECT
      COALESCE((SELECT SUM(amount_minor) FROM payments WHERE cashier_shift_id=? AND method='cash'),0) AS cash_collected_minor,
      COALESCE((SELECT SUM(amount_minor) FROM payments WHERE cashier_shift_id=? AND method<>'cash'),0) AS non_cash_collected_minor,
      COALESCE((SELECT SUM(amount_minor) FROM refund_payments WHERE cashier_shift_id=? AND method='cash'),0) AS cash_refunded_minor,
      COALESCE((SELECT SUM(amount_minor) FROM refund_payments WHERE cashier_shift_id=? AND method<>'cash'),0) AS non_cash_refunded_minor,
      COALESCE((SELECT SUM(amount_minor) FROM cashier_shift_expenses WHERE shift_id=?),0) AS expenses_minor,
      COALESCE((SELECT SUM(original_amount_minor) FROM doctor_waivers WHERE cashier_shift_id=? AND status='executed' AND payout_method='cash'),0) AS waiver_cash_returned_minor,
      (SELECT COUNT(*) FROM payments WHERE cashier_shift_id=?) AS payment_count,
      (SELECT COUNT(*) FROM refund_payments WHERE cashier_shift_id=?) AS refund_count`,
    args: [shift.id, shift.id, shift.id, shift.id, shift.id, shift.id, shift.id, shift.id],
  });
  const row = result.rows[0];
  const cashCollected = Number(row?.cash_collected_minor ?? 0);
  const cashRefunded = Number(row?.cash_refunded_minor ?? 0);
  const expenses = Number(row?.expenses_minor ?? 0);
  const waiverCashReturned = Number(row?.waiver_cash_returned_minor ?? 0);
  const expected = Number(shift.opening_float_minor) + cashCollected - cashRefunded - expenses - waiverCashReturned;
  return {
    cashCollectedMinor: cashCollected,
    nonCashCollectedMinor: Number(row?.non_cash_collected_minor ?? 0),
    cashRefundedMinor: cashRefunded,
    nonCashRefundedMinor: Number(row?.non_cash_refunded_minor ?? 0),
    expensesMinor: expenses,
    waiverCashReturnedMinor: waiverCashReturned,
    paymentCount: Number(row?.payment_count ?? 0),
    refundCount: Number(row?.refund_count ?? 0),
    expectedCashMinor: expected,
  };
}

async function loadShift(id: string): Promise<ShiftRow | null> {
  const result = await database.execute({
    sql: `SELECT id,cashier_user_id,currency_code,opening_float_minor,status,opened_at,closed_at,counted_cash_minor,expected_cash_minor,variance_minor,approved_by,approved_at,note
      FROM cashier_shifts WHERE id=?`,
    args: [id],
  });
  return result.rows.length ? (result.rows[0] as unknown as ShiftRow) : null;
}

export async function registerCashierShiftRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/cashier/shifts/current", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const result = await database.execute({
      sql: `SELECT id,cashier_user_id,currency_code,opening_float_minor,status,opened_at,closed_at,counted_cash_minor,expected_cash_minor,variance_minor,approved_by,approved_at,note
        FROM cashier_shifts WHERE cashier_user_id=? AND status='open' LIMIT 1`,
      args: [actor.sub],
    });
    if (!result.rows.length) return { shift: null };
    const shift = result.rows[0] as unknown as ShiftRow;
    const totals = await shiftTotals(database, shift);
    return { shift, totals };
  });

  app.post<{ Body: { openingFloatMinor?: number; currencyCode?: string } }>(
    "/api/cashier/shifts/open",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !cashierRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const { openingFloatMinor, currencyCode } = request.body ?? {};
      if (!Number.isSafeInteger(openingFloatMinor) || (openingFloatMinor ?? -1) < 0 || !/^[A-Z]{3}$/.test(currencyCode ?? "")) {
        return reply.code(400).send({ error: "invalid_shift_open" });
      }
      const existing = await database.execute({
        sql: "SELECT id FROM cashier_shifts WHERE cashier_user_id=? AND status='open'",
        args: [actor.sub],
      });
      if (existing.rows.length) return reply.code(409).send({ error: "open_shift_already_exists" });
      const id = randomUUID();
      try {
        await database.execute({
          sql: "INSERT INTO cashier_shifts(id,cashier_user_id,currency_code,opening_float_minor) VALUES(?,?,?,?)",
          args: [id, actor.sub, currencyCode!, openingFloatMinor!],
        });
      } catch {
        return reply.code(409).send({ error: "open_shift_already_exists" });
      }
      await audit(actor.sub, "cashier_shift.opened", id, { openingFloatMinor, currencyCode });
      return reply.code(201).send({ id, status: "open", openingFloatMinor, currencyCode });
    },
  );

  app.get<{ Querystring: { from?: string; to?: string; scope?: string } }>(
    "/api/cashier/shifts",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const from = request.query.from ?? "";
      const to = request.query.to ?? "";
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) return reply.code(400).send({ error: "invalid_date_filter" });
      const all = ["system_admin", "finance", "auditor", "medical_director"].includes(actor.role ?? "");
      const result = await database.execute({
        sql: `SELECT s.id,s.cashier_user_id,u.display_name AS cashier_name,s.currency_code,s.opening_float_minor,s.status,s.opened_at,s.closed_at,
          s.counted_cash_minor,s.expected_cash_minor,s.variance_minor,s.approved_by,s.approved_at,s.note
          FROM cashier_shifts s JOIN users u ON u.id=s.cashier_user_id
          WHERE (?=1 OR s.cashier_user_id=?)
            AND (?='' OR date(s.opened_at)>=?) AND (?='' OR date(s.opened_at)<=?)
          ORDER BY s.opened_at DESC LIMIT 300`,
        args: [all ? 1 : 0, actor.sub, from, from, to, to],
      });
      return { items: result.rows };
    },
  );

  app.get<{ Params: { id: string } }>("/api/cashier/shifts/:id", { preHandler: requireAuth }, async (request, reply) => {
    const actor = actorOf(request);
    if (!actor.sub || !viewRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
    const shift = await loadShift(request.params.id);
    if (!shift) return reply.code(404).send({ error: "shift_not_found" });
    if (shift.cashier_user_id !== actor.sub && !["system_admin", "finance", "auditor", "medical_director"].includes(actor.role ?? "")) {
      return reply.code(403).send({ error: "forbidden" });
    }
    const [totals, expenses, payments, refunds, waivers] = await Promise.all([
      shiftTotals(database, shift),
      database.execute({ sql: "SELECT id,amount_minor,reason,authorized_by,created_at FROM cashier_shift_expenses WHERE shift_id=? ORDER BY created_at", args: [shift.id] }),
      database.execute({
        sql: `SELECT p.payment_number,p.amount_minor,p.currency_code,p.method,p.collected_at,i.invoice_number,pt.mrn,pt.full_name
          FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN visits v ON v.id=i.visit_id JOIN patients pt ON pt.id=v.patient_id
          WHERE p.cashier_shift_id=? ORDER BY p.collected_at`,
        args: [shift.id],
      }),
      database.execute({
        sql: `SELECT rp.id,rp.amount_minor,rp.method,rp.refunded_at,rr.invoice_id,rr.reason
          FROM refund_payments rp JOIN refund_requests rr ON rr.id=rp.refund_request_id
          WHERE rp.cashier_shift_id=? ORDER BY rp.refunded_at`,
        args: [shift.id],
      }),
      database.execute({
        sql: `SELECT id,waived_minor,hospital_share_minor,original_amount_minor,currency_code,status,payout_method,executed_at
          FROM doctor_waivers WHERE cashier_shift_id=? ORDER BY executed_at`,
        args: [shift.id],
      }),
    ]);
    return { shift, totals, expenses: expenses.rows, payments: payments.rows, refunds: refunds.rows, waivers: waivers.rows };
  });

  app.post<{ Params: { id: string }; Body: { amountMinor?: number; reason?: string } }>(
    "/api/cashier/shifts/:id/expenses",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !cashierRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const shift = await loadShift(request.params.id);
      if (!shift) return reply.code(404).send({ error: "shift_not_found" });
      if (shift.cashier_user_id !== actor.sub) return reply.code(403).send({ error: "not_your_shift" });
      if (shift.status !== "open") return reply.code(409).send({ error: "shift_not_open" });
      const { amountMinor, reason } = request.body ?? {};
      if (!Number.isSafeInteger(amountMinor) || (amountMinor ?? 0) <= 0 || !reason?.trim() || reason.trim().length < 3 || reason.trim().length > 500) {
        return reply.code(400).send({ error: "invalid_shift_expense" });
      }
      const tx = await database.transaction("write");
      try {
        const id = randomUUID();
        await tx.execute({
          sql: "INSERT INTO cashier_shift_expenses(id,shift_id,amount_minor,reason,authorized_by) VALUES(?,?,?,?,?)",
          args: [id, shift.id, amountMinor!, reason.trim(), actor.sub],
        });
        await postShiftExpense(tx, {
          expenseId: id,
          amountMinor: amountMinor!,
          currencyCode: shift.currency_code,
          entryDate: hospitalDate(env.hospitalTimezone),
          createdBy: actor.sub,
        });
        await tx.execute({
          sql: "INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)",
          args: [randomUUID(), actor.sub, "cashier_shift.expense_recorded", "cashier_shift", shift.id, JSON.stringify({ expenseId: id, amountMinor, reason: reason.trim() })],
        });
        await tx.commit();
        return reply.code(201).send({ id, amountMinor, reason: reason.trim() });
      } catch (error) {
        await tx.rollback();
        app.log.error({ err: error }, "Shift expense failed");
        if (error instanceof RangeError) return reply.code(400).send({ error: error.message });
        return reply.code(409).send({ error: "shift_expense_failed" });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { countedCashMinor?: number; note?: string } }>(
    "/api/cashier/shifts/:id/close",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !cashierRoles.includes(actor.role ?? "")) return reply.code(403).send({ error: "forbidden" });
      const shift = await loadShift(request.params.id);
      if (!shift) return reply.code(404).send({ error: "shift_not_found" });
      if (shift.cashier_user_id !== actor.sub) return reply.code(403).send({ error: "not_your_shift" });
      if (shift.status !== "open") return reply.code(409).send({ error: "shift_not_open" });
      const { countedCashMinor, note } = request.body ?? {};
      if (!Number.isSafeInteger(countedCashMinor) || (countedCashMinor ?? -1) < 0 || (note && note.length > 1000)) {
        return reply.code(400).send({ error: "invalid_shift_close" });
      }
      const totals = await shiftTotals(database, shift);
      if (totals.expectedCashMinor < 0) return reply.code(409).send({ error: "expected_cash_negative", expectedCashMinor: totals.expectedCashMinor });
      const variance = countedCashMinor! - totals.expectedCashMinor;
      const updated = await database.execute({
        sql: `UPDATE cashier_shifts
          SET status='closed',closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),closed_by=?,counted_cash_minor=?,expected_cash_minor=?,variance_minor=?,note=?
          WHERE id=? AND status='open'`,
        args: [actor.sub, countedCashMinor!, totals.expectedCashMinor, variance, note?.trim() || null, shift.id],
      });
      if (updated.rowsAffected !== 1) return reply.code(409).send({ error: "shift_close_conflict" });
      await audit(actor.sub, "cashier_shift.closed", shift.id, {
        countedCashMinor, expectedCashMinor: totals.expectedCashMinor, varianceMinor: variance, totals,
      });
      return {
        id: shift.id, status: "closed", openingFloatMinor: Number(shift.opening_float_minor),
        expectedCashMinor: totals.expectedCashMinor, countedCashMinor, varianceMinor: variance, totals,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: { note?: string } }>(
    "/api/cashier/shifts/:id/approve",
    { preHandler: requireAuth },
    async (request, reply) => {
      const actor = actorOf(request);
      if (!actor.sub || !["system_admin", "finance", "medical_director"].includes(actor.role ?? "")) {
        return reply.code(403).send({ error: "finance_approval_required" });
      }
      const shift = await loadShift(request.params.id);
      if (!shift) return reply.code(404).send({ error: "shift_not_found" });
      if (shift.status !== "closed") return reply.code(409).send({ error: "shift_not_closed" });
      if (shift.approved_by) return reply.code(409).send({ error: "shift_already_approved" });
      if (shift.cashier_user_id === actor.sub) return reply.code(409).send({ error: "independent_approval_required" });
      const updated = await database.execute({
        sql: "UPDATE cashier_shifts SET approved_by=?,approved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='closed' AND approved_by IS NULL",
        args: [actor.sub, shift.id],
      });
      if (updated.rowsAffected !== 1) return reply.code(409).send({ error: "shift_approval_conflict" });
      await audit(actor.sub, "cashier_shift.approved", shift.id, { note: request.body?.note?.trim() || null });
      return { id: shift.id, status: "approved" };
    },
  );
}
