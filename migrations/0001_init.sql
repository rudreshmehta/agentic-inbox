-- Stage 1 control data in D1 (database: mail-control). Every table carries tenant_id for Stage 2.

-- Metadata mirror of every stored inbound and every sent outbound message.
CREATE TABLE messages (
	tenant_id   TEXT NOT NULL DEFAULT 'default',
	mailbox_id  TEXT NOT NULL,
	email_id    TEXT NOT NULL,          -- id of the row in the mailbox Durable Object
	direction   TEXT NOT NULL CHECK (direction IN ('in', 'out')),
	r2_key      TEXT,                   -- inbound raw message in R2 (system of record)
	resend_id   TEXT UNIQUE,            -- outbound: Resend email id (webhook data.email_id)
	message_id  TEXT,                   -- RFC Message-ID (outbound: filled by the email.sent webhook)
	status      TEXT NOT NULL,          -- in: stored | out: queued, sent, delivered, delayed, bounced, complained, failed
	subject     TEXT,
	counterpart TEXT,                   -- sender (in) or recipients (out)
	created_at  TEXT NOT NULL,
	PRIMARY KEY (tenant_id, mailbox_id, email_id)
);
CREATE INDEX idx_messages_created ON messages (created_at);

-- Addresses we must not mail again (hard bounces, complaints; later: unsubscribes).
CREATE TABLE suppression (
	tenant_id  TEXT NOT NULL DEFAULT 'default',
	email      TEXT NOT NULL,
	reason     TEXT NOT NULL,           -- hard_bounce | complaint | unsubscribe
	source     TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (tenant_id, email)
);

-- Svix delivers at least once; remember ids we have processed.
CREATE TABLE webhook_events (
	svix_id     TEXT PRIMARY KEY,
	type        TEXT NOT NULL,
	received_at TEXT NOT NULL
);

-- Daily counters (UTC day, matches the free-tier reset): estimated Workers AI units and
-- auto-drafts per sender.
CREATE TABLE usage_counters (
	tenant_id TEXT NOT NULL DEFAULT 'default',
	day       TEXT NOT NULL,            -- YYYY-MM-DD (UTC)
	counter   TEXT NOT NULL,            -- 'ai_units' | 'auto_draft:<sender>'
	value     INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (tenant_id, day, counter)
);
