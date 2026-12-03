-- Accounting core: chart of accounts, fiscal periods, and a balanced, immutable double-entry journal.
-- Additive only. Amounts are integer minor units. Posted entries can never be edited or deleted; they are corrected by reversal.
-- Automatic posting from cashier, refunds, waivers, pharmacy, procurement and payroll is NOT part of this migration.

CREATE TABLE IF NOT EXISTS accounting_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 1 AND 20),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  parent_id TEXT REFERENCES accounting_accounts(id),
  is_postable INTEGER NOT NULL DEFAULT 1 CHECK (is_postable IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_accounting_accounts_parent ON accounting_accounts(parent_id);

CREATE TRIGGER IF NOT EXISTS accounting_accounts_no_delete
BEFORE DELETE ON accounting_accounts BEGIN SELECT RAISE(ABORT,'accounts cannot be deleted; deactivate instead'); END;
CREATE TRIGGER IF NOT EXISTS accounting_accounts_type_locked
BEFORE UPDATE OF type,code ON accounting_accounts
WHEN (NEW.type IS NOT OLD.type OR NEW.code IS NOT OLD.code) AND EXISTS (SELECT 1 FROM journal_lines WHERE account_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'account code and type are locked once the account has postings'); END;

CREATE TABLE IF NOT EXISTS accounting_periods (
  id TEXT PRIMARY KEY NOT NULL,
  start_date TEXT NOT NULL CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  end_date TEXT NOT NULL CHECK (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (end_date >= start_date),
  CHECK ((status='open' AND closed_at IS NULL AND closed_by IS NULL) OR (status='closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL))
);
CREATE TRIGGER IF NOT EXISTS accounting_periods_no_overlap
BEFORE INSERT ON accounting_periods
WHEN EXISTS (SELECT 1 FROM accounting_periods WHERE NEW.start_date <= end_date AND NEW.end_date >= start_date)
BEGIN SELECT RAISE(ABORT,'accounting periods cannot overlap'); END;
CREATE TRIGGER IF NOT EXISTS accounting_periods_closed_locked
BEFORE UPDATE ON accounting_periods WHEN OLD.status='closed'
BEGIN SELECT RAISE(ABORT,'closed accounting periods cannot be modified'); END;
CREATE TRIGGER IF NOT EXISTS accounting_periods_no_delete
BEFORE DELETE ON accounting_periods BEGIN SELECT RAISE(ABORT,'accounting periods cannot be deleted'); END;

CREATE TABLE IF NOT EXISTS journal_entry_counter (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
INSERT OR IGNORE INTO journal_entry_counter(id,last_number) VALUES (1,0);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY NOT NULL,
  entry_number INTEGER NOT NULL UNIQUE,
  entry_date TEXT NOT NULL CHECK (entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  period_id TEXT NOT NULL REFERENCES accounting_periods(id),
  description TEXT NOT NULL CHECK (length(trim(description)) > 0),
  source_type TEXT,
  source_id TEXT,
  currency_code TEXT NOT NULL CHECK (length(currency_code)=3),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','reversed')),
  reverses_entry_id TEXT REFERENCES journal_entries(id),
  created_by TEXT NOT NULL,
  posted_by TEXT,
  posted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((source_type IS NULL AND source_id IS NULL) OR (source_type IS NOT NULL AND source_id IS NOT NULL)),
  CHECK ((status='draft' AND posted_at IS NULL AND posted_by IS NULL) OR (status<>'draft' AND posted_at IS NOT NULL AND posted_by IS NOT NULL))
);
-- One automatic entry per business event: prevents double posting.
CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_entries_source ON journal_entries(source_type,source_id) WHERE source_type IS NOT NULL;
-- An entry can be reversed at most once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_entries_reverses ON journal_entries(reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_period_date ON journal_entries(period_id,entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id TEXT PRIMARY KEY NOT NULL,
  entry_id TEXT NOT NULL REFERENCES journal_entries(id),
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  account_id TEXT NOT NULL REFERENCES accounting_accounts(id),
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  memo TEXT,
  UNIQUE(entry_id,line_number),
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id,entry_id);

CREATE TRIGGER IF NOT EXISTS journal_lines_draft_only_insert
BEFORE INSERT ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=NEW.entry_id) IS NOT 'draft'
BEGIN SELECT RAISE(ABORT,'lines can only be added to draft journal entries'); END;
CREATE TRIGGER IF NOT EXISTS journal_lines_draft_only_update
BEFORE UPDATE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=OLD.entry_id) IS NOT 'draft'
BEGIN SELECT RAISE(ABORT,'posted journal lines are immutable'); END;
CREATE TRIGGER IF NOT EXISTS journal_lines_draft_only_delete
BEFORE DELETE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=OLD.entry_id) IS NOT 'draft'
BEGIN SELECT RAISE(ABORT,'posted journal lines are immutable'); END;

CREATE TRIGGER IF NOT EXISTS journal_entries_post_checks
BEFORE UPDATE OF status ON journal_entries
WHEN OLD.status='draft' AND NEW.status='posted'
BEGIN
  SELECT RAISE(ABORT,'journal entry needs at least two lines')
    WHERE (SELECT COUNT(*) FROM journal_lines WHERE entry_id=NEW.id) < 2;
  SELECT RAISE(ABORT,'journal entry is not balanced')
    WHERE (SELECT COALESCE(SUM(debit_minor),0) FROM journal_lines WHERE entry_id=NEW.id)
       <> (SELECT COALESCE(SUM(credit_minor),0) FROM journal_lines WHERE entry_id=NEW.id);
  SELECT RAISE(ABORT,'journal entry uses an inactive or non-postable account')
    WHERE EXISTS (SELECT 1 FROM journal_lines l JOIN accounting_accounts a ON a.id=l.account_id
                  WHERE l.entry_id=NEW.id AND (a.is_postable=0 OR a.is_active=0));
  SELECT RAISE(ABORT,'accounting period is closed or does not contain the entry date')
    WHERE NOT EXISTS (SELECT 1 FROM accounting_periods p WHERE p.id=NEW.period_id AND p.status='open'
                      AND NEW.entry_date BETWEEN p.start_date AND p.end_date);
END;

-- Posted entries are frozen. The only allowed change is posted -> reversed, touching nothing else.
CREATE TRIGGER IF NOT EXISTS journal_entries_immutable
BEFORE UPDATE ON journal_entries
WHEN OLD.status <> 'draft' AND NOT (
  OLD.status='posted' AND NEW.status='reversed'
  AND NEW.id IS OLD.id AND NEW.entry_number IS OLD.entry_number AND NEW.entry_date IS OLD.entry_date
  AND NEW.period_id IS OLD.period_id AND NEW.description IS OLD.description AND NEW.source_type IS OLD.source_type
  AND NEW.source_id IS OLD.source_id AND NEW.currency_code IS OLD.currency_code AND NEW.reverses_entry_id IS OLD.reverses_entry_id
  AND NEW.created_by IS OLD.created_by AND NEW.posted_by IS OLD.posted_by AND NEW.posted_at IS OLD.posted_at)
BEGIN SELECT RAISE(ABORT,'posted journal entries are immutable; post a reversal instead'); END;
CREATE TRIGGER IF NOT EXISTS journal_entries_no_delete_posted
BEFORE DELETE ON journal_entries WHEN OLD.status <> 'draft'
BEGIN SELECT RAISE(ABORT,'posted journal entries cannot be deleted'); END;

-- Seed chart of accounts (group accounts are not postable). Names follow the hospital requirements document.
INSERT OR IGNORE INTO accounting_accounts(id,code,name_ar,name_en,type,parent_id,is_postable) VALUES
('acc-1000','1000','الأصول','Assets','asset',NULL,0),
('acc-2000','2000','الخصوم','Liabilities','liability',NULL,0),
('acc-3000','3000','حقوق الملكية','Equity','equity',NULL,0),
('acc-4000','4000','الإيرادات','Revenue','revenue',NULL,0),
('acc-5000','5000','المصروفات','Expenses','expense',NULL,0),
('acc-1110','1110','النقدية في الخزنة','Cash on hand','asset','acc-1000',1),
('acc-1120','1120','البنوك','Banks','asset','acc-1000',1),
('acc-1130','1130','العملاء','Patient receivables','asset','acc-1000',1),
('acc-1140','1140','شركات التأمين المدينة','Insurance receivables','asset','acc-1000',1),
('acc-1150','1150','مخزون المستلزمات الطبية','Medical supplies inventory','asset','acc-1000',1),
('acc-1155','1155','مخزون الأدوية','Pharmacy inventory','asset','acc-1000',1),
('acc-1160','1160','العهد','Custodies','asset','acc-1000',1),
('acc-1210','1210','الأصول الثابتة','Fixed assets','asset','acc-1000',1),
('acc-2110','2110','الموردون','Suppliers','liability','acc-2000',1),
('acc-2120','2120','القروض','Loans','liability','acc-2000',1),
('acc-2130','2130','مستحقات للغير','Accrued liabilities','liability','acc-2000',1),
('acc-2140','2140','مستحقات الأطباء','Doctor dues','liability','acc-2000',1),
('acc-2190','2190','التزامات أخرى','Other liabilities','liability','acc-2000',1),
('acc-3100','3100','رأس المال','Capital','equity','acc-3000',1),
('acc-3200','3200','الأرباح المرحلة','Retained earnings','equity','acc-3000',1),
('acc-4110','4110','إيرادات الكشف','Consultation revenue','revenue','acc-4000',1),
('acc-4120','4120','إيرادات الإجراءات','Procedure revenue','revenue','acc-4000',1),
('acc-4130','4130','إيرادات المعمل','Laboratory revenue','revenue','acc-4000',1),
('acc-4140','4140','إيرادات الأشعة','Radiology revenue','revenue','acc-4000',1),
('acc-4150','4150','إيرادات الصيدلية','Pharmacy revenue','revenue','acc-4000',1),
('acc-4160','4160','إيرادات التنويم','Inpatient revenue','revenue','acc-4000',1),
('acc-4190','4190','إيرادات أخرى','Other revenue','revenue','acc-4000',1),
('acc-5100','5100','تكلفة الخدمات','Cost of services','expense','acc-5000',1),
('acc-5200','5200','الرواتب','Salaries','expense','acc-5000',1),
('acc-5300','5300','مصروفات التشغيل','Operating expenses','expense','acc-5000',1),
('acc-5400','5400','الصيانة','Maintenance','expense','acc-5000',1),
('acc-5500','5500','الإيجارات','Rent','expense','acc-5000',1),
('acc-5600','5600','التسويق','Marketing','expense','acc-5000',1),
('acc-5700','5700','المصروفات الإدارية','Administrative expenses','expense','acc-5000',1),
('acc-5900','5900','مصروفات أخرى','Other expenses','expense','acc-5000',1);
