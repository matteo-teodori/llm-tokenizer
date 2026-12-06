/**
 * The usage history: one SQLite database, through `node:sqlite`, owned by the
 * usage worker.
 *
 * It is the only long-term copy of the history: Claude Code deletes its own
 * session records after `cleanupPeriodDays` (30 by default), so nothing here
 * may be treated as a cache that can be thrown away and rebuilt. Hence
 * forward-only migrations, with a backup before each that builds a table
 * anew, a read-only mode for a database a newer version created, and, for a
 * corrupt file, a new history started beside it, which is left as it is
 * rather than deleted.
 *
 * Measured, on the stand-in schema: a full import of about 4 GB of records in
 * 6.49 s on the engines floor's runtime, a day-by-model GROUP BY in 65 ms. On
 * this schema, one heavy user's transcripts, 229,367 requests in 3,880 files,
 * make an 82.9 MB history: 379 bytes a request, where schema 2, which kept
 * each request's transcript path in full, took 771.
 *
 * Only the API of Node 22.19, the floor's runtime, is used: no `limits`,
 * `serialize`, `createTagStore`, `enableDefensive` or `setAuthorizer`.
 */

import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { numberAccounts, type AccountNumber } from './accounts';
import { BUCKET_MS } from './aggregate';
import { backupsBeside, copiesBeside, currentHistory, linkWhole, ownFiles, removeQuietly } from './historyFiles';
import { isComplete } from './provenance';
import { PARSER_VERSION } from './lines';
import { UNRECORDED_MODEL } from './modelIds';
import { OWNERS_SINCE } from './transcripts';
import type {
    BucketSums,
    Compaction,
    LimitHit,
    OwnerChange,
    OwnerSpan,
    PromptSize,
    SessionOwner,
    SessionSighting,
    StoreCoverage,
    TranscriptKind,
    UsageProvider,
    UsageRequest,
} from './types';

/** `PRAGMA user_version` of the schema this code writes. */
export const SCHEMA_VERSION = 6;

/** How old a lease's heartbeat must be before another window may take it. */
export const LEASE_TAKEOVER_MS = 20_000;

type Sqlite = typeof import('node:sqlite');

/** SQLite's primary result codes this module tells apart. */
const SQLITE_BUSY = 5;
const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/**
 * `node:sqlite`, or undefined when this runtime has no binding for it.
 *
 * Required here, never at the top level of a bundle: esbuild leaves it
 * external, and a host without it would fail to load the whole worker.
 */
export function loadSqlite(): Sqlite | undefined {
    installSqliteWarningFilter();
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('node:sqlite') as Sqlite;
    } catch {
        return undefined;
    }
}

let filtering = false;

/**
 * Drop the ExperimentalWarning that `node:sqlite` emits on Node 22, once per
 * worker, and nothing else: on the floor's runtime three sequential workers
 * printed it three times.
 */
export function installSqliteWarningFilter(): void {
    if (filtering) {
        return;
    }
    filtering = true;
    const emit = process.emitWarning.bind(process) as (...args: unknown[]) => void;
    process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
        const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
        const name = warning instanceof Error ? warning.name : type;
        const text = warning instanceof Error ? warning.message : String(warning);
        if (name === 'ExperimentalWarning' && /sqlite/i.test(text)) {
            return;
        }
        emit(warning, ...rest);
    });
}

/**
 * What opening the history gave. `corrupt`: the file is not a database, or
 * fails its check; it is left as it is, for the caller to start another
 * history beside it (historyFiles.ts says why it is never renamed).
 */
export type OpenResult =
    | { status: 'ready'; store: UsageStore; journal: 'wal' | 'delete' }
    | { status: 'read-only'; store: UsageStore; reason: 'newer-schema'; schema: number }
    | { status: 'corrupt' }
    | { status: 'failed'; category: 'busy' | 'io' | 'unknown' };

export interface OpenOptions {
    /** The wall clock, for lease heartbeats shared between windows. */
    now?: () => number;
    /** Attempts at opening and initialising before giving up on SQLITE_BUSY. */
    attempts?: number;
    /** Treat the file as being on a network filesystem (tests). */
    forceRollbackJournal?: boolean;
    /** Whether a lease holder's process still runs (tests). */
    isAlive?: (pid: number) => boolean;
    /** How long a statement waits on another window's lock, in ms; tests shorten it. */
    busyTimeoutMs?: number;
}

/** A file's checkpoint: how far it has been read, and what it was. */
export interface FileCheckpoint {
    provider: UsageProvider;
    path: string;
    root: string;
    kind: TranscriptKind;
    sessionId: string | null;
    runId: string | null;
    agentId: string | null;
    projectDir: string;
    /** Decimal text: an NTFS file id passes 2^53 (see `FileState`). */
    dev: string | null;
    ino: string | null;
    size: number;
    mtimeMs: number;
    /** The byte after the last newline read. */
    offset: number;
    /** A hash of the 64 bytes before `offset`, to notice a rewritten file. */
    tailHash: string | null;
    parserVersion: number;
    oversizeLines: number;
    malformedLines: number;
    newestVersion: string | null;
    /** The reader's own state at the checkpoint, where it keeps one (see `ReadCheckpoint`). */
    readerState: string | null;
}

/** A session as stored: what the imports saw of it, merged, with the accounts it was signed in to. */
export interface StoredSession extends SessionSighting {
    provider: UsageProvider;
    owners: OwnerSpan[];
    /**
     * When it first reached a usage limit its transcript records no owner
     * before, a report giving those by their time: whenever dated, as the
     * numbering takes them.
     */
    unownedHitTs: number | null;
    /** Its limits before the report's end, by the owner each records, null for none: when first and last. */
    limitSpans: { owner: SessionOwner | null; firstTs: number; lastTs: number }[];
    /**
     * Made with more than one account (see `switchedSessions`): its requests
     * and limits before the report's end, when first and last, by the owner
     * each records, and those that record none by the change of owner in
     * force at their time (null, as a report gives them the owner then).
     * Empty for any other session.
     */
    uses: { owner: SessionOwner | null; firstTs: number; lastTs: number }[];
}

/**
 * A Claude account's name, as Claude Code's configuration gives it: its
 * email, and the name of the organization, where it gives them.
 */
export interface AccountName extends SessionOwner {
    email: string | null;
    organizationName: string | null;
}

/** What `latestMainRequest` returns: when, on which model, and the three input counters. */
/** An account an agent's rows record, or none: in how many sessions, and when first and last (see `UsageStore.accountUses`). */
export interface AccountUse {
    owner: SessionOwner | null;
    sessions: number;
    firstTs: number;
    lastTs: number;
}

export interface LatestRequest {
    timestamp: number;
    model: string;
    /**
     * The variant (`1m`) the session's latest record that names one gives,
     * on this model: few records carry it, and the latest often does not.
     */
    variant: string | null;
    input: number | null;
    cacheCreation: number | null;
    cacheRead: number | null;
    /**
     * The largest context the session's main conversation held on this
     * model: a request's, or a compaction's size before.
     */
    largestContext?: number;
}

/**
 * A large file's read in progress, and how often reading it never finished.
 * Kept apart from its checkpoint, which only a finished read writes.
 */
export interface ReadGuard {
    provider: UsageProvider;
    path: string;
    inProgress: boolean;
    crashCount: number;
    /** Wall-clock milliseconds of the last crash counted. */
    lastCrash: number | null;
}

const SCHEMA = `
CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) STRICT;

CREATE TABLE files (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    path TEXT NOT NULL,
    root TEXT NOT NULL,
    kind TEXT NOT NULL,
    session_id TEXT,
    run_id TEXT,
    agent_id TEXT,
    project_dir TEXT NOT NULL,
    dev TEXT,
    ino TEXT,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    tail_hash TEXT,
    parser_version INTEGER NOT NULL,
    oversize_lines INTEGER NOT NULL DEFAULT 0,
    malformed_lines INTEGER NOT NULL DEFAULT 0,
    newest_version TEXT,
    PRIMARY KEY (provider, path)
) STRICT;

CREATE TABLE read_guards (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    path TEXT NOT NULL,
    in_progress INTEGER NOT NULL,
    crash_count INTEGER NOT NULL,
    last_crash INTEGER,
    PRIMARY KEY (provider, path)
) STRICT;

CREATE TABLE requests (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    message_id TEXT NOT NULL,
    parser_version INTEGER NOT NULL,
    file TEXT NOT NULL,
    byte_offset INTEGER NOT NULL,
    is_main INTEGER NOT NULL,
    complete INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    variant TEXT,
    input INTEGER,
    cache_creation INTEGER,
    cache_read INTEGER,
    output INTEGER,
    cache_5m INTEGER,
    cache_1h INTEGER,
    thinking INTEGER,
    effort TEXT,
    web_search INTEGER,
    web_fetch INTEGER,
    request_id TEXT,
    claude_code_version TEXT,
    agent_id TEXT,
    run_id TEXT,
    PRIMARY KEY (provider, message_id)
) STRICT;
CREATE INDEX requests_ts ON requests (ts);
CREATE INDEX requests_session ON requests (session_id);
CREATE INDEX requests_request_id ON requests (request_id);
CREATE INDEX requests_file ON requests (file);

CREATE TABLE sessions (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    session_id TEXT NOT NULL,
    root TEXT NOT NULL,
    cwd TEXT,
    cwd_ts INTEGER,
    project_dir TEXT NOT NULL,
    first_ts INTEGER,
    last_ts INTEGER,
    PRIMARY KEY (provider, session_id)
) STRICT;

CREATE TABLE compactions (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    uuid TEXT NOT NULL,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ts INTEGER NOT NULL,
    trigger TEXT,
    pre_tokens INTEGER,
    post_tokens INTEGER,
    PRIMARY KEY (provider, uuid)
) STRICT;

CREATE TABLE limit_hits (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    uuid TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    limit_type TEXT NOT NULL,
    resets_at INTEGER,
    PRIMARY KEY (provider, uuid)
) STRICT;

CREATE TABLE lease (
    role TEXT PRIMARY KEY,
    holder TEXT NOT NULL,
    host TEXT NOT NULL,
    pid INTEGER NOT NULL,
    parser_version INTEGER NOT NULL,
    heartbeat INTEGER NOT NULL
) STRICT;
`;

/**
 * What builds before schema 3 read as the newest parser that has held the
 * import lease, and the key this one keeps it under. Schema 3 sets the old
 * key past any parser: a build before it that still has the history open, in
 * a window not reloaded since the update, can no longer write a request (its
 * path is an id now), and finds itself outdated instead, stops importing, and
 * says to reload, as it does when a newer parser has taken over. A later
 * schema that the builds before it cannot write must do the same with this
 * key, and keep the newest parser under another.
 */
const OLD_NEWEST_PARSER = 'max_parser_version';
const NEWEST_PARSER = 'newest_parser';

/**
 * Version 3: each transcript's path is kept once, in `paths`, and a request
 * names it by its id there, rather than in full in every row and again in
 * the index on it, which was half the history (see the header). The column
 * keeps its name: a build before this schema prepares its upsert as it opens
 * a history, read-only included, and one naming a column that is gone made
 * that open fail. Nothing ever looked a request up by `request_id`, so the
 * index on it is gone.
 *
 * The table is built anew, its indexes dropped first, so that the new one is
 * written into their pages: measured on 229,000 requests, the file went from
 * 151 MB to 154 MB this way, and to 212 MB with the indexes dropped after.
 * `clear_paths` empties `paths` once a Clear by a build before this schema,
 * which knows nothing of it, has emptied `requests`, so that nothing of the
 * history stays readable on disk. A schema that drops either table must drop
 * the trigger too.
 */
const MIGRATE_TO_3 = `
DROP INDEX requests_ts;
DROP INDEX requests_session;
DROP INDEX requests_request_id;
DROP INDEX requests_file;
CREATE TABLE paths (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE
) STRICT;
INSERT INTO paths (path) SELECT DISTINCT file FROM requests ORDER BY file;
CREATE TABLE requests_3 (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    message_id TEXT NOT NULL,
    parser_version INTEGER NOT NULL,
    file INTEGER NOT NULL,
    byte_offset INTEGER NOT NULL,
    is_main INTEGER NOT NULL,
    complete INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    variant TEXT,
    input INTEGER,
    cache_creation INTEGER,
    cache_read INTEGER,
    output INTEGER,
    cache_5m INTEGER,
    cache_1h INTEGER,
    thinking INTEGER,
    effort TEXT,
    web_search INTEGER,
    web_fetch INTEGER,
    request_id TEXT,
    claude_code_version TEXT,
    agent_id TEXT,
    run_id TEXT,
    speed TEXT,
    inference_geo TEXT,
    PRIMARY KEY (provider, message_id)
) STRICT;
INSERT INTO requests_3 (
    provider, message_id, parser_version, file, byte_offset, is_main, complete, ts,
    session_id, kind, model, variant, input, cache_creation, cache_read, output,
    cache_5m, cache_1h, thinking, effort, web_search, web_fetch, request_id,
    claude_code_version, agent_id, run_id, speed, inference_geo
)
SELECT r.provider, r.message_id, r.parser_version, p.id, r.byte_offset, r.is_main, r.complete, r.ts,
       r.session_id, r.kind, r.model, r.variant, r.input, r.cache_creation, r.cache_read, r.output,
       r.cache_5m, r.cache_1h, r.thinking, r.effort, r.web_search, r.web_fetch, r.request_id,
       r.claude_code_version, r.agent_id, r.run_id, r.speed, r.inference_geo
FROM requests r JOIN paths p ON p.path = r.file;
DROP TABLE requests;
ALTER TABLE requests_3 RENAME TO requests;
CREATE INDEX requests_ts ON requests (ts);
CREATE INDEX requests_session ON requests (session_id);
CREATE INDEX requests_file ON requests (file);
CREATE TRIGGER clear_paths AFTER UPDATE OF value ON meta
WHEN new.key = 'store_generation' AND NOT EXISTS (SELECT 1 FROM requests)
BEGIN
    DELETE FROM paths;
END;
INSERT OR REPLACE INTO meta (key, value) SELECT '${NEWEST_PARSER}', value FROM meta WHERE key = '${OLD_NEWEST_PARSER}';
INSERT OR REPLACE INTO meta (key, value) VALUES ('${OLD_NEWEST_PARSER}', '${Number.MAX_SAFE_INTEGER}');
`;

/**
 * Version 4: the Claude account each request was made with, and each usage
 * limit hit, by its row in `accounts`, where its main transcript records it
 * before it: null elsewhere, as for a subagent's, and a report then takes
 * its session's owner at its time (see report.ts). `owner_changes` holds
 * one row where a session's owner changes in a main transcript, with the
 * time of the request after it, null until one is read; a file read again
 * from its start retires its rows rather than dropping them, as its
 * requests' rows are kept: `retired` numbers each time it was, 0 for the
 * changes it holds now. A row read before has no owner until its main
 * transcript is searched again (see `OWNERS_SINCE` and `giveOwners`).
 * `accounts` holds one row per account and organization
 * (`organization_uuid` empty where it named none): its account's number in
 * the history, and its own among the account's, given once and kept (see
 * `numberAccounts`), and the names Claude Code's own configuration gave it
 * while this history was kept, so that an account signed out of since keeps
 * its name.
 *
 * Additive: the two columns are added without a row being written again.
 * `clear_accounts` empties both tables when a Clear by a build before this
 * schema, which knows nothing of them, has emptied `requests`, as
 * `clear_paths` does `paths`: no account's email is left on disk. A schema
 * that drops either table must drop the trigger too.
 */
const OWNER_COLUMNS = `
ALTER TABLE requests ADD COLUMN owner INTEGER;
ALTER TABLE limit_hits ADD COLUMN owner INTEGER;
`;
const OWNER_TABLES = `
CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'claude-code',
    account_uuid TEXT NOT NULL,
    organization_uuid TEXT NOT NULL,
    ordinal INTEGER,
    organization_ordinal INTEGER,
    email TEXT,
    organization_name TEXT,
    named_ts INTEGER,
    UNIQUE (provider, account_uuid, organization_uuid)
) STRICT;
CREATE TABLE owner_changes (
    provider TEXT NOT NULL DEFAULT 'claude-code',
    file INTEGER NOT NULL,
    offset INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    project_dir TEXT NOT NULL,
    owner INTEGER NOT NULL,
    since_ts INTEGER,
    retired INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, file, retired, offset)
) STRICT;
CREATE INDEX owner_changes_session ON owner_changes (session_id, since_ts);
CREATE TRIGGER clear_accounts AFTER UPDATE OF value ON meta
WHEN new.key = 'store_generation' AND NOT EXISTS (SELECT 1 FROM requests)
BEGIN
    DELETE FROM accounts;
    DELETE FROM owner_changes;
END;
`;
const MIGRATE_TO_4 = OWNER_COLUMNS + OWNER_TABLES;

/**
 * Version 6: a Codex account's plan, as the newest of its threads reported
 * it first, and when (see `UsageStore.notePlan`). Additive. Every schema
 * after 4 that adds to `accounts` adds here, as `completeSchema4` makes the
 * table again in its version 4 shape, then brings it to this one.
 */
const ACCOUNTS_SINCE_4 = `
ALTER TABLE accounts ADD COLUMN plan TEXT;
ALTER TABLE accounts ADD COLUMN plan_ts INTEGER;
`;

/**
 * Version 6's index of Codex's requests by account, session and time, from
 * which `CODEX_ACCOUNT_USES` reads them alone, in its order, every report.
 * Partial, on Codex's rows alone: Claude Code's, most of a history, are not
 * in it. Led by the agent, so that the planner prefers it to the primary key
 * with no statistics to tell it how many rows that would read. A statement
 * of the requests whose `provider = ?` is bound to codex is planned again
 * with that value, and may take it too, as `usedRowOwners` and Codex's
 * `coverage` do. Measured on an invented history of 400,000 of Codex's
 * requests and 200,000 of Claude Code's: 224 ms a report without it, 45 ms
 * with it, the file 7 to 13% larger, an import 5 to 9% slower.
 */
const CODEX_USES_INDEX = "CREATE INDEX IF NOT EXISTS requests_codex_uses ON requests (provider, owner, session_id, ts) WHERE provider = 'codex'";

/**
 * Index Codex's requests by account, where they are not yet and have their
 * owners: a history a build of 2.4.0 made before its release wrote may have
 * none until `completeSchema4` adds them, and one a build of 2.6.0 made
 * before the index brought to version 6 without it. A look at the schema
 * alone when it is there.
 */
function indexCodexUses(db: DatabaseSync): void {
    const indexed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'requests_codex_uses'").get() !== undefined;
    const owners = (db.prepare('SELECT name FROM pragma_table_info(?)').all('requests') as { name: string }[]).some(column => column.name === 'owner');
    if (!indexed && owners) {
        db.exec(CODEX_USES_INDEX);
    }
}

/**
 * The first parser that keeps only the owner a request's own transcript
 * records before it, and begins a change of owner only at a use (see
 * PARSER_VERSION in transcripts.ts). A history whose newest parser is older
 * was last written by 2.3.0, which kept no owner, or by a build of 2.4.0
 * made before its release, which took some by time.
 */
const OWNERS_BY_POSITION = 5;

/**
 * The parsers of the builds of 2.4.0 made before its release, and of no
 * other build, and the agent whose files they read: no other agent's file is
 * ever at one of those parsers, and none is undone as if it were. Matched as
 * `+provider`, through no index: the agent leads every table's key, and in
 * a history of Claude Code's alone a walk of the key for it costs twice a
 * scan of the table, measured.
 */
const PRERELEASE_PARSERS = '3, 4';
const PRERELEASE_AGENT = "+provider = 'claude-code'";

/**
 * Bring a history at version 4 to the schema and the owners 2.4.0 has.
 * Version 4 changed shape while 2.4.0 was being made, and only builds of it
 * made before its release wrote another (owners kept by session, then
 * changes no file could retire); and those builds took some owners by
 * time, in whatever shape. Nothing at all for a history this build or a
 * later one has written to, which its newest parser tells, nor for one no
 * parser has imported into yet.
 *
 * What those builds got right is kept, as the history outlives the
 * transcripts it was read from: the names Claude Code's configuration gave
 * each account; a main transcript's changes of owner, and its requests'
 * owners, which they read from the transcript itself; and, from the builds
 * that kept one owner per session, that owner, for a session whose own
 * transcript is gone, as a change no file says now (retired), which counts
 * only where nothing else does. What they took by time goes, a subagent's
 * and a limit's owner, for a report to take by time, and so do the numbers
 * they gave, for the next whole pass to give by first use, and the times
 * they gave changes that were never in force. Every main transcript they
 * read is searched for its owners again, its rows kept, and what that finds
 * replaces what was kept. And the newest parser is this one's from now, so
 * that a window still running such a build stops at its next look at the
 * lease; what a pass of one already under way writes meanwhile is undone
 * by the next pass here (see `undoPrereleasePasses`).
 */
function completeSchema4(db: DatabaseSync): void {
    const columns = (table: string) =>
        new Set((db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]).map(row => row.name));
    const reshape = () => !columns('owner_changes').has('retired');
    // Written by an older parser: one no parser has imported into holds nothing to undo.
    const older = () => {
        const held = db.prepare('SELECT 1 FROM meta WHERE key = ?').get(NEWEST_PARSER) !== undefined;
        return held && newestParser(db) < OWNERS_BY_POSITION;
    };
    if (!reshape() && !older()) {
        return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
        if (reshape()) {
            const accounts = columns('accounts');
            const changes = columns('owner_changes');
            const sessions = columns('sessions');
            // What is kept, set aside while the tables are made again.
            db.exec('DROP TABLE IF EXISTS temp.kept_accounts; DROP TABLE IF EXISTS temp.kept_changes; DROP TABLE IF EXISTS temp.kept_owners');
            if (accounts.size > 0) {
                const named = accounts.has('named_ts') ? 'named_ts' : accounts.has('seen_ts') ? 'seen_ts' : 'NULL';
                const plan = accounts.has('plan') ? 'plan, plan_ts' : 'NULL AS plan, NULL AS plan_ts';
                db.exec(
                    `CREATE TEMP TABLE kept_accounts AS
                     SELECT ${accounts.has('id') ? 'id' : 'NULL'} AS id, provider, account_uuid, organization_uuid, email, organization_name, ${named} AS named_ts, ${plan}
                     FROM accounts`,
                );
            }
            if (changes.size > 0) {
                db.exec('CREATE TEMP TABLE kept_changes AS SELECT provider, file, offset, session_id, project_dir, owner, since_ts FROM owner_changes');
            }
            if (sessions.has('account_uuid')) {
                db.exec(
                    `CREATE TEMP TABLE kept_owners AS
                     SELECT provider, session_id, root, project_dir, account_uuid, coalesce(organization_uuid, '') AS organization_uuid
                     FROM sessions WHERE account_uuid IS NOT NULL`,
                );
            }
            db.exec('DROP TRIGGER IF EXISTS clear_accounts; DROP TABLE IF EXISTS owner_changes; DROP TABLE IF EXISTS accounts');
            for (const column of ['account_uuid', 'organization_uuid', 'owner_named', 'owner_mtime']) {
                if (sessions.has(column)) {
                    db.exec(`ALTER TABLE sessions DROP COLUMN ${column}`);
                }
            }
            // In version 4's shape, then this schema's: every migration has run by now.
            db.exec(OWNER_TABLES + ACCOUNTS_SINCE_4);
            if (accounts.size > 0) {
                db.exec(
                    `INSERT INTO accounts (id, provider, account_uuid, organization_uuid, email, organization_name, named_ts, plan, plan_ts)
                     SELECT id, provider, account_uuid, organization_uuid, email, organization_name, named_ts, plan, plan_ts FROM temp.kept_accounts`,
                );
            }
            for (const table of ['requests', 'limit_hits']) {
                if (!columns(table).has('owner')) {
                    db.exec(`ALTER TABLE ${table} ADD COLUMN owner INTEGER`);
                }
            }
            // What version 6 could not index without them.
            indexCodexUses(db);
            // An account no longer known names no one.
            db.exec('UPDATE requests SET owner = NULL WHERE owner IS NOT NULL AND owner NOT IN (SELECT id FROM accounts)');
            if (changes.size > 0) {
                db.exec(
                    `INSERT INTO owner_changes (provider, file, offset, session_id, project_dir, owner, since_ts, retired)
                     SELECT provider, file, offset, session_id, project_dir, owner, since_ts, 0 FROM temp.kept_changes
                     WHERE owner IN (SELECT id FROM accounts)`,
                );
            }
            if (sessions.has('account_uuid')) {
                keepSessionOwners(db);
            }
            db.exec('DROP TABLE IF EXISTS temp.kept_accounts; DROP TABLE IF EXISTS temp.kept_changes; DROP TABLE IF EXISTS temp.kept_owners');
        }
        if (older()) {
            undoPrerelease(db, 'all');
            // Changes a read gave the time of one request: only the last had it.
            db.exec(
                `UPDATE owner_changes SET since_ts = NULL
                 WHERE ${PRERELEASE_AGENT} AND since_ts IS NOT NULL AND EXISTS (
                     SELECT 1 FROM owner_changes later
                     WHERE later.provider = owner_changes.provider AND later.file = owner_changes.file
                       AND later.retired = owner_changes.retired AND later.session_id = owner_changes.session_id
                       AND later.offset > owner_changes.offset AND later.since_ts = owner_changes.since_ts)`,
            );
            db.exec(`UPDATE accounts SET ordinal = NULL, organization_ordinal = NULL WHERE ${PRERELEASE_AGENT} AND (ordinal IS NOT NULL OR organization_ordinal IS NOT NULL)`);
            // Built on the change's time too, by the builds that make it so.
            db.exec('DROP INDEX IF EXISTS owner_changes_session; CREATE INDEX owner_changes_session ON owner_changes (session_id, since_ts)');
            db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(NEWEST_PARSER, String(Math.max(newestParser(db), PARSER_VERSION)));
        }
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

/** The newest parser that has held the import lease, as the history keeps it. */
function newestParser(db: DatabaseSync): number {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(NEWEST_PARSER) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
}

/**
 * Undo what a build of 2.4.0 made before its release wrote and this one
 * would not, in a transaction: the owners it took by time, a subagent's
 * request's, which this parser never gives, and a limit's, which a report
 * then takes by time; and its main transcripts' changes of owner, with the
 * times it gave them, by having each searched again, its rows kept. Its
 * other files hold what this parser would: they are this parser's from
 * then, read on as they grow, and never undone again, gone or not. Of the
 * limits, all, or (`'its sessions'`) those of the sessions whose files are
 * at its parsers.
 */
function undoPrerelease(db: DatabaseSync, limits: 'all' | 'its sessions'): void {
    db.exec(`UPDATE requests SET owner = NULL WHERE ${PRERELEASE_AGENT} AND owner IS NOT NULL AND kind != 'main'`);
    db.exec(
        limits === 'all'
            ? `UPDATE limit_hits SET owner = NULL WHERE ${PRERELEASE_AGENT} AND owner IS NOT NULL`
            : `UPDATE limit_hits SET owner = NULL WHERE ${PRERELEASE_AGENT} AND owner IS NOT NULL
               AND session_id IN (SELECT session_id FROM files
                                  WHERE ${PRERELEASE_AGENT} AND parser_version IN (${PRERELEASE_PARSERS}) AND session_id IS NOT NULL)`,
    );
    db.exec(
        `UPDATE files SET parser_version = ${OWNERS_SINCE - 1}
         WHERE ${PRERELEASE_AGENT} AND kind = 'main' AND parser_version IN (${PRERELEASE_PARSERS})`,
    );
    // The others' rows are now what this parser keeps: done with, gone or not.
    db.exec(
        `UPDATE files SET parser_version = ${PARSER_VERSION}
         WHERE ${PRERELEASE_AGENT} AND kind != 'main' AND parser_version IN (${PRERELEASE_PARSERS})`,
    );
}

/**
 * The owner a build that kept one per session gave it, for each session
 * whose own transcript is gone: a retired change before its first record,
 * under that transcript's path, which a report takes only where the
 * session has no other. A session whose transcript is still there, in its
 * own project folder or in any other its files were read from, is
 * searched again instead; a copy set aside under another name may not
 * hold its owner, and does not count.
 */
function keepSessionOwners(db: DatabaseSync): void {
    const owned = db.prepare('SELECT provider, session_id, root, project_dir, account_uuid, organization_uuid FROM temp.kept_owners').all();
    const known = db.prepare("SELECT path FROM files WHERE provider = ? AND session_id = ? AND kind = 'main'");
    const addPath = db.prepare('INSERT OR IGNORE INTO paths (path) VALUES (?)');
    const pathId = db.prepare('SELECT id FROM paths WHERE path = ?');
    const account = db.prepare('INSERT OR IGNORE INTO accounts (provider, account_uuid, organization_uuid) VALUES (?, ?, ?)');
    const accountId = db.prepare('SELECT id FROM accounts WHERE provider = ? AND account_uuid = ? AND organization_uuid = ?');
    const change = db.prepare(
        `INSERT OR IGNORE INTO owner_changes (provider, file, offset, session_id, project_dir, owner, since_ts, retired)
         VALUES (?, ?, -1, ?, ?, ?, NULL, 1)`,
    );
    for (const row of owned) {
        const name = `${String(row.session_id)}.jsonl`;
        const own = path.join(String(row.root), 'projects', String(row.project_dir), name);
        const candidates = [own, ...(known.all(row.provider, row.session_id) as { path: string }[]).map(f => f.path).filter(p => path.basename(p) === name)];
        if (candidates.some(p => fs.existsSync(p))) {
            continue;
        }
        addPath.run(own);
        const file = (pathId.get(own) as { id: number }).id;
        account.run(row.provider, row.account_uuid, row.organization_uuid);
        const id = (accountId.get(row.provider, row.account_uuid, row.organization_uuid) as { id: number }).id;
        change.run(row.provider, file, row.session_id, row.project_dir, id);
    }
}

/**
 * The sessions whose requests were made with more than one account. Their
 * requests that record none, a subagent's or one in a transcript with no
 * owner record before it, go by their time in a report: summed by the
 * quarter hour alone, those made either side of a change of account, as
 * when a limit is reached and the session resumed under another, would be
 * one. They are summed apart by the latest change begun by their time,
 * which tells the owner a report gives them (see `ownerAt` in report.ts):
 * one row more per change, not per request. By agent and session, as every
 * session is keyed, or by session alone (see `SessionKeying`).
 */
function switchedSessions(agentColumn: string): string {
    return `SELECT ${agentColumn}session_id FROM owner_changes WHERE since_ts IS NOT NULL GROUP BY ${agentColumn}session_id HAVING count(DISTINCT owner) > 1`;
}

/**
 * How a report's reads go by session: by agent and id, or, where the tables
 * they group or match by session hold one agent's rows alone, by id, in the
 * very statements that read a history before a second agent was read into
 * it, and at what they cost then. The agent in a grouping or a match, which
 * tells nothing apart there, cost a read of a large history a tenth more,
 * measured, and those of one switched session after another two thirds.
 */
interface SessionKeying {
    /** `provider, ` before a session's id in a select or a grouping, or nothing. */
    agentColumn: string;
    /** A session's key, for `IN`. */
    key: string;
    /** The sessions made with more than one account, by that key. */
    switched: string;
    /** That owner change `o` is of the session of the row of `table`. */
    sameSession(table: string): string;
    /** A row's agent. */
    agentOf(row: Record<string, unknown>): UsageProvider;
}

/**
 * The least and greatest agent of each of `tables`: two seeks of each one's
 * key, which the agent leads.
 */
function agentsHeld(tables: readonly string[]): string {
    return `SELECT ${tables.map(table => `(SELECT min(provider) FROM ${table}) AS ${table}_least, (SELECT max(provider) FROM ${table}) AS ${table}_greatest`).join(', ')}`;
}

/** The tables a report's reads group or match by session. */
const BY_SESSION = ['requests', 'limit_hits', 'owner_changes'];

/** A session's key in memory: its agent's, which has no NUL, and its id. */
function sessionKey(provider: string, sessionId: string): string {
    return `${provider}\u0000${sessionId}`;
}

/** Tables that hold history, and the bookkeeping of reading it: everything Clear empties. */
const DATA_TABLES = ['files', 'read_guards', 'requests', 'paths', 'sessions', 'compactions', 'limit_hits', 'accounts', 'owner_changes'];

/**
 * Migrations by the version they produce. Forward-only, each in one
 * transaction. Version 1 creates the schema; version 2 keeps each request's
 * speed and where it ran, which its price depends on. A row read before has
 * neither, until its file is read again. Version 3 keeps each path once (see
 * MIGRATE_TO_3), and is the one that is not additive: the file is compacted
 * after it, and a build before it told to stop writing. On 229,000 requests
 * it took 3.1 to 3.8 s, backup included. Version 4 keeps the account each
 * request was made with (see MIGRATE_TO_4). Version 5 keeps a reader's own
 * state with a file's checkpoint, what a line before it meant where that
 * gives a later one its meaning, as a Codex rollout's running totals do: a
 * column, null for every file read before, and for Claude Code's. Version 6
 * keeps a Codex account's plan, as the newest of its threads reported it
 * first, and that report's time: two columns, null until a read reports one
 * (see `notePlan`); and indexes Codex's requests by account (see
 * `CODEX_USES_INDEX`).
 */
const MIGRATIONS: Record<number, (db: DatabaseSync) => void> = {
    1: db => db.exec(SCHEMA),
    2: db => db.exec('ALTER TABLE requests ADD COLUMN speed TEXT; ALTER TABLE requests ADD COLUMN inference_geo TEXT;'),
    3: db => db.exec(MIGRATE_TO_3),
    4: db => db.exec(MIGRATE_TO_4),
    5: db => db.exec('ALTER TABLE files ADD COLUMN reader_state TEXT'),
    6: db => {
        db.exec(ACCOUNTS_SINCE_4);
        indexCodexUses(db);
    },
};

/**
 * The agents whose rows record their owners themselves, and no change of
 * owner: each of Codex's requests and limits carries the account its thread
 * was created with. Their accounts are numbered by those rows' first use,
 * where Claude Code's are by its sessions' changes of owner.
 */
const OWNERS_ON_ROWS: ReadonlySet<UsageProvider> = new Set(['codex']);

/**
 * The migrations that build a table anew: each is backed up before, and the
 * file compacted after. The others only add a table or a column, in a
 * transaction SQLite undoes whole if it fails, and a backup would only copy
 * the history: 174 MB, on the heaviest measured.
 */
const REBUILDS: ReadonlySet<number> = new Set([3]);

/**
 * What `UsageStore.accountUses` reads of Codex's: each account's sessions,
 * first and last use, grouped a session at a time, from `requests_codex_uses`
 * alone for the requests. Codex is named as written, so that the statement
 * is planned on that partial index as prepared, whatever it is bound to.
 * Exported for a test to read its plan.
 */
export const CODEX_ACCOUNT_USES = `
SELECT a.account_uuid, a.organization_uuid, count(DISTINCT p.session_id) AS sessions, min(p.first_ts) AS first_ts, max(p.last_ts) AS last_ts
FROM (
    SELECT owner, session_id, min(ts) AS first_ts, max(ts) AS last_ts FROM requests
    WHERE provider = 'codex' AND ts < :until GROUP BY owner, session_id
    UNION ALL
    SELECT owner, session_id, min(ts), max(ts) FROM limit_hits
    WHERE provider = 'codex' AND ts < :until GROUP BY owner, session_id
) AS p
LEFT JOIN accounts a ON a.id = p.owner
GROUP BY p.owner
ORDER BY first_ts, a.account_uuid, a.organization_uuid`;

/**
 * The comparator of `accounting.ts`, as the upsert's condition: the incoming
 * record replaces the stored one only when it would represent the request
 * instead. Text compares as UTF-8 bytes (BINARY collation), as the
 * JavaScript side does. The tie-break compares the paths themselves, never
 * their ids, which follow the order paths were first stored in.
 */
const UPSERT_REQUEST = `
INSERT INTO requests (
    provider, message_id, parser_version, file, byte_offset, is_main, complete, ts,
    session_id, kind, model, variant, input, cache_creation, cache_read, output,
    cache_5m, cache_1h, thinking, effort, web_search, web_fetch, request_id,
    claude_code_version, agent_id, run_id, speed, inference_geo, owner
) VALUES (
    :provider, :messageId, :parserVersion, :file, :byteOffset, :isMain, :complete, :ts,
    :sessionId, :kind, :model, :variant, :input, :cacheCreation, :cacheRead, :output,
    :cache5m, :cache1h, :thinking, :effort, :webSearch, :webFetch, :requestId,
    :claudeCodeVersion, :agentId, :runId, :speed, :inferenceGeo, :owner
)
ON CONFLICT (provider, message_id) DO UPDATE SET
    (parser_version, file, byte_offset, is_main, complete, ts, session_id, kind, model,
     variant, input, cache_creation, cache_read, output, cache_5m, cache_1h, thinking,
     effort, web_search, web_fetch, request_id, claude_code_version, agent_id, run_id,
     speed, inference_geo)
  = (excluded.parser_version, excluded.file, excluded.byte_offset, excluded.is_main,
     excluded.complete, excluded.ts, excluded.session_id, excluded.kind, excluded.model,
     excluded.variant, excluded.input, excluded.cache_creation, excluded.cache_read,
     excluded.output, excluded.cache_5m, excluded.cache_1h, excluded.thinking,
     excluded.effort, excluded.web_search, excluded.web_fetch, excluded.request_id,
     excluded.claude_code_version, excluded.agent_id, excluded.run_id,
     excluded.speed, excluded.inference_geo),
    -- One request has one owner: a record that does not know it keeps the one known.
    owner = coalesce(excluded.owner, requests.owner)
WHERE excluded.parser_version > requests.parser_version
   OR (excluded.parser_version = requests.parser_version AND (
        (excluded.is_main, excluded.complete, coalesce(excluded.output, -1), excluded.model <> '${UNRECORDED_MODEL}')
          > (requests.is_main, requests.complete, coalesce(requests.output, -1), requests.model <> '${UNRECORDED_MODEL}')
     OR ((excluded.is_main, excluded.complete, coalesce(excluded.output, -1), excluded.model <> '${UNRECORDED_MODEL}')
          = (requests.is_main, requests.complete, coalesce(requests.output, -1), requests.model <> '${UNRECORDED_MODEL}')
         AND ((SELECT path FROM paths WHERE id = excluded.file), excluded.byte_offset)
           < ((SELECT path FROM paths WHERE id = requests.file), requests.byte_offset))))
`;

export class UsageStore {
    /**
     * What writes requests, prepared at the first write: never for a history
     * only read, which a newer build may have made without a column these
     * name, and must still open.
     */
    private writes:
        | { upsert: StatementSync; findPath: StatementSync; addPath: StatementSync; findOwner: StatementSync; addOwner: StatementSync }
        | undefined;

    private constructor(
        private readonly db: DatabaseSync,
        readonly file: string,
        readonly readOnly: boolean,
        private readonly now: () => number,
        private readonly isAlive: (pid: number) => boolean,
    ) {}

    /**
     * Open, or create, the history at `file`, through `sqlite`.
     *
     * Retries on SQLITE_BUSY, because two windows initialising one new store
     * at once hit it in 2 of 8 trials even with a 5 s busy timeout.
     */
    static open(sqlite: Sqlite, file: string, options: OpenOptions = {}): OpenResult {
        const now = options.now ?? Date.now;
        const attempts = options.attempts ?? 10;
        fs.mkdirSync(path.dirname(file), { recursive: true });

        for (let attempt = 1; ; attempt++) {
            try {
                return UsageStore.openOnce(sqlite, file, now, options);
            } catch (error) {
                const code = primaryCode(error);
                if (code === SQLITE_BUSY && attempt < attempts) {
                    sleep(25 * attempt);
                    continue;
                }
                if (code === SQLITE_CORRUPT || code === SQLITE_NOTADB) {
                    return { status: 'corrupt' };
                }
                return { status: 'failed', category: code === SQLITE_BUSY ? 'busy' : code === undefined ? 'unknown' : 'io' };
            }
        }
    }

    private static openOnce(sqlite: Sqlite, file: string, now: () => number, options: OpenOptions): OpenResult {
        const busyTimeout = `PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}`;
        let db = new sqlite.DatabaseSync(file);
        try {
            db.exec(busyTimeout);
            let schema = userVersion(db);

            if (schema <= SCHEMA_VERSION) {
                if (schema > 0) {
                    const check = (db.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check;
                    if (check !== 'ok') {
                        throw Object.assign(new Error('quick_check failed'), { errcode: SQLITE_CORRUPT });
                    }
                }

                const journal = UsageStore.configure(db, file, options);
                schema = UsageStore.migrate(db, file, schema);
                if (schema <= SCHEMA_VERSION) {
                    completeSchema4(db);
                    try {
                        indexCodexUses(db);
                    } catch {
                        // Another window holds the history: the next open makes the index, which only speeds a report.
                    }
                    return { status: 'ready', store: new UsageStore(db, file, false, now, alive(options)), journal };
                }
            }

            // A newer extension created it, or created or migrated it while
            // this one opened it: read it, never write or migrate it.
            db.close();
            db = new sqlite.DatabaseSync(file, { readOnly: true });
            db.exec(busyTimeout);
            return { status: 'read-only', store: new UsageStore(db, file, true, now, alive(options)), reason: 'newer-schema', schema };
        } catch (error) {
            db.close();
            throw error;
        }
    }

    /**
     * Pragmas, all set explicitly: a worker's resourceLimits cap the V8 heap
     * only, not SQLite's own memory or a memory-mapped file.
     */
    private static configure(db: DatabaseSync, file: string, options: OpenOptions): 'wal' | 'delete' {
        db.exec('PRAGMA synchronous = NORMAL; PRAGMA cache_size = -8192; PRAGMA mmap_size = 0');
        // WAL needs shared memory that network filesystems do not provide;
        // there, one window writes (the lease holder) under a rollback journal.
        if (options.forceRollbackJournal || onNetworkFilesystem(path.dirname(file))) {
            db.exec('PRAGMA journal_mode = DELETE');
            return 'delete';
        }
        const mode = (db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string }).journal_mode;
        if (mode !== 'wal') {
            db.exec('PRAGMA journal_mode = DELETE');
            return 'delete';
        }
        return 'wal';
    }

    /**
     * Bring the schema to SCHEMA_VERSION, one version per transaction.
     *
     * Two windows can open one new store at once: both read user_version 0,
     * and the second's CREATE TABLE then failed on the first one's tables
     * ("table meta already exists"), in about 1 in 5 openings on the
     * editors' runtimes (measured on VS Code 1.105 and 1.141, Electron 37.6
     * and 43.7; never on Node 26.3 in 60). So the version is
     * read again once the write lock is held, and one already applied is
     * skipped. A newer build can have created or migrated it meanwhile too,
     * past this schema: then it is left as it is, for this one to read.
     *
     * @returns the version the history is at now: SCHEMA_VERSION, or the
     * newer one another build gave it.
     */
    private static migrate(db: DatabaseSync, file: string, atOpen: number): number {
        let from = atOpen;
        if (from === 0) {
            from = UsageStore.create(db);
        }
        if (from > SCHEMA_VERSION) {
            return from;
        }
        let migrated = false;
        let rebuilt = false;
        // Each backup this run made or found: the only ones kept once it is through.
        const backups = new Set<string>();
        for (let version = from + 1; version <= SCHEMA_VERSION; version++) {
            // The first migration creates the schema; there is nothing to keep.
            if (from > 0 && REBUILDS.has(version)) {
                const backup = `${file}.bak-v${version - 1}`;
                backUp(db, backup);
                backups.add(path.basename(backup));
            }
            db.exec('BEGIN IMMEDIATE');
            try {
                const found = userVersion(db);
                if (found >= version) {
                    db.exec('COMMIT');
                    if (found > SCHEMA_VERSION) {
                        return found;
                    }
                    continue;
                }
                MIGRATIONS[version](db);
                if (version === 1) {
                    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
                    db.prepare("INSERT INTO meta (key, value) VALUES ('store_id', ?), ('store_generation', '0')").run(id);
                }
                db.exec(`PRAGMA user_version = ${version}`);
                db.exec('COMMIT');
                migrated = true;
                rebuilt ||= REBUILDS.has(version);
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        }
        if (rebuilt) {
            compact(db);
        }
        if (migrated) {
            // The backups earlier migrations left are the history as it was
            // then, each as large as it was, and kept until Clear: 371 MB of
            // them, on the heaviest measured. Once one has gone through, only
            // the backup it started from is worth keeping.
            for (const older of backupsBeside(file, backups)) {
                removeQuietly(older);
            }
        }
        return SCHEMA_VERSION;
    }

    /**
     * A new history's whole schema in one transaction, so that no other window
     * opening it meanwhile finds it at a version between, and backs it up to
     * migrate it.
     *
     * @returns the version it is at once the transaction ends: SCHEMA_VERSION,
     * made here or by another window of this build meanwhile; an older
     * build's, which is then migrated as any other, after a backup; or a
     * newer build's, which this one only reads.
     */
    private static create(db: DatabaseSync): number {
        db.exec('BEGIN IMMEDIATE');
        try {
            const found = userVersion(db);
            if (found === 0) {
                for (let version = 1; version <= SCHEMA_VERSION; version++) {
                    MIGRATIONS[version](db);
                }
                const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
                db.prepare("INSERT INTO meta (key, value) VALUES ('store_id', ?), ('store_generation', '0')").run(id);
                db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
            }
            db.exec('COMMIT');
            return found === 0 ? SCHEMA_VERSION : found;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    close(): void {
        this.db.close();
    }

    /** Run `work` in one write transaction, rolled back if it throws. */
    transaction<T>(work: () => T): T {
        this.assertWritable();
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = work();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            if (this.db.isTransaction) {
                this.db.exec('ROLLBACK');
            }
            throw error;
        }
    }

    /**
     * Store `requests`, each replacing the stored row for its agent and
     * `messageId` only when the comparator prefers it. Call inside
     * `transaction`.
     */
    upsertRequests(requests: Iterable<UsageRequest>): void {
        this.assertWritable();
        const { upsert } = this.prepareWrites();
        // A file's requests all name it, and most one owner: each is looked
        // up once a call, the owner as its agent's account.
        const ids = new Map<string, number>();
        const owners = new Map<string, number>();
        for (const r of requests) {
            let file = ids.get(r.file);
            if (file === undefined) {
                file = this.pathId(r.file);
                ids.set(r.file, file);
            }
            let owner: number | null = null;
            if (r.owner) {
                const key = `${r.provider}\u0000${ownerKey(r.owner)}`;
                owner = owners.get(key) ?? this.ownerId(r.provider, r.owner);
                owners.set(key, owner);
            }
            upsert.run({
                provider: r.provider,
                messageId: r.messageId,
                parserVersion: r.parserVersion,
                file,
                byteOffset: r.byteOffset,
                isMain: r.isMain ? 1 : 0,
                complete: isComplete(r) ? 1 : 0,
                ts: r.timestamp,
                sessionId: r.sessionId,
                kind: r.kind,
                model: r.model,
                variant: r.variant,
                input: r.input,
                cacheCreation: r.cacheCreation,
                cacheRead: r.cacheRead,
                output: r.output,
                cache5m: r.cacheWrite5m,
                cache1h: r.cacheWrite1h,
                thinking: r.thinking,
                effort: r.effort,
                webSearch: r.webSearchRequests,
                webFetch: r.webFetchRequests,
                requestId: r.requestId,
                claudeCodeVersion: r.claudeCodeVersion,
                agentId: r.agentId,
                runId: r.runId,
                speed: r.speed,
                inferenceGeo: r.inferenceGeo,
                owner,
            });
        }
    }

    /** What writes requests, owners and paths, prepared at the first write. */
    private prepareWrites(): NonNullable<UsageStore['writes']> {
        this.writes ??= {
            upsert: this.db.prepare(UPSERT_REQUEST),
            findPath: this.db.prepare('SELECT id FROM paths WHERE path = ?'),
            addPath: this.db.prepare('INSERT INTO paths (path) VALUES (?)'),
            findOwner: this.db.prepare('SELECT id FROM accounts WHERE provider = ? AND account_uuid = ? AND organization_uuid = ?'),
            addOwner: this.db.prepare('INSERT INTO accounts (provider, account_uuid, organization_uuid) VALUES (?, ?, ?)'),
        };
        return this.writes;
    }

    /** The id `filePath` is kept under, given the first time it is seen. */
    private pathId(filePath: string): number {
        const { findPath, addPath } = this.prepareWrites();
        const found = findPath.get(filePath) as { id: number } | undefined;
        return found?.id ?? Number(addPath.run(filePath).lastInsertRowid);
    }

    /** The id of `owner`'s row in `accounts`, given the first time it is seen. */
    private ownerId(provider: UsageProvider, owner: SessionOwner): number {
        const { findOwner, addOwner } = this.prepareWrites();
        const organization = owner.organizationUuid ?? '';
        const found = findOwner.get(provider, owner.accountUuid, organization) as { id: number } | undefined;
        return found?.id ?? Number(addOwner.run(provider, owner.accountUuid, organization).lastInsertRowid);
    }

    /** Store compactions, each under its own agent; each is one record, so a second sighting changes nothing. */
    insertCompactions(compactions: Iterable<Compaction>): void {
        this.assertWritable();
        const insert = this.db.prepare(
            `INSERT OR IGNORE INTO compactions (provider, uuid, session_id, kind, ts, trigger, pre_tokens, post_tokens)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const c of compactions) {
            insert.run(c.provider, c.uuid, c.sessionId, c.kind, c.timestamp, c.trigger, c.preTokens, c.postTokens);
        }
    }

    /**
     * Store limit hits, each under its own agent; each is one record, so a
     * second sighting changes nothing but an owner the first did not know.
     */
    insertLimitHits(hits: Iterable<LimitHit>): void {
        this.assertWritable();
        const insert = this.db.prepare(
            `INSERT INTO limit_hits (provider, uuid, session_id, ts, limit_type, resets_at, owner)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (provider, uuid) DO UPDATE SET owner = coalesce(limit_hits.owner, excluded.owner)`,
        );
        for (const h of hits) {
            insert.run(h.provider, h.uuid, h.sessionId, h.timestamp, h.limitType, h.resetsAt, h.owner ? this.ownerId(h.provider, h.owner) : null);
        }
    }

    /**
     * Keep what a read of `filePath`, a main transcript, found of its
     * sessions' owners: each change, where it is in the file; and, for each
     * session whose last change an earlier read found waits for a request,
     * the time of its first request read now, when one came before any
     * change in this read. A file read again from its start retires its
     * earlier changes: they no longer say who its next lines are under, but
     * they are still its sessions' owners for the rows read from it before,
     * which are kept. Call inside `transaction`.
     */
    putOwnerChanges(
        provider: UsageProvider,
        filePath: string,
        projectDir: string,
        changes: readonly OwnerChange[],
        firstRequestTs: ReadonlyMap<string, number>,
        fromStart: boolean,
    ): void {
        this.assertWritable();
        const file = this.pathId(filePath);
        if (fromStart) {
            this.db
                .prepare(
                    `UPDATE owner_changes SET retired = (SELECT max(retired) + 1 FROM owner_changes WHERE provider = :provider AND file = :file)
                     WHERE provider = :provider AND file = :file AND retired = 0`,
                )
                .run({ provider, file });
        } else {
            // Before this read's own changes go in: the last of those already
            // kept is the one the read's first request followed.
            const settle = this.db.prepare(
                `UPDATE owner_changes SET since_ts = :ts
                 WHERE provider = :provider AND file = :file AND session_id = :session AND since_ts IS NULL AND retired = 0
                   AND offset = (SELECT max(offset) FROM owner_changes WHERE provider = :provider AND file = :file AND session_id = :session AND retired = 0)`,
            );
            for (const [session, ts] of firstRequestTs) {
                settle.run({ ts, provider, file, session });
            }
        }
        const insert = this.db.prepare(
            `INSERT OR REPLACE INTO owner_changes (provider, file, retired, offset, session_id, project_dir, owner, since_ts)
             VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
        );
        for (const c of changes) {
            insert.run(provider, file, c.offset, c.sessionId, projectDir, this.ownerId(provider, c.owner), c.sinceTs);
        }
    }

    /** Each session's owner where what has been read of `filePath` ends: where a read on from its checkpoint starts. */
    ownersInForce(provider: UsageProvider, filePath: string): Map<string, SessionOwner> {
        const owners = new Map<string, SessionOwner>();
        const rows = this.db
            .prepare(
                `SELECT o.session_id, a.account_uuid, a.organization_uuid FROM owner_changes o JOIN accounts a ON a.id = o.owner
                 WHERE o.provider = ? AND o.file = (SELECT id FROM paths WHERE path = ?) AND o.retired = 0 ORDER BY o.offset`,
            )
            .all(provider, filePath);
        for (const row of rows) {
            owners.set(row.session_id as string, ownerOf(row));
        }
        return owners;
    }

    /**
     * Give the requests an older parser read from `filePath`, and that have
     * no owner, the ones `changes` say they were made with, which a search
     * of the file's bytes found: each the owner before it there, by its byte
     * offset. Only this file's rows, whatever order the files are read in,
     * and only rows with none, so that nothing a newer read gave is undone.
     * Those before a session's first change, a subagent's, and every limit
     * hit, which keeps no place in its file, keep none: a report takes their
     * session's owner at their time. Call inside `transaction`.
     */
    giveOwners(provider: UsageProvider, filePath: string, changes: readonly OwnerChange[]): void {
        this.assertWritable();
        const file = this.pathId(filePath);
        const byPosition = this.db.prepare(
            `UPDATE requests SET owner = :owner
             WHERE provider = :provider AND file = :file AND session_id = :session AND owner IS NULL
               AND byte_offset > :from AND byte_offset < :to`,
        );
        const bySession = new Map<string, OwnerChange[]>();
        for (const c of changes) {
            bySession.set(c.sessionId, [...(bySession.get(c.sessionId) ?? []), c]);
        }
        for (const [session, ofSession] of bySession) {
            const ordered = [...ofSession].sort((a, b) => a.offset - b.offset);
            ordered.forEach((c, i) => {
                byPosition.run({
                    owner: this.ownerId(provider, c.owner),
                    provider,
                    file,
                    session,
                    from: c.offset,
                    to: ordered[i + 1]?.offset ?? Number.MAX_SAFE_INTEGER,
                });
            });
        }
    }

    /**
     * Merge what an import saw of a session. Its cwd is the earliest one seen,
     * by record time and then by text, so the order files are read in never
     * matters; its span only ever widens.
     */
    upsertSession(provider: UsageProvider, s: SessionSighting): void {
        this.assertWritable();
        const earlier = `excluded.cwd IS NOT NULL AND (sessions.cwd IS NULL
            OR (excluded.cwd_ts IS NOT NULL AND (sessions.cwd_ts IS NULL OR excluded.cwd_ts < sessions.cwd_ts))
            OR (excluded.cwd_ts IS sessions.cwd_ts AND excluded.cwd < sessions.cwd))`;
        this.db
            .prepare(
                `INSERT INTO sessions (provider, session_id, root, cwd, cwd_ts, project_dir, first_ts, last_ts)
                 VALUES (:provider, :sessionId, :root, :cwd, :cwdTs, :projectDir, :firstTs, :lastTs)
                 ON CONFLICT (provider, session_id) DO UPDATE SET
                     cwd = CASE WHEN ${earlier} THEN excluded.cwd ELSE sessions.cwd END,
                     cwd_ts = CASE WHEN ${earlier} THEN excluded.cwd_ts ELSE sessions.cwd_ts END,
                     first_ts = CASE WHEN sessions.first_ts IS NULL OR excluded.first_ts < sessions.first_ts
                                     THEN coalesce(excluded.first_ts, sessions.first_ts) ELSE sessions.first_ts END,
                     last_ts = CASE WHEN sessions.last_ts IS NULL OR excluded.last_ts > sessions.last_ts
                                    THEN coalesce(excluded.last_ts, sessions.last_ts) ELSE sessions.last_ts END`,
            )
            .run({
                provider,
                sessionId: s.sessionId,
                root: s.root,
                cwd: s.cwd,
                cwdTs: s.cwdTs,
                projectDir: s.projectDir,
                firstTs: s.firstTs,
                lastTs: s.lastTs,
            });
    }

    /**
     * Every stored session, for the queries and the tests. A session's last
     * time is its last request's before `untilMs`, as a report counts them:
     * one record dated ahead would otherwise stretch its span by years.
     *
     * Its owners are its owner changes in every main transcript of it, in
     * time order, those no request has followed yet last, and one that names
     * the owner before it left out: the first is its first owner, which the
     * requests before any are counted under. Of two at one time, a change a
     * file says now comes after one it said before it was read again. With
     * them, when it first reached a usage limit that records no owner, and
     * when it first and last reached one, by the owner each records; and for
     * one made with more than one account, when it first and last used each.
     */
    sessions(untilMs = Number.MAX_SAFE_INTEGER): StoredSession[] {
        const accounts = this.owners();
        const by = this.sessionKeying();
        const spansOf = (sql: string) => {
            const spans = new Map<string, { owner: SessionOwner | null; firstTs: number; lastTs: number }[]>();
            for (const row of this.db.prepare(sql).all({ until: untilMs })) {
                const key = sessionKey(by.agentOf(row), row.session_id as string);
                const owner = row.owner === null ? null : (accounts.get(row.owner as number) ?? null);
                const list = spans.get(key) ?? [];
                list.push({ owner, firstTs: row.first_ts as number, lastTs: row.last_ts as number });
                spans.set(key, list);
            }
            return spans;
        };
        const limitSpans = spansOf(
            `SELECT ${by.agentColumn}session_id, owner, min(ts) AS first_ts, max(ts) AS last_ts FROM limit_hits WHERE ts < :until GROUP BY ${by.agentColumn}session_id, owner`,
        );
        // Looked for first, as for the sums: most histories have none.
        const switched = this.db.prepare(`SELECT EXISTS (${by.switched}) AS any`).get() as { any: number };
        const inForce = (table: string) =>
            `CASE WHEN owner IS NULL THEN (SELECT max(o.since_ts) FROM owner_changes o WHERE ${by.sameSession(table)} AND o.since_ts <= ${table}.ts) END`;
        const uses = switched.any
            ? spansOf(
                  `SELECT ${by.agentColumn}session_id, owner, min(ts) AS first_ts, max(ts) AS last_ts FROM (
                       SELECT ${by.agentColumn}session_id, owner, ${inForce('requests')} AS in_force, ts FROM requests
                       WHERE ${by.key} IN (${by.switched}) AND ts < :until
                       UNION ALL
                       SELECT ${by.agentColumn}session_id, owner, ${inForce('limit_hits')} AS in_force, ts FROM limit_hits
                       WHERE ${by.key} IN (${by.switched}) AND ts < :until
                   )
                   GROUP BY ${by.agentColumn}session_id, owner, in_force`,
              )
            : new Map<string, { owner: SessionOwner | null; firstTs: number; lastTs: number }[]>();
        const owners = new Map<string, OwnerSpan[]>();
        const agent = by.agentColumn && `o.${by.agentColumn}`;
        const changes = this.db
            .prepare(
                `SELECT ${agent}o.session_id, o.since_ts, a.account_uuid, a.organization_uuid FROM owner_changes o JOIN accounts a ON a.id = o.owner
                 ORDER BY ${agent}o.session_id, o.since_ts IS NULL, o.since_ts, o.retired = 0, o.retired, o.file, o.offset`,
            )
            .all();
        for (const row of changes) {
            const key = sessionKey(by.agentOf(row), row.session_id as string);
            const list = owners.get(key) ?? [];
            const owner = ownerOf(row);
            const last = list[list.length - 1];
            if (!last || ownerKey(last.owner) !== ownerKey(owner)) {
                list.push({ owner, sinceTs: row.since_ts as number | null });
            }
            owners.set(key, list);
        }
        return this.db
            .prepare(
                `SELECT s.provider, s.session_id, root, cwd, cwd_ts, project_dir, first_ts,
                        CASE WHEN last_ts >= :until
                             THEN (SELECT max(ts) FROM requests r WHERE r.provider = s.provider AND r.session_id = s.session_id AND r.ts < :until)
                             ELSE last_ts END AS last_ts,
                        h.first_unowned
                 FROM sessions s
                 LEFT JOIN (SELECT provider, session_id, min(ts) AS first_unowned
                            FROM limit_hits WHERE owner IS NULL GROUP BY provider, session_id) h
                        ON h.provider = s.provider AND h.session_id = s.session_id
                 ORDER BY s.session_id, s.provider`,
            )
            .all({ until: untilMs })
            .map(row => {
                const key = sessionKey(row.provider as string, row.session_id as string);
                return {
                    provider: row.provider as UsageProvider,
                    sessionId: row.session_id as string,
                    root: row.root as string,
                    cwd: row.cwd as string | null,
                    cwdTs: row.cwd_ts as number | null,
                    projectDir: row.project_dir as string,
                    firstTs: row.first_ts as number | null,
                    lastTs: row.last_ts as number | null,
                    owners: owners.get(key) ?? [],
                    unownedHitTs: row.first_unowned as number | null,
                    limitSpans: limitSpans.get(key) ?? [],
                    uses: uses.get(key) ?? [],
                };
            });
    }

    /**
     * Request sums by 15-minute UTC bucket, agent, session, model, variant,
     * kind, effort and owner, from `sinceMs` on and before `untilMs`. Every current
     * UTC offset is a multiple of 15 minutes, so no bucket straddles a local
     * midnight, and the caller folds them into days in any zone exactly. A
     * session made with more than one account has its requests that record
     * none summed apart by the change of owner in force (see
     * `switchedSessions`).
     */
    bucketSums(sinceMs: number, untilMs = Number.MAX_SAFE_INTEGER): BucketSums[] {
        const owners = this.owners();
        const by = this.sessionKeying();
        // Looked for first: most histories have none, and their sums cost no more for it.
        const switched = this.db.prepare(`SELECT EXISTS (${by.switched}) AS any`).get() as { any: number };
        const exact = switched.any
            ? `CASE WHEN owner IS NULL AND ${by.key} IN (${by.switched})
                    THEN (SELECT max(o.since_ts) FROM owner_changes o WHERE ${by.sameSession('requests')} AND o.since_ts <= requests.ts) END`
            : 'NULL';
        return this.db
            .prepare(
                `SELECT ts / ${BUCKET_MS} AS bucket, ${by.agentColumn}session_id, model, variant, kind, effort, speed, inference_geo, owner,
                        ${exact} AS exact,
                        CASE WHEN input IS NULL OR cache_creation IS NULL OR cache_read IS NULL THEN NULL
                             WHEN input + cache_creation + cache_read > 200000 THEN 'over-200k'
                             WHEN input + cache_creation + cache_read > 100000 THEN '100k-to-200k'
                             ELSE 'up-to-100k' END AS prompt_size,
                        count(*) AS requests, sum(complete) AS complete, min(ts) AS first_ts, max(ts) AS last_ts,
                        coalesce(sum(input), 0) AS input, coalesce(sum(cache_creation), 0) AS cache_creation,
                        coalesce(sum(cache_read), 0) AS cache_read, coalesce(sum(output), 0) AS output,
                        coalesce(sum(cache_5m), 0) AS cache_5m, coalesce(sum(cache_1h), 0) AS cache_1h,
                        coalesce(sum(thinking), 0) AS thinking, coalesce(sum(web_search), 0) AS web_search,
                        coalesce(sum(web_fetch), 0) AS web_fetch
                 FROM requests
                 WHERE ts >= ? AND ts < ?
                 GROUP BY bucket, ${by.agentColumn}session_id, model, variant, kind, effort, speed, inference_geo, prompt_size, owner, exact`,
            )
            .all(sinceMs, untilMs)
            .map(row => ({
                bucket: row.bucket as number,
                provider: by.agentOf(row),
                sessionId: row.session_id as string,
                model: row.model as string,
                variant: row.variant as string | null,
                kind: row.kind as TranscriptKind,
                effort: row.effort as string | null,
                speed: row.speed as string | null,
                inferenceGeo: row.inference_geo as string | null,
                promptSize: row.prompt_size as PromptSize | null,
                owner: row.owner === null ? null : (owners.get(row.owner as number) ?? null),
                requests: row.requests as number,
                completeRequests: row.complete as number,
                firstTs: row.first_ts as number,
                lastTs: row.last_ts as number,
                input: row.input as number,
                cacheCreation: row.cache_creation as number,
                cacheRead: row.cache_read as number,
                output: row.output as number,
                cacheWrite5m: row.cache_5m as number,
                cacheWrite1h: row.cache_1h as number,
                thinking: row.thinking as number,
                webSearchRequests: row.web_search as number,
                webFetchRequests: row.web_fetch as number,
            }));
    }

    /** A session's latest request in its main conversation before `untilMs`, by its agent and id: what its context held then. */
    latestMainRequest(provider: UsageProvider, sessionId: string, untilMs = Number.MAX_SAFE_INTEGER): LatestRequest | undefined {
        const row = this.db
            .prepare(
                `SELECT ts, model, variant, input, cache_creation, cache_read FROM requests
                 WHERE provider = ? AND session_id = ? AND kind = 'main' AND is_main = 1 AND ts < ?
                 ORDER BY ts DESC, byte_offset DESC LIMIT 1`,
            )
            .get(provider, sessionId, untilMs);
        if (!row) {
            return undefined;
        }
        const model = row.model as string;
        // What the session shows of its window is taken only since it last
        // ran another model: a session moved off a [1m] model, or one that
        // compacted on it, says nothing of the next one's window.
        const since =
            (
                this.db
                    .prepare(
                        `SELECT max(ts) AS ts FROM requests
                         WHERE provider = ? AND session_id = ? AND kind = 'main' AND is_main = 1 AND model != ? AND ts < ?`,
                    )
                    .get(provider, sessionId, model, untilMs) as { ts: number | null }
            ).ts ?? Number.MIN_SAFE_INTEGER;
        const named =
            (row.variant as string | null) ??
            ((
                this.db
                    .prepare(
                        `SELECT variant FROM requests
                         WHERE provider = ? AND session_id = ? AND kind = 'main' AND is_main = 1 AND model = ? AND variant IS NOT NULL AND ts > ? AND ts < ?
                         ORDER BY ts DESC, byte_offset DESC LIMIT 1`,
                    )
                    .get(provider, sessionId, model, since, untilMs) as { variant: string } | undefined
            )?.variant ?? null);
        const requested = this.db
            .prepare(
                `SELECT max(coalesce(input, 0) + coalesce(cache_creation, 0) + coalesce(cache_read, 0)) AS n FROM requests
                 WHERE provider = ? AND session_id = ? AND kind = 'main' AND is_main = 1 AND model = ? AND ts > ? AND ts < ?`,
            )
            .get(provider, sessionId, model, since, untilMs) as { n: number | null };
        // Compactions have no index by session: a scan, not a walk of the key
        // the agent leads, which costs more where one agent's rows are most.
        const compacted = this.db
            .prepare(`SELECT max(pre_tokens) AS n FROM compactions WHERE +provider = ? AND session_id = ? AND kind = 'main' AND ts > ? AND ts < ?`)
            .get(provider, sessionId, since, untilMs) as { n: number | null };
        const largest = requested.n === null && compacted.n === null ? null : Math.max(requested.n ?? 0, compacted.n ?? 0);
        return {
            timestamp: row.ts as number,
            model,
            variant: named,
            input: row.input as number | null,
            cacheCreation: row.cache_creation as number | null,
            cacheRead: row.cache_read as number | null,
            ...(largest !== null ? { largestContext: largest } : {}),
        };
    }

    /** A session's compactions of its main conversation before `untilMs`, by its agent and id, newest first; a scan, as above. */
    sessionCompactions(provider: UsageProvider, sessionId: string, untilMs = Number.MAX_SAFE_INTEGER): Compaction[] {
        return this.db
            .prepare(
                `SELECT provider, uuid, session_id, kind, ts, trigger, pre_tokens, post_tokens FROM compactions
                 WHERE +provider = ? AND session_id = ? AND kind = 'main' AND ts < ? ORDER BY ts DESC, uuid`,
            )
            .all(provider, sessionId, untilMs)
            .map(row => ({
                provider: row.provider as UsageProvider,
                uuid: row.uuid as string,
                sessionId: row.session_id as string,
                kind: row.kind as TranscriptKind,
                timestamp: row.ts as number,
                trigger: row.trigger as string | null,
                preTokens: row.pre_tokens as number | null,
                postTokens: row.post_tokens as number | null,
            }));
    }

    /**
     * The span and size of the whole history, whatever range is shown, or of
     * one agent's part of it: its span before `untilMs`, and how many
     * requests are dated later.
     */
    coverage(untilMs = Number.MAX_SAFE_INTEGER, provider?: UsageProvider): StoreCoverage {
        // Every agent's, or one's: bound only where it is named, and where its
        // requests and limits are not all there are, for a scan of their times
        // costs half a walk of the key the agent leads, measured. A file of
        // another agent's can hold neither.
        const whole = provider === undefined || this.soleAgent(['requests', 'limit_hits']) === provider;
        const of = whole ? '' : 'WHERE provider = :provider';
        const and = whole ? '' : 'AND provider = :provider';
        const params: Record<string, number | string> = whole ? { until: untilMs } : { until: untilMs, provider };
        const requests = this.db
            .prepare(
                `SELECT min(ts) FILTER (WHERE ts < :until) AS start, max(ts) FILTER (WHERE ts < :until) AS newest,
                        count(*) AS n, count(*) FILTER (WHERE ts >= :until) AS ahead
                 FROM requests ${of}`,
            )
            .get(params) as { start: number | null; newest: number | null; n: number; ahead: number };
        // A limit reached before the first request starts the history too, and one after the last ends it.
        const limits = this.db.prepare(`SELECT min(ts) AS start, max(ts) AS newest FROM limit_hits WHERE ts < :until ${and}`).get(params) as {
            start: number | null;
            newest: number | null;
        };
        const files = this.db
            .prepare(
                `SELECT count(*) AS n, coalesce(sum(oversize_lines), 0) AS oversize, coalesce(sum(malformed_lines), 0) AS malformed FROM files ${provider === undefined ? '' : 'WHERE provider = :provider'}`,
            )
            .get(provider === undefined ? {} : { provider }) as { n: number; oversize: number; malformed: number };
        return {
            start: requests.start === null || limits.start === null ? (requests.start ?? limits.start) : Math.min(requests.start, limits.start),
            newest: requests.newest === null || limits.newest === null ? (requests.newest ?? limits.newest) : Math.max(requests.newest, limits.newest),
            requests: requests.n,
            ahead: requests.ahead,
            files: files.n,
            oversizeLines: files.oversize,
            malformedLines: files.malformed,
        };
    }

    compactions(sinceMs = 0, untilMs = Number.MAX_SAFE_INTEGER): Compaction[] {
        return this.db
            .prepare('SELECT provider, uuid, session_id, kind, ts, trigger, pre_tokens, post_tokens FROM compactions WHERE ts >= ? AND ts < ? ORDER BY ts, provider, uuid')
            .all(sinceMs, untilMs)
            .map(row => ({
                provider: row.provider as UsageProvider,
                uuid: row.uuid as string,
                sessionId: row.session_id as string,
                kind: row.kind as TranscriptKind,
                timestamp: row.ts as number,
                trigger: row.trigger as string | null,
                preTokens: row.pre_tokens as number | null,
                postTokens: row.post_tokens as number | null,
            }));
    }

    limitHits(sinceMs = 0, untilMs = Number.MAX_SAFE_INTEGER): LimitHit[] {
        const owners = this.owners();
        return this.db
            .prepare('SELECT provider, uuid, session_id, ts, limit_type, resets_at, owner FROM limit_hits WHERE ts >= ? AND ts < ? ORDER BY ts, provider, uuid')
            .all(sinceMs, untilMs)
            .map(row => ({
                provider: row.provider as UsageProvider,
                uuid: row.uuid as string,
                sessionId: row.session_id as string,
                timestamp: row.ts as number,
                limitType: row.limit_type as string,
                resetsAt: row.resets_at as number | null,
                owner: row.owner === null ? null : (owners.get(row.owner as number) ?? null),
            }));
    }

    /** Every account and organization by its row's id: what a request's owner names. */
    private owners(): Map<number, SessionOwner> {
        return new Map(
            this.db
                .prepare('SELECT id, account_uuid, organization_uuid FROM accounts')
                .all()
                .map(row => [row.id as number, ownerOf(row)]),
        );
    }

    /**
     * How the reads by session go now (see `SessionKeying`): by id where one
     * agent's rows are all the tables they group or match hold.
     */
    private sessionKeying(): SessionKeying {
        const sole = this.soleAgent(BY_SESSION);
        const agentColumn = sole === null ? 'provider, ' : '';
        return {
            agentColumn,
            key: sole === null ? '(provider, session_id)' : 'session_id',
            switched: switchedSessions(agentColumn),
            sameSession: table => `${sole === null ? `o.provider = ${table}.provider AND ` : ''}o.session_id = ${table}.session_id`,
            agentOf: row => sole ?? (row.provider as UsageProvider),
        };
    }

    /**
     * The one agent whose rows `tables` hold, where they hold one agent's
     * alone; else null. Asked only on the snapshot of the statements it
     * shapes, in a read or a transaction, as a report reads: else another
     * window's commit could land between.
     */
    private soleAgent(tables: readonly string[]): UsageProvider | null {
        const held = this.db.isTransaction ? Object.values(this.db.prepare(agentsHeld(tables)).get() ?? {}).filter(agent => agent !== null) : [];
        return new Set(held).size === 1 ? (held[0] as UsageProvider) : null;
    }

    /**
     * Keep the names Claude Code's configuration gives `accounts` now, each
     * replacing the one kept for its account and organization, so that an
     * account keeps its name once Claude Code has signed out of it. Call
     * inside `transaction`.
     */
    rememberAccounts(provider: UsageProvider, accounts: Iterable<AccountName>, namedTs: number): void {
        this.assertWritable();
        const upsert = this.db.prepare(
            `INSERT INTO accounts (provider, account_uuid, organization_uuid, email, organization_name, named_ts)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (provider, account_uuid, organization_uuid) DO UPDATE SET
                 email = coalesce(excluded.email, accounts.email),
                 organization_name = coalesce(excluded.organization_name, accounts.organization_name),
                 named_ts = max(excluded.named_ts, coalesce(accounts.named_ts, 0))`,
        );
        for (const a of accounts) {
            upsert.run(provider, a.accountUuid, a.organizationUuid ?? '', a.email, a.organizationName, namedTs);
        }
    }

    /** The names kept for an agent's accounts, the most lately given first. */
    accountNames(provider: UsageProvider): AccountName[] {
        return this.db
            .prepare(
                `SELECT account_uuid, organization_uuid, email, organization_name FROM accounts
                 WHERE provider = ? AND named_ts IS NOT NULL ORDER BY named_ts DESC, account_uuid, organization_uuid`,
            )
            .all(provider)
            .map(row => ({
                accountUuid: row.account_uuid as string,
                organizationUuid: (row.organization_uuid as string) || null,
                email: row.email as string | null,
                organizationName: row.organization_name as string | null,
            }));
    }

    /**
     * Give each account and organization the history's requests were made
     * with, and that has none yet, its numbers (see `numberAccounts` in
     * accounts.ts): in the order they were first used, so that those first
     * seen together are numbered by first use. A number once given is kept,
     * so an account's never changes as more come, as an older session is
     * resumed under a newer account, or as an account's sessions go. Call
     * inside `transaction`.
     *
     * @returns how many were numbered.
     */
    numberAccounts(provider: UsageProvider): number {
        this.assertWritable();
        const used = this.usedAccounts(provider);
        const given = numberAccounts(this.accountNumbers(provider), used.map(a => a.owner));
        const number = this.db.prepare('UPDATE accounts SET ordinal = ?, organization_ordinal = ? WHERE id = ?');
        for (const a of used) {
            const n = given.get(ownerKey(a.owner));
            if (n) {
                number.run(n.ordinal, n.organization, a.id);
            }
        }
        return given.size;
    }

    /** Whether some account a request was made with has no number yet: a read, before `numberAccounts` writes. */
    hasUnnumberedAccounts(provider: UsageProvider): boolean {
        // Most passes find every account numbered: a look at the accounts alone says so.
        const unnumbered = this.db.prepare('SELECT EXISTS (SELECT 1 FROM accounts WHERE provider = ? AND ordinal IS NULL) AS any').get(provider) as { any: number };
        return unnumbered.any === 1 && this.usedAccounts(provider).some(a => a.ordinal === null);
    }

    /**
     * Every account and organization the history's requests were made with,
     * as its sessions' owners say: each session's first owner, once the
     * session has a request, a request or limit hit followed it, or the
     * session reached a limit that records no owner, which a report gives it;
     * and every later one a request or limit hit followed: with when it was
     * first used, by first use. A session's first owner is used from the
     * first of its session's first request (those before any owner record
     * are its), the request or limit after its change, and its first limit
     * that records no owner; a later one from the request or limit after its
     * change. As `usedOwners` and `accountsSeen` in report.ts.
     */
    private usedAccounts(provider: UsageProvider): { id: number; owner: SessionOwner; ordinal: number | null }[] {
        if (OWNERS_ON_ROWS.has(provider)) {
            return this.usedRowOwners(provider);
        }
        return this.db
            .prepare(
                `SELECT a.id, a.ordinal, a.account_uuid, a.organization_uuid,
                        min(CASE WHEN o.n = 1
                                 THEN min(coalesce(s.first_ts, o.since_ts, h.ts), coalesce(o.since_ts, s.first_ts, h.ts), coalesce(h.ts, s.first_ts, o.since_ts))
                                 ELSE o.since_ts END) AS first_used
                 FROM (
                     SELECT owner, session_id, since_ts,
                            row_number() OVER (PARTITION BY session_id ORDER BY since_ts IS NULL, since_ts, retired = 0, retired, file, offset) AS n
                     FROM owner_changes WHERE provider = :provider
                 ) AS o
                 JOIN accounts a ON a.id = o.owner
                 LEFT JOIN sessions s ON s.provider = :provider AND s.session_id = o.session_id
                 LEFT JOIN (SELECT session_id, min(ts) AS ts FROM limit_hits WHERE provider = :provider AND owner IS NULL GROUP BY session_id) h
                        ON h.session_id = o.session_id
                 WHERE (o.n = 1 AND (s.first_ts IS NOT NULL OR o.since_ts IS NOT NULL OR h.ts IS NOT NULL)) OR (o.n > 1 AND o.since_ts IS NOT NULL)
                 GROUP BY a.id
                 ORDER BY first_used IS NULL, first_used, a.account_uuid, a.organization_uuid`,
            )
            .all({ provider })
            .map(row => ({ id: row.id as number, owner: ownerOf(row), ordinal: row.ordinal as number | null }));
    }

    /**
     * Every account an agent's requests and limits record they were made
     * with, as Codex's rows do, with when it was first used, by first use.
     */
    private usedRowOwners(provider: UsageProvider): { id: number; owner: SessionOwner; ordinal: number | null }[] {
        return this.db
            .prepare(
                `SELECT a.id, a.ordinal, a.account_uuid, a.organization_uuid, min(u.ts) AS first_used
                 FROM (
                     SELECT owner, min(ts) AS ts FROM requests WHERE provider = :provider AND owner IS NOT NULL GROUP BY owner
                     UNION ALL
                     SELECT owner, min(ts) AS ts FROM limit_hits WHERE provider = :provider AND owner IS NOT NULL GROUP BY owner
                 ) AS u
                 JOIN accounts a ON a.id = u.owner
                 GROUP BY a.id
                 ORDER BY first_used, a.account_uuid, a.organization_uuid`,
            )
            .all({ provider })
            .map(row => ({ id: row.id as number, owner: ownerOf(row), ordinal: row.ordinal as number | null }));
    }

    /**
     * Each account an agent's requests and limits before `until` record they
     * were made with, as Codex's rows do, and those that record none, as
     * null: in how many sessions, and when first and last. What the report
     * lists Codex's accounts by, whatever the range: none for an agent whose
     * rows record no account of their own.
     */
    accountUses(provider: UsageProvider, until: number): AccountUse[] {
        if (provider !== 'codex') {
            return [];
        }
        return this.db
            .prepare(CODEX_ACCOUNT_USES)
            .all({ until })
            .map(row => ({
                owner: row.account_uuid === null ? null : ownerOf(row),
                sessions: row.sessions as number,
                firstTs: row.first_ts as number,
                lastTs: row.last_ts as number,
            }));
    }

    /**
     * Keep `plan` as the plan of `owner`, one of `provider`'s accounts, where
     * the thread that reported it at `ts` is newer than the one that reported
     * the plan kept: whatever the order files are read in, an account's is
     * its newest thread's first, of the threads that used it, as only those
     * report one (see `readRollout`). Only an account a request or limit
     * recorded has a row to keep it in: a plan alone names no account used,
     * and would leave one never numbered. Call inside `transaction`, after
     * the same read's requests and limits are stored.
     */
    notePlan(provider: UsageProvider, owner: SessionOwner, plan: string, ts: number): void {
        this.assertWritable();
        this.db
            .prepare(
                `UPDATE accounts SET plan = :plan, plan_ts = :ts
                 WHERE provider = :provider AND account_uuid = :account AND organization_uuid = :organization AND (plan_ts IS NULL OR plan_ts < :ts)`,
            )
            .run({ plan, ts, provider, account: owner.accountUuid, organization: owner.organizationUuid ?? '' });
    }

    /** Each of an agent's accounts' plans, by key (see `accountKey`), where a read reported one. */
    accountPlans(provider: UsageProvider): Map<string, string> {
        return new Map(
            this.db
                .prepare('SELECT account_uuid, organization_uuid, plan FROM accounts WHERE provider = ? AND plan IS NOT NULL')
                .all(provider)
                .map(row => [`${row.account_uuid as string}/${row.organization_uuid as string}`, row.plan as string]),
        );
    }

    /** Each of an agent's accounts' numbers, by key (see `accountKey`), those with no session left included. */
    accountNumbers(provider: UsageProvider): Map<string, AccountNumber> {
        return new Map(
            this.db
                .prepare('SELECT account_uuid, organization_uuid, ordinal, organization_ordinal FROM accounts WHERE provider = ? AND ordinal IS NOT NULL')
                .all(provider)
                .map(row => [
                    `${row.account_uuid as string}/${row.organization_uuid as string}`,
                    { ordinal: row.ordinal as number, organization: row.organization_ordinal as number },
                ]),
        );
    }

    /**
     * Drop the rows read from `file` before re-reading it with a newer parser,
     * so that a change of key cannot leave its old rows behind as doubles.
     * Only while the file still holds every line they were read from: the
     * rows of lines since removed could never be read again.
     */
    deleteRequestsFromFile(provider: UsageProvider, file: string): void {
        this.assertWritable();
        this.db.prepare('DELETE FROM requests WHERE provider = ? AND file = (SELECT id FROM paths WHERE path = ?)').run(provider, file);
    }

    /** Remove the limit hits with these uuids: a read found them none (see `ReadResult.withdrawnLimitHits`). */
    deleteLimitHits(provider: UsageProvider, uuids: readonly string[]): void {
        if (uuids.length === 0) {
            return;
        }
        this.assertWritable();
        const remove = this.db.prepare('DELETE FROM limit_hits WHERE provider = ? AND uuid = ?');
        for (const uuid of uuids) {
            remove.run(provider, uuid);
        }
    }

    /** Every stored request, for the queries and the tests. */
    *requests(): IterableIterator<UsageRequest> {
        const all = `SELECT requests.*, paths.path, accounts.account_uuid, accounts.organization_uuid FROM requests
                     JOIN paths ON paths.id = requests.file LEFT JOIN accounts ON accounts.id = requests.owner
                     ORDER BY requests.provider, message_id`;
        for (const row of this.db.prepare(all).iterate()) {
            yield toRequest(row);
        }
    }

    getFile(provider: UsageProvider, filePath: string): FileCheckpoint | undefined {
        const row = this.db.prepare('SELECT * FROM files WHERE provider = ? AND path = ?').get(provider, filePath);
        return row ? toCheckpoint(row) : undefined;
    }

    /** Record how far `checkpoint.path` was read. Call in the same transaction as its rows. */
    putFile(checkpoint: FileCheckpoint): void {
        this.assertWritable();
        this.db
            .prepare(
                `INSERT OR REPLACE INTO files (
                    provider, path, root, kind, session_id, run_id, agent_id, project_dir, dev, ino,
                    size, mtime_ms, offset, tail_hash, parser_version, oversize_lines, malformed_lines,
                    newest_version, reader_state
                ) VALUES (
                    :provider, :path, :root, :kind, :sessionId, :runId, :agentId, :projectDir, :dev, :ino,
                    :size, :mtimeMs, :offset, :tailHash, :parserVersion, :oversizeLines, :malformedLines,
                    :newestVersion, :readerState
                )`,
            )
            .run({ ...checkpoint });
    }

    getReadGuard(provider: UsageProvider, filePath: string): ReadGuard | undefined {
        const row = this.db.prepare('SELECT * FROM read_guards WHERE provider = ? AND path = ?').get(provider, filePath);
        return row
            ? {
                  provider: row.provider as UsageProvider,
                  path: row.path as string,
                  inProgress: row.in_progress === 1,
                  crashCount: row.crash_count as number,
                  lastCrash: row.last_crash as number | null,
              }
            : undefined;
    }

    putReadGuard(guard: ReadGuard): void {
        this.assertWritable();
        this.db
            .prepare(
                `INSERT OR REPLACE INTO read_guards (provider, path, in_progress, crash_count, last_crash)
                 VALUES (:provider, :path, :inProgress, :crashCount, :lastCrash)`,
            )
            .run({ ...guard, inProgress: guard.inProgress ? 1 : 0 });
    }

    deleteReadGuard(provider: UsageProvider, filePath: string): void {
        this.assertWritable();
        this.db.prepare('DELETE FROM read_guards WHERE provider = ? AND path = ?').run(provider, filePath);
    }

    /** Bumped by every Clear, so a worker holding caches knows to drop them. */
    generation(): number {
        const row = this.db.prepare("SELECT value FROM meta WHERE key = 'store_generation'").get() as { value: string } | undefined;
        return row ? Number(row.value) : 0;
    }

    storeId(): string {
        return (this.db.prepare("SELECT value FROM meta WHERE key = 'store_id'").get() as { value: string }).value;
    }

    /**
     * Delete the history, in SQL on the connection every window shares.
     *
     * The file itself is never unlinked: on POSIX another window would go on
     * writing to the unlinked file, and Windows refuses to delete one that is
     * open. Nothing of the history is left readable on disk either: deleted
     * rows are overwritten (secure_delete), VACUUM returns the space when no
     * other window is busy with the database, and the write-ahead log, which
     * holds every page written since the last checkpoint, is folded into the
     * file and emptied. The copies beside it, which hold the same history,
     * are removed: a corrupt history set aside, an older one, the backup each
     * migration starts from.
     *
     * What another window holds off, a read the checkpoint waits for or a
     * copy it has open, is recorded in the history itself, and finished by
     * `finishClear` at the next request of whichever window uses it.
     *
     * @returns `settled`: false while another window's read holds the
     * checkpoint off; `copiesLeft`: the copies not removed yet.
     */
    clear(): { settled: boolean; copiesLeft: number } {
        const secure = (this.db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete;
        this.db.exec('PRAGMA secure_delete = ON');
        try {
            this.transaction(() => {
                for (const table of DATA_TABLES) {
                    this.db.exec(`DELETE FROM ${table}`);
                }
                // An import cut short leaves its lease, with this machine's name
                // and a pid; one running elsewhere takes it again at its next
                // file, and stops there, the history being cleared.
                this.db.exec('DELETE FROM lease');
                this.db.exec("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'store_generation'");
                this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('clear_pending', ?)").run(JSON.stringify(copiesBeside(this.file)));
            });
        } finally {
            this.db.exec(`PRAGMA secure_delete = ${secure === 2 ? 'FAST' : secure === 1 ? 'ON' : 'OFF'}`);
        }
        try {
            this.db.exec('VACUUM');
        } catch (error) {
            if (primaryCode(error) !== SQLITE_BUSY) {
                throw error;
            }
        }
        return this.finishClear();
    }

    /**
     * Finish the last Clear, as far as it can be now: remove the copies it
     * listed that are still there, and still copies, then fold the log into
     * the file and empty it. Cheap when there is nothing to finish: one
     * lookup.
     */
    finishClear(): { settled: boolean; copiesLeft: number } {
        const row = this.db.prepare("SELECT value FROM meta WHERE key = 'clear_pending'").get() as { value: string } | undefined;
        if (!row) {
            return { settled: true, copiesLeft: 0 };
        }
        const listed = pendingCopies(row.value);
        const folder = path.dirname(this.file);
        let copies: Set<string>;
        try {
            copies = new Set(copiesBeside(this.file));
        } catch {
            // Which copies are still there cannot be told now: all are kept for later.
            return { settled: false, copiesLeft: listed.length };
        }
        // Never the history in use now, which another window may have just started.
        let inUse: Set<string> | undefined;
        try {
            const current = currentHistory(folder);
            inUse = new Set(current === undefined ? [] : ownFiles(current));
        } catch {
            inUse = undefined;
        }
        const left = listed.filter(name => {
            if (!copies.has(name) || inUse?.has(name)) {
                // Gone already, or in use again: nothing to remove.
                return false;
            }
            if (inUse === undefined) {
                // Which history is in use cannot be told now: later.
                return true;
            }
            try {
                fs.unlinkSync(path.join(folder, name));
                return false;
            } catch (error) {
                // Open in another window, on Windows: removed once it lets go.
                return (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT';
            }
        });
        if (left.length > 0) {
            if (left.length !== listed.length) {
                this.db.prepare("UPDATE meta SET value = ? WHERE key = 'clear_pending'").run(JSON.stringify(left));
            }
        } else {
            this.db.exec("DELETE FROM meta WHERE key = 'clear_pending'");
        }
        const settled = this.checkpoint();
        if (!settled && left.length === 0) {
            // The checkpoint is still owed.
            this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('clear_pending', '[]')").run();
        }
        return { settled, copiesLeft: left.length };
    }

    /**
     * Fold the write-ahead log into the file and empty it. False while
     * another window's read holds it off: until then, the pages the last
     * Clear replaced are still in the file and the log.
     */
    checkpoint(): boolean {
        const result = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number } | undefined;
        return result?.busy !== 1;
    }

    /**
     * Record the history this one replaced, a corrupt one set aside, by its
     * name: every window, and every reload, says so while its file is there,
     * until Clear removes it.
     */
    markSetAside(name: string): void {
        this.assertWritable();
        this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('set_aside', ?)").run(name);
    }

    /**
     * The history this one replaced, while its file is still beside it; or
     * the newest one earlier builds set aside by renaming it, beside the
     * name they gave the history.
     */
    setAside(): string | undefined {
        let copies: string[];
        try {
            copies = copiesBeside(this.file);
        } catch {
            // Only a notice: told again at the next report.
            return undefined;
        }
        const row = this.db.prepare("SELECT value FROM meta WHERE key = 'set_aside'").get() as { value: string } | undefined;
        if (row && copies.includes(row.value)) {
            return row.value;
        }
        const renamed = `${path.basename(this.file)}.corrupt-`;
        return copies.filter(name => name.startsWith(renamed)).sort().pop();
    }

    /** Run `work` as one read, on one snapshot, whatever other windows commit meanwhile. */
    read<T>(work: () => T): T {
        this.db.exec('BEGIN');
        try {
            const result = work();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            if (this.db.isTransaction) {
                this.db.exec('ROLLBACK');
            }
            throw error;
        }
    }

    /**
     * Hold `role` (one importing window at a time), or keep holding it.
     *
     * Taken when it is free, when its heartbeat is older than
     * LEASE_TAKEOVER_MS, when its holder's process has exited on this host
     * (a pid means nothing on another one, as with a home on a network
     * filesystem), or when its holder runs an older parser.
     *
     * Never taken by an older parser than one that has held it before: a
     * window not reloaded after an update would otherwise read every file
     * again, its way, and the two windows would take turns undoing each
     * other's rows. See `outdated`.
     *
     * @returns whether `holder` now holds it.
     */
    acquireLease(role: string, holder: string, parserVersion: number): boolean {
        return this.transaction(() => {
            const newest = this.maxParserVersion();
            if (parserVersion < newest) {
                return false;
            }
            const now = this.now();
            const current = this.db.prepare('SELECT holder, host, pid, parser_version, heartbeat FROM lease WHERE role = ?').get(role) as
                | { holder: string; host: string; pid: number; parser_version: number; heartbeat: number }
                | undefined;
            const mine = current?.holder === holder;
            const free =
                !current ||
                now - current.heartbeat > LEASE_TAKEOVER_MS ||
                current.parser_version < parserVersion ||
                (current.host === os.hostname() && !this.isAlive(current.pid));
            if (!mine && !free) {
                return false;
            }
            this.db
                .prepare('INSERT OR REPLACE INTO lease (role, holder, host, pid, parser_version, heartbeat) VALUES (?, ?, ?, ?, ?, ?)')
                .run(role, holder, os.hostname(), process.pid, parserVersion, now);
            if (parserVersion > newest) {
                this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(NEWEST_PARSER, String(parserVersion));
            }
            return true;
        });
    }

    /** Whether a newer parser than `parserVersion` has written this history: then this one must not. */
    outdated(parserVersion: number): boolean {
        return parserVersion < this.maxParserVersion();
    }

    private maxParserVersion(): number {
        return newestParser(this.db);
    }

    /**
     * Undo what a pass of a build of 2.4.0 made before its release wrote
     * after this history was brought to this parser (see `completeSchema4`):
     * only one already under way then can have, before it next looked at
     * the lease, and only such builds write their parsers, every file of
     * which the undo leaves at another. Call inside `transaction`, holding
     * the import lease, before a pass.
     *
     * @returns whether it found any.
     */
    undoPrereleasePasses(): boolean {
        this.assertWritable();
        const found = this.db
            .prepare(`SELECT EXISTS (SELECT 1 FROM files WHERE ${PRERELEASE_AGENT} AND parser_version IN (${PRERELEASE_PARSERS})) AS any`)
            .get() as { any: number };
        if (found.any) {
            undoPrerelease(this.db, 'its sessions');
        }
        return found.any === 1;
    }

    /**
     * Forget all that was read of `provider`'s files, their requests,
     * limits, compactions, sessions and checkpoints, where a parser older
     * than `parser` checkpointed any: the pass that follows reads each file
     * again whole, into a history with nothing of the agent's, as a first
     * import does (see `AgentReader.forgetsBefore`). For an agent that
     * records no change of owner, as Codex. Its accounts stay, with their
     * numbers and plans: an account read again keeps its number. A history
     * whose newest parser is older has
     * every checkpoint at one; a history already at it has one only where a
     * window not yet updated wrote after this history was brought to it, and
     * no pass has read that file since. The rows of a file removed since go
     * with the rest, and so do those under a root the pass does not read,
     * until a pass reads it again. Call inside `transaction`, holding the
     * import lease, before a pass of every file that reads the agent.
     *
     * @returns whether it found any.
     */
    forgetReadsBefore(provider: UsageProvider, parser: number): boolean {
        this.assertWritable();
        const found = this.db.prepare('SELECT EXISTS (SELECT 1 FROM files WHERE provider = ? AND parser_version < ?) AS any').get(provider, parser) as {
            any: number;
        };
        if (found.any) {
            for (const table of ['requests', 'limit_hits', 'compactions', 'sessions', 'files']) {
                this.db.prepare(`DELETE FROM ${table} WHERE provider = ?`).run(provider);
            }
        }
        return found.any === 1;
    }

    releaseLease(role: string, holder: string): void {
        this.transaction(() => {
            this.db.prepare('DELETE FROM lease WHERE role = ? AND holder = ?').run(role, holder);
        });
    }

    private assertWritable(): void {
        if (this.readOnly) {
            throw Object.assign(new Error('The usage history was created by a newer LLM Tokenizer and is read-only here'), {
                errcode: SQLITE_READONLY,
            });
        }
    }
}

function toRequest(row: Record<string, unknown>): UsageRequest {
    return {
        provider: row.provider as UsageProvider,
        messageId: row.message_id as string,
        requestId: row.request_id as string | null,
        sessionId: row.session_id as string,
        kind: row.kind as TranscriptKind,
        isMain: row.is_main === 1,
        timestamp: row.ts as number,
        model: row.model as string,
        variant: row.variant as string | null,
        speed: row.speed as string | null,
        inferenceGeo: row.inference_geo as string | null,
        input: row.input as number | null,
        cacheCreation: row.cache_creation as number | null,
        cacheRead: row.cache_read as number | null,
        output: row.output as number | null,
        cacheWrite5m: row.cache_5m as number | null,
        cacheWrite1h: row.cache_1h as number | null,
        thinking: row.thinking as number | null,
        effort: row.effort as string | null,
        webSearchRequests: row.web_search as number | null,
        webFetchRequests: row.web_fetch as number | null,
        claudeCodeVersion: row.claude_code_version as string | null,
        agentId: row.agent_id as string | null,
        runId: row.run_id as string | null,
        file: row.path as string,
        byteOffset: row.byte_offset as number,
        parserVersion: row.parser_version as number,
        owner: typeof row.account_uuid === 'string' ? ownerOf(row) : null,
    };
}

/** An owner from a row's `account_uuid` and `organization_uuid`, the latter empty where it names none. */
function ownerOf(row: Record<string, unknown>): SessionOwner {
    return { accountUuid: row.account_uuid as string, organizationUuid: (row.organization_uuid as string | null) || null };
}

/** As `accountKey` makes it. */
function ownerKey(owner: SessionOwner): string {
    return `${owner.accountUuid}/${owner.organizationUuid ?? ''}`;
}

function toCheckpoint(row: Record<string, unknown>): FileCheckpoint {
    return {
        provider: row.provider as UsageProvider,
        path: row.path as string,
        root: row.root as string,
        kind: row.kind as TranscriptKind,
        sessionId: row.session_id as string | null,
        runId: row.run_id as string | null,
        agentId: row.agent_id as string | null,
        projectDir: row.project_dir as string,
        dev: row.dev as string | null,
        ino: row.ino as string | null,
        size: row.size as number,
        mtimeMs: row.mtime_ms as number,
        offset: row.offset as number,
        tailHash: row.tail_hash as string | null,
        parserVersion: row.parser_version as number,
        oversizeLines: row.oversize_lines as number,
        malformedLines: row.malformed_lines as number,
        newestVersion: row.newest_version as string | null,
        // A history a newer build migrated past this schema may have none.
        readerState: (row.reader_state as string | null | undefined) ?? null,
    };
}

/** The copy names a Clear left to remove, as it recorded them; anything else in the row is ignored. */
function pendingCopies(value: string): string[] {
    try {
        const names = JSON.parse(value) as unknown;
        return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && path.basename(name) === name) : [];
    } catch {
        return [];
    }
}

function alive(options: OpenOptions): (pid: number) => boolean {
    return options.isAlive ?? processAlive;
}

/** Whether `pid` runs on this machine: signal 0 checks without signalling. */
function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // It exists, but belongs to someone else.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** SQLite's primary result code from an error `node:sqlite` threw, if any. */
function primaryCode(error: unknown): number | undefined {
    const code = (error as { errcode?: unknown } | null)?.errcode;
    return typeof code === 'number' ? code & 0xff : undefined;
}

/** Linux's magic numbers for the filesystems WAL cannot be trusted on. */
const NETWORK_FILESYSTEMS = new Set([
    0x6969, // NFS
    0x517b, // SMB
    0xff534d42, // CIFS
    0xfe534d42, // SMB2
]);

function onNetworkFilesystem(directory: string): boolean {
    if (process.platform !== 'linux') {
        return false;
    }
    try {
        return NETWORK_FILESYSTEMS.has(fs.statfsSync(directory).type);
    } catch {
        return false;
    }
}

function userVersion(db: DatabaseSync): number {
    return Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
}

/**
 * The copy of the store a migration starts from, made whole or not at all.
 * VACUUM INTO writes it under a name of its own, and only a whole copy then
 * takes the backup's name: written there at once, a copy cut short by a full
 * disk or a crash was taken for the backup at the next attempt. A copy
 * another window made at the same moment, under that name first, is the
 * backup; one a crash left under its own name is a copy beside the history,
 * which Clear removes.
 */
function backUp(db: DatabaseSync, target: string): void {
    if (fs.existsSync(target)) {
        return;
    }
    const partial = `${target}.${randomBytes(6).toString('hex')}`;
    try {
        db.exec(`VACUUM INTO ${sqlString(partial)}`);
        linkWhole(partial, target);
    } finally {
        removeQuietly(partial);
    }
}

/**
 * Give back what a migration left behind. Schema 3 builds the requests table
 * anew, which leaves the old one's pages free, and only VACUUM returns them:
 * on 229,000 requests, 154 MB with 77 MB free became 75 MB. The new table
 * and the file VACUUM writes both pass through the log, which only a
 * checkpoint that truncates it empties. Only space: while another window
 * writes, the free pages are filled as the history grows instead, and a
 * checkpoint another window's read holds off is owed as a Clear's is, and
 * done by whichever window comes next.
 */
function compact(db: DatabaseSync): void {
    try {
        db.exec('VACUUM');
    } catch {
        // Busy, or short of room for the copy VACUUM builds: kept as migrated.
    }
    try {
        const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number } | undefined;
        if (result?.busy === 1) {
            db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('clear_pending', '[]')").run();
        }
    } catch {
        // The log is emptied at the next Clear instead.
    }
}

function sqlString(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

/** A short synchronous wait, which a worker thread may afford. */
function sleep(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
