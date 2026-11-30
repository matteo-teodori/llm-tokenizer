import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { StatementSync } from 'node:sqlite';

import { dedupe } from '../../src/usage/accounting';
import { totalsOf } from '../../src/usage/aggregate';
import { createHistory, publishHistory, resolveHistory } from '../../src/usage/historyFiles';
import { queryReport } from '../../src/usage/queries';
import { ownerAt } from '../../src/usage/report';
import { CODEX_ACCOUNT_USES, LEASE_TAKEOVER_MS, SCHEMA_VERSION, UsageStore, loadSqlite, type FileCheckpoint, type OpenResult } from '../../src/usage/store';
import { PARSER_VERSION } from '../../src/usage/lines';
import { CODEX_ROWS_SINCE } from '../../src/usage/codex';
import { UNRECORDED_MODEL } from '../../src/usage/modelIds';
import { OWNERS_SINCE } from '../../src/usage/transcripts';
import type { SessionOwner, UsageRequest } from '../../src/usage/types';

const sqlite = loadSqlite();

function req(overrides: Partial<UsageRequest> = {}): UsageRequest {
    return {
        provider: 'claude-code',
        messageId: 'msg_1',
        requestId: 'req_1',
        sessionId: 'session-a',
        kind: 'main',
        isMain: true,
        timestamp: Date.UTC(2026, 9, 9, 10, 0),
        model: 'claude-opus-5-5',
        variant: null,
        speed: null,
        inferenceGeo: null,
        input: 0,
        cacheCreation: 0,
        cacheRead: 0,
        output: 0,
        cacheWrite5m: null,
        cacheWrite1h: null,
        thinking: null,
        effort: null,
        webSearchRequests: null,
        webFetchRequests: null,
        claudeCodeVersion: '2.1.292',
        agentId: null,
        runId: null,
        file: '/root/projects/p/session-a.jsonl',
        byteOffset: 0,
        parserVersion: 1,
        owner: null,
        ...overrides,
    };
}

function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function ready(result: OpenResult): UsageStore {
    assert.strictEqual(result.status, 'ready', JSON.stringify(result));
    return result.store;
}

/**
 * Turn the history at `file`, made by this build, into one as a build at
 * `schema` left it, every row kept: each request with its transcript's path
 * in full, under the four indexes it had, and at schema 1 without its speed
 * or where it ran. The newest parser to hold the lease is where those builds
 * kept it.
 */
/** Whether the history at `file` indexes Codex's requests by account (see `CODEX_ACCOUNT_USES`). */
function codexUsesIndexed(file: string): boolean {
    assert.ok(sqlite, 'this runtime has no node:sqlite');
    const raw = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
        return raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'requests_codex_uses'").get() !== undefined;
    } finally {
        raw.close();
    }
}

function asSchema(file: string, schema: 1 | 2 | 3 | 4 | 5): void {
    assert.ok(sqlite, 'this runtime has no node:sqlite');
    const db = new sqlite.DatabaseSync(file);
    // Schemas 6 and 5 only added to the one before, and schema 4 to schema 3.
    const before6 = 'DROP INDEX requests_codex_uses; ALTER TABLE accounts DROP COLUMN plan; ALTER TABLE accounts DROP COLUMN plan_ts;';
    if (schema === 5) {
        try {
            db.exec(`BEGIN; ${before6} PRAGMA user_version = 5; COMMIT;`);
        } finally {
            db.close();
        }
        return;
    }
    const before5 = `${before6} ALTER TABLE files DROP COLUMN reader_state;`;
    if (schema === 4) {
        try {
            db.exec(`BEGIN; ${before5} PRAGMA user_version = 4; COMMIT;`);
        } finally {
            db.close();
        }
        return;
    }
    const before4 = `
        ${before5}
        DROP TRIGGER clear_accounts;
        DROP TABLE accounts;
        DROP TABLE owner_changes;
        ALTER TABLE requests DROP COLUMN owner;
        ALTER TABLE limit_hits DROP COLUMN owner;`;
    if (schema === 3) {
        try {
            db.exec(`BEGIN; ${before4} PRAGMA user_version = 3; COMMIT;`);
        } finally {
            db.close();
        }
        return;
    }
    try {
        db.exec(`
            BEGIN;
            ${before4}
            DROP TRIGGER clear_paths;
            CREATE TABLE old_requests (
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
            INSERT INTO old_requests
            SELECT r.provider, r.message_id, r.parser_version, p.path, r.byte_offset, r.is_main, r.complete, r.ts,
                   r.session_id, r.kind, r.model, r.variant, r.input, r.cache_creation, r.cache_read, r.output,
                   r.cache_5m, r.cache_1h, r.thinking, r.effort, r.web_search, r.web_fetch, r.request_id,
                   r.claude_code_version, r.agent_id, r.run_id
            FROM requests r JOIN paths p ON p.id = r.file;
            ${
                schema === 2
                    ? `ALTER TABLE old_requests ADD COLUMN speed TEXT;
                       ALTER TABLE old_requests ADD COLUMN inference_geo TEXT;
                       UPDATE old_requests SET (speed, inference_geo) = (
                           SELECT speed, inference_geo FROM requests r
                           WHERE r.provider = old_requests.provider AND r.message_id = old_requests.message_id);`
                    : ''
            }
            DROP TABLE requests;
            DROP TABLE paths;
            ALTER TABLE old_requests RENAME TO requests;
            CREATE INDEX requests_ts ON requests (ts);
            CREATE INDEX requests_session ON requests (session_id);
            CREATE INDEX requests_request_id ON requests (request_id);
            CREATE INDEX requests_file ON requests (file);
            DELETE FROM meta WHERE key = 'max_parser_version';
            UPDATE meta SET key = 'max_parser_version' WHERE key = 'newest_parser';
            PRAGMA user_version = ${schema};
            COMMIT;
        `);
    } finally {
        db.close();
    }
}

/**
 * `node:sqlite`, but right after the first read of a history's version,
 * `meanwhile` runs, as another window would between this one's read and the
 * write lock it then takes.
 */
function racing(meanwhile: () => void): { sqlite: NonNullable<typeof sqlite>; raced: () => boolean } {
    assert.ok(sqlite, 'this runtime has no node:sqlite');
    let raced = false;
    class Racing extends sqlite.DatabaseSync {
        override prepare(sql: string): StatementSync {
            const statement = super.prepare(sql);
            if (raced || sql !== 'PRAGMA user_version') {
                return statement;
            }
            raced = true;
            const read = statement.get();
            meanwhile();
            return { get: () => read } as unknown as StatementSync;
        }
    }
    return { sqlite: { ...sqlite, DatabaseSync: Racing }, raced: () => raced };
}

suite('usage history store', () => {
    let dir: string;
    let file: string;
    const opened: UsageStore[] = [];

    function open(options = {}): OpenResult {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const result = UsageStore.open(sqlite, file, options);
        if (result.status !== 'failed' && result.status !== 'corrupt') {
            opened.push(result.store);
        }
        return result;
    }

    setup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-usage-'));
        file = path.join(dir, 'claude-code-usage', 'usage.sqlite');
    });

    teardown(() => {
        for (const store of opened.splice(0)) {
            try {
                store.close();
            } catch {
                // Already closed by the test.
            }
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('a new history opens in WAL mode at the current schema', () => {
        const result = open();
        const store = ready(result);
        assert.strictEqual(result.status === 'ready' && result.journal, 'wal');
        assert.strictEqual(store.generation(), 0);
        assert.match(store.storeId(), /^[0-9a-z]+-[0-9a-z]+$/);
        assert.ok(fs.existsSync(file));
        assert.strictEqual(SCHEMA_VERSION, 6);
    });

    test("a transcript's path is kept once, not in every request read from it", () => {
        // In every row and again in the index on it, the path was half the
        // history: 771 bytes a request on one heavy user's transcripts.
        const store = ready(open());
        const marker = 'Path-Marker-0xFACADE';
        const transcript = `/root/projects/-Users-someone-${marker}/session-a.jsonl`;
        store.transaction(() =>
            store.upsertRequests(Array.from({ length: 300 }, (_, i) => req({ messageId: `m${i}`, requestId: `r${i}`, file: transcript, byteOffset: i * 1000 }))),
        );
        assert.ok(store.checkpoint());
        const bytes = fs.readFileSync(file);
        let copies = 0;
        for (let at = bytes.indexOf(marker); at !== -1; at = bytes.indexOf(marker, at + 1)) {
            copies++;
        }
        // Its row in paths, and that row's entry in the index on them.
        assert.strictEqual(copies, 2);
        assert.ok([...store.requests()].every(r => r.file === transcript));
    });

    test('the upsert keeps the record the comparator prefers, in any order', () => {
        // The SQL twin of accounting.ts, against the JavaScript one. Paths
        // include a BMP and an astral character, which UTF-16 and UTF-8 order
        // differently.
        const store = ready(open());
        const random = seeded(4242);
        const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];

        const everything: UsageRequest[] = [];
        for (let round = 0; round < 150; round++) {
            const batch = Array.from({ length: 6 }, () =>
                req({
                    messageId: `m${round}-${pick([1, 2, 3])}`,
                    parserVersion: pick([1, 1, 2]),
                    isMain: pick([true, false]),
                    cacheRead: pick([0, 5, null]),
                    output: pick([null, 0, 7, 7, 30]),
                    model: pick(['claude-opus-5-5', UNRECORDED_MODEL]),
                    file: pick(['/r/a.jsonl', '/r/b.jsonl', '/r/\uffff.jsonl', '/r/\u{10000}.jsonl']),
                    byteOffset: pick([0, 10, 20]),
                }),
            );
            everything.push(...batch);
            store.transaction(() => store.upsertRequests(batch));
        }

        const byId = (a: UsageRequest, b: UsageRequest) => (a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0);
        const expected = [...dedupe(everything).values()].sort(byId);
        assert.ok(expected.length > 100);
        assert.deepStrictEqual([...store.requests()].sort(byId), expected);
    });

    test('the oracle survives the store, re-imported and reordered', () => {
        const store = ready(open());
        const oracle = [
            req({ messageId: 'R1', input: 120, cacheRead: 800, cacheCreation: 50, output: 20, byteOffset: 0 }),
            req({ messageId: 'R1', input: 120, cacheRead: 800, cacheCreation: 50, output: 60, byteOffset: 900 }),
            req({ messageId: 'R2', input: 70, cacheRead: 100, cacheCreation: 10, output: 30, byteOffset: 1800 }),
        ];
        store.transaction(() => store.upsertRequests([...oracle].reverse()));
        store.transaction(() => store.upsertRequests(oracle));
        const totals = totalsOf(store.requests());
        assert.deepStrictEqual(
            [totals.input, totals.cacheRead, totals.cacheCreation, totals.output, totals.processed, totals.coverage.requests],
            [190, 900, 60, 90, 1_240, 2],
        );
    });

    test('an unknown counter stays unknown, not zero', () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ cacheRead: null, thinking: null, output: 4 })]));
        const [row] = [...store.requests()];
        assert.strictEqual(row.cacheRead, null);
        assert.strictEqual(row.thinking, null);
        assert.strictEqual(totalsOf([row]).provenance, 'partial');
    });

    test('a newer parser replaces older rows, and an older one never replaces newer', () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ parserVersion: 2, output: 1 })]));
        store.transaction(() => store.upsertRequests([req({ parserVersion: 1, output: 999 })]));
        assert.strictEqual([...store.requests()][0].output, 1, 'an older parser overwrote a newer row');

        // A bump re-reads a file: its old rows go first, so a changed key
        // cannot leave doubles behind.
        store.transaction(() => {
            store.deleteRequestsFromFile('claude-code', req().file);
            store.upsertRequests([req({ messageId: 'msg_1b', parserVersion: 3, output: 5 })]);
        });
        assert.deepStrictEqual([...store.requests()].map(r => r.messageId), ['msg_1b']);
    });

    test('a checkpoint reads back as written, a 64-bit file id included', () => {
        const store = ready(open());
        const checkpoint: FileCheckpoint = {
            provider: 'claude-code',
            path: '/root/projects/p/session-a.jsonl',
            root: '/root',
            kind: 'main',
            sessionId: 'session-a',
            runId: null,
            agentId: null,
            projectDir: 'p',
            dev: '16777220',
            // Past 2^63: as a number, SQLite refused it, and anything past
            // 2^53 could not be read back.
            ino: '18446744073709551557',
            size: 2048,
            mtimeMs: 1_791_000_000_000,
            offset: 2000,
            tailHash: 'abc123',
            parserVersion: 1,
            oversizeLines: 1,
            malformedLines: 2,
            newestVersion: '2.1.292',
            readerState: '{"total":[1,2]}',
        };
        store.transaction(() => store.putFile(checkpoint));
        assert.deepStrictEqual(store.getFile('claude-code', checkpoint.path), checkpoint);
        assert.strictEqual(store.getFile('claude-code', '/elsewhere.jsonl'), undefined);
    });

    test('Clear empties the history, bumps the generation, and keeps the file', () => {
        const store = ready(open());
        store.transaction(() => {
            store.upsertRequests([req()]);
            store.putFile({
                provider: 'claude-code', path: '/f', root: '/r', kind: 'main', sessionId: 's', runId: null, agentId: null,
                projectDir: 'p', dev: null, ino: null, size: 1, mtimeMs: 1, offset: 1, tailHash: null, parserVersion: 1,
                oversizeLines: 0, malformedLines: 0, newestVersion: null, readerState: null,
            });
            store.putReadGuard({ provider: 'claude-code', path: '/f', inProgress: true, crashCount: 1, lastCrash: 1 });
        });
        const id = store.storeId();
        store.clear();
        assert.strictEqual([...store.requests()].length, 0);
        assert.strictEqual(store.getFile('claude-code', '/f'), undefined);
        assert.strictEqual(store.getReadGuard('claude-code', '/f'), undefined);
        assert.strictEqual(store.generation(), 1);
        assert.strictEqual(store.storeId(), id, 'Clear made a new store rather than emptying this one');
        assert.ok(fs.existsSync(file), 'the database file was removed');
    });

    test('Clear removes the copies set aside beside the history too, and nothing else', () => {
        const store = ready(open());
        // A history set aside with its journal, an older version's corrupt
        // copy, and a migration's backup.
        const folder = path.dirname(file);
        const copies = [path.join(folder, 'usage-0a1b2c3d4e.sqlite'), path.join(folder, 'usage-0a1b2c3d4e.sqlite-wal'), `${file}.corrupt-1791000000000`, `${file}.bak-v0`];
        const others = [`${file}.notes`, path.join(folder, 'other.sqlite.corrupt-1'), path.join(folder, 'usage.current'), path.join(dir, 'usage.sqlite.bak-v0')];
        for (const f of [...copies, ...others]) {
            // The pointer names this history.
            fs.writeFileSync(f, f.endsWith('usage.current') ? 'usage.sqlite' : 'x');
        }
        assert.ok(copies.every(f => fs.existsSync(f)));
        store.clear();
        assert.deepStrictEqual(copies.filter(f => fs.existsSync(f)), [], 'a copy of the history was kept');
        assert.deepStrictEqual(others.filter(f => !fs.existsSync(f)), [], 'a file that is not a copy was removed');
        // Its own journal is not a copy: the history still works.
        store.transaction(() => store.upsertRequests([req()]));
        assert.strictEqual([...store.requests()].length, 1);
    });

    test('Clear never removes the history another window has just started in its place', () => {
        const store = ready(open());
        const folder = path.dirname(file);
        // Started after this window found its history, before its Clear removed the copies.
        const theirs = createHistory(folder);
        assert.strictEqual(publishHistory(folder, theirs, resolveHistory(folder).pointer), theirs);
        fs.writeFileSync(`${file}.bak-v0`, 'x');
        assert.deepStrictEqual(store.clear(), { settled: true, copiesLeft: 0 });
        assert.deepStrictEqual([fs.existsSync(theirs), fs.existsSync(`${file}.bak-v0`)], [true, false]);
    });

    /** Files in the history's folder whose bytes hold `marker`. */
    function holding(marker: string): string[] {
        const folder = path.dirname(file);
        return fs.readdirSync(folder).filter(name => fs.statSync(path.join(folder, name)).isFile() && fs.readFileSync(path.join(folder, name)).includes(marker));
    }

    /** `n` requests whose model id and transcript carry `marker`, as text a recovery tool would find. */
    const marked = (marker: string, n: number) =>
        Array.from({ length: n }, (_, i) => req({ messageId: `m${i}`, requestId: `r${i}`, model: `${marker}-${i}`, file: `/root/projects/-${marker}/s${i % 4}.jsonl` }));

    test('Clear leaves nothing of the history readable on disk, while the history stays open', () => {
        // Another window's worker has it open too, idle, as a status item keeps it.
        const store = ready(open());
        const other = ready(open());
        store.transaction(() => store.upsertRequests(marked('Secret-Client-0xC0FFEE', 400)));
        assert.ok(holding('Secret-Client-0xC0FFEE').length > 0);
        assert.deepStrictEqual(store.clear(), { settled: true, copiesLeft: 0 });
        assert.deepStrictEqual(holding('Secret-Client-0xC0FFEE'), [], 'the deleted history is still on disk');
        assert.strictEqual([...other.requests()].length, 0);
    });

    test('a Clear in a build before this schema, which knows nothing of paths, leaves none of them on disk', () => {
        // A window not reloaded since the update, its history open since
        // before the migration: its Clear, as 2.2.0 runs it, empties the
        // tables it knows of, and bumps the generation.
        const store = ready(open());
        store.transaction(() => store.upsertRequests(marked('Secret-Project-0xD1CE', 40)));
        assert.ok(holding('Secret-Project-0xD1CE').length > 0);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const old = new sqlite.DatabaseSync(file);
        try {
            old.exec('PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
            for (const table of ['files', 'read_guards', 'requests', 'sessions', 'compactions', 'limit_hits']) {
                old.exec(`DELETE FROM ${table}`);
            }
            old.exec("DELETE FROM lease; UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'store_generation'");
            old.exec('COMMIT');
            old.exec('VACUUM');
            old.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        } finally {
            old.close();
        }
        assert.deepStrictEqual(holding('Secret-Project-0xD1CE'), [], "a transcript's path is still on disk");
        store.transaction(() => store.upsertRequests([req()]));
        assert.deepStrictEqual([...store.requests()].map(r => r.file), [req().file]);
    });

    test("a Clear another window's read holds off is finished, once that read ends, by whichever window comes next", () => {
        const store = ready(open({ busyTimeoutMs: 50 }));
        const reader = ready(open({ busyTimeoutMs: 50 }));
        store.transaction(() => store.upsertRequests(marked('Secret-Client-0xBEEF', 400)));
        reader.read(() => {
            // The read has begun: its snapshot holds the old pages.
            assert.strictEqual([...reader.requests()].length, 400);
            assert.strictEqual(store.clear().settled, false);
        });
        // The other window's own next request: it was told nothing, the history was.
        assert.deepStrictEqual(reader.finishClear(), { settled: true, copiesLeft: 0 });
        assert.deepStrictEqual(holding('Secret-Client-0xBEEF'), []);
        // Finished: nothing is left to do, in either window.
        assert.deepStrictEqual(store.finishClear(), { settled: true, copiesLeft: 0 });
    });

    test('a copy beside the history that cannot be removed leaves the Clear done; it is counted, and removed later', () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req()]));
        // A folder where a file was expected stands in for one held open elsewhere.
        fs.mkdirSync(`${file}.corrupt-1/inside`, { recursive: true });
        assert.deepStrictEqual(store.clear(), { settled: true, copiesLeft: 1 });
        assert.strictEqual([...store.requests()].length, 0);
        assert.deepStrictEqual(store.finishClear(), { settled: true, copiesLeft: 1 }, 'tried again, and counted again');
        // Let go of; and a copy set aside after the Clear, which is not the Clear's to remove.
        fs.rmSync(`${file}.corrupt-1`, { recursive: true });
        fs.writeFileSync(`${file}.corrupt-1`, 'x');
        fs.writeFileSync(`${file}.corrupt-2`, 'y');
        assert.deepStrictEqual(store.finishClear(), { settled: true, copiesLeft: 0 });
        assert.deepStrictEqual([fs.existsSync(`${file}.corrupt-1`), fs.existsSync(`${file}.corrupt-2`)], [false, true]);
        fs.writeFileSync(`${file}.corrupt-1`, 'x');
        store.finishClear();
        assert.ok(fs.existsSync(`${file}.corrupt-1`), 'a finished Clear went on removing files');
    });

    test('a copy an earlier build set aside by renaming it is named, the newest first, until Clear removes it', () => {
        const store = ready(open());
        assert.strictEqual(store.setAside(), undefined);
        fs.writeFileSync(`${file}.corrupt-1790000000000`, 'old');
        fs.writeFileSync(`${file}.corrupt-1791000000000`, 'older history, newer copy');
        assert.strictEqual(store.setAside(), 'usage.sqlite.corrupt-1791000000000');
        store.clear();
        assert.strictEqual(store.setAside(), undefined);
    });

    test("the latest main request, and what the session shows of its window, on that model alone", () => {
        const store = ready(open());
        const at = (minute: number) => Date.UTC(2026, 9, 9, 10) + minute * 60_000;
        let n = 0;
        const sent = (model: string, minute: number, context: number, extra: Partial<UsageRequest> = {}) => {
            n++;
            return req({ messageId: `m${n}`, requestId: `r${n}`, byteOffset: n, model, timestamp: at(minute), input: context, ...extra });
        };
        const latest = () => {
            const l = store.latestMainRequest('claude-code', 'session-a');
            return [l?.model, l?.variant, l?.input, l?.largestContext];
        };
        store.transaction(() =>
            store.upsertRequests([
                // Sonnet 4.6 in its larger window first, far past 200K.
                sent('claude-sonnet-4-6', 0, 300_000, { variant: '1m' }),
                // Then Opus 4.6: one record names [1m], the latest does not.
                sent('claude-opus-4-6', 1, 120_000, { variant: '1m' }),
                sent('claude-opus-4-6', 2, 90_000),
                // A subagent's, in the main file: its own context, never the session's.
                sent('claude-opus-4-6', 3, 400_000, { isMain: false }),
            ]),
        );
        assert.deepStrictEqual(latest(), ['claude-opus-4-6', '1m', 90_000, 120_000]);
        // Back on Sonnet, with no record naming [1m]: nothing from before Opus counts.
        store.transaction(() => store.upsertRequests([sent('claude-sonnet-4-6', 4, 50_000)]));
        assert.deepStrictEqual(latest(), ['claude-sonnet-4-6', null, 50_000, 50_000]);
        // A compaction's size before, since then, is a context the window held;
        // one while Opus ran says nothing of Sonnet's.
        const compaction = (uuid: string, minute: number, preTokens: number) => ({ provider: 'claude-code' as const, uuid, sessionId: 'session-a', kind: 'main' as const, timestamp: at(minute), trigger: 'auto', preTokens, postTokens: 1 });
        store.transaction(() => store.insertCompactions([compaction('on-opus', 1.5, 500_000), compaction('since', 5, 230_000)]));
        assert.deepStrictEqual(latest(), ['claude-sonnet-4-6', null, 50_000, 230_000]);
    });

    /** What the backup at `name` holds: its version, and each request's id and transcript. */
    function backedUp(name: string): unknown[] {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const backup = new sqlite.DatabaseSync(name, { readOnly: true });
        try {
            return [
                (backup.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
                backup.prepare('SELECT message_id, file FROM requests ORDER BY message_id').all().map(r => [r.message_id, r.file]),
            ];
        } finally {
            backup.close();
        }
    }

    test('a version 1 history gains the speed and where each request ran, then keeps each path once, after a backup, and keeps every row', () => {
        // Only development builds made one.
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ messageId: 'kept', input: 5 })]));
        store.close();
        opened.length = 0;
        asSchema(file, 1);

        const migrated = ready(open());
        assert.deepStrictEqual([...migrated.requests()].map(r => [r.messageId, r.input, r.speed, r.inferenceGeo, r.file]), [['kept', 5, null, null, req().file]]);
        migrated.transaction(() => migrated.upsertRequests([req({ messageId: 'new', requestId: 'req_2', speed: 'fast', inferenceGeo: 'us' })]));
        assert.deepStrictEqual([...migrated.requests()].map(r => [r.messageId, r.speed, r.inferenceGeo]).sort(), [['kept', null, null], ['new', 'fast', 'us']]);
        // Backed up only before the step that builds a table anew, as that
        // step found it: the steps that only add are undone whole if they fail.
        assert.ok(!fs.existsSync(`${file}.bak-v1`));
        assert.deepStrictEqual(backedUp(`${file}.bak-v2`), [2, [['kept', req().file]]]);
        assert.ok(!fs.existsSync(`${file}.bak-v3`));
    });

    test("a migration's backup is made whole or not at all: a copy cut short is never taken for it", () => {
        // VACUUM INTO wrote the backup under its own name, and one that a full
        // disk cut short was trusted as the backup at the next attempt.
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ messageId: 'kept' })]));
        store.close();
        opened.length = 0;
        asSchema(file, 2);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const prototype = sqlite.DatabaseSync.prototype as unknown as { exec: (this: unknown, sql: string) => void };
        const exec = prototype.exec;
        prototype.exec = function (this: unknown, sql: string) {
            exec.call(this, sql);
            const copy = /^VACUUM INTO '(.*)'$/.exec(sql)?.[1]?.replace(/''/g, "'");
            if (copy) {
                // Half written, then the disk was full.
                fs.truncateSync(copy, Math.floor(fs.statSync(copy).size / 2));
                throw Object.assign(new Error('database or disk is full'), { errcode: 13 });
            }
        };
        try {
            assert.strictEqual(open().status, 'failed');
        } finally {
            prototype.exec = exec;
        }
        const backups = () => fs.readdirSync(path.dirname(file)).filter(name => name.includes('.bak-v'));
        assert.deepStrictEqual(backups(), [], 'a copy cut short was left, or taken for the backup');
        // The next attempt makes it whole, and migrates.
        const migrated = ready(open());
        assert.deepStrictEqual([...migrated.requests()].map(r => r.messageId), ['kept']);
        assert.deepStrictEqual(backups(), [`${path.basename(file)}.bak-v2`]);
        const backup = new sqlite.DatabaseSync(`${file}.bak-v2`, { readOnly: true });
        try {
            assert.deepStrictEqual({ ...backup.prepare('PRAGMA quick_check').get() }, { quick_check: 'ok' });
            assert.deepStrictEqual(backup.prepare('SELECT message_id FROM requests').all().map(r => ({ ...r })), [{ message_id: 'kept' }]);
        } finally {
            backup.close();
        }
    });

    test('a version 2 history keeps every row, and each path once, after a backup; the file shrinks by what the paths took', () => {
        // As 2.2.0 left it. Paths whose order as bytes is not the order they
        // were first stored in, so that ids cannot stand in for them.
        const store = ready(open());
        const paths = ['/r/b.jsonl', '/r/a.jsonl', '/r/\u{10000}.jsonl', '/r/\uffff.jsonl'].map(p => `/Users/someone/.claude/projects/-Users-someone-dev-project${p}`);
        store.transaction(() =>
            store.upsertRequests(
                Array.from({ length: 2_000 }, (_, i) =>
                    req({ messageId: `m${i}`, requestId: `r${i}`, file: paths[i % 4], byteOffset: i, speed: i % 2 ? 'fast' : null, inferenceGeo: i % 3 ? 'us' : null }),
                ),
            ),
        );
        assert.ok(store.acquireLease('import', 'window-a', 7));
        const rows = [...store.requests()];
        store.close();
        opened.length = 0;
        asSchema(file, 2);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const vacuumed = new sqlite.DatabaseSync(file);
        vacuumed.exec('VACUUM');
        vacuumed.close();
        const before = fs.statSync(file).size;

        const migrated = ready(open());
        assert.deepStrictEqual([...migrated.requests()], rows);
        const raw = new sqlite.DatabaseSync(file, { readOnly: true });
        try {
            const one = (sql: string) => Object.values(raw.prepare(sql).get() ?? {})[0];
            assert.strictEqual(one('SELECT count(*) FROM paths'), 4);
            assert.strictEqual(one("SELECT count(*) FROM requests WHERE typeof(file) != 'integer'"), 0);
            // Nothing looked a request up by its request id; Codex's are indexed by account, as version 6 does.
            assert.deepStrictEqual(
                raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'requests' AND sql IS NOT NULL ORDER BY name").all().map(r => r.name),
                ['requests_codex_uses', 'requests_file', 'requests_session', 'requests_ts'],
            );
        } finally {
            raw.close();
        }
        // Compacted: the old table's pages given back, and the log emptied.
        const after = fs.statSync(file).size + (fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0);
        assert.ok(after < before * 0.7, `${after} bytes after migrating, ${before} before`);

        // The tie-break still goes by the path, as UTF-8 bytes: of two
        // records alike, the one whose path comes first, whatever its id.
        // This one is stored last, under the largest id.
        const first = '/Users/someone/.claude/projects/-Users-someone-dev-project/r/0.jsonl';
        migrated.transaction(() => migrated.upsertRequests([req({ messageId: 'm0', requestId: 'r0', file: first, byteOffset: 9 })]));
        migrated.transaction(() => migrated.upsertRequests([req({ messageId: 'm2', requestId: 'r2', file: paths[3], byteOffset: 0 })]));
        assert.deepStrictEqual(
            [...migrated.requests()].filter(r => r.messageId === 'm0' || r.messageId === 'm2').map(r => [r.messageId, r.file, r.byteOffset]),
            [['m0', first, 9], ['m2', paths[3], 0]],
        );
        // The newest parser to hold the lease still keeps an older one out.
        assert.deepStrictEqual([migrated.outdated(6), migrated.outdated(7)], [true, false]);
        // The backup is the history as it was.
        const backup = backedUp(`${file}.bak-v2`) as [number, string[][]];
        assert.deepStrictEqual([backup[0], backup[1].length, backup[1].find(r => r[0] === 'm1')], [2, 2_000, ['m1', paths[1]]]);
    });

    test('once a migration goes through, the backups earlier ones left go, and nothing else', () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ messageId: 'kept' })]));
        store.close();
        opened.length = 0;
        asSchema(file, 2);
        // What an earlier build left beside it, a backup a crash cut short, and another history's backup.
        const base = path.basename(file);
        for (const name of [`${base}.bak-v1`, `${base}.bak-v1.0123456789ab`, 'usage-0000000000000000000a.sqlite.bak-v1']) {
            fs.writeFileSync(path.join(path.dirname(file), name), 'a copy');
        }
        const migrated = ready(open());
        assert.deepStrictEqual([...migrated.requests()].map(r => r.messageId), ['kept']);
        assert.deepStrictEqual(
            fs.readdirSync(path.dirname(file)).filter(name => name.includes('.bak-v')).sort(),
            ['usage-0000000000000000000a.sqlite.bak-v1', `${base}.bak-v1.0123456789ab`, `${base}.bak-v2`],
        );
        // The one this migration started from is the history as it was.
        assert.deepStrictEqual(backedUp(`${file}.bak-v2`), [2, [['kept', req().file]]]);
    });

    test("a migration's log that another window's read holds on to is emptied at the next request", () => {
        // The table built anew passes through the log, as large as the table.
        const store = ready(open());
        store.transaction(() => store.upsertRequests(marked('Migrated-0xABBA', 2_000)));
        store.close();
        opened.length = 0;
        asSchema(file, 2);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const reader = new sqlite.DatabaseSync(file);
        let migrated: UsageStore;
        try {
            reader.exec('BEGIN');
            reader.prepare('SELECT count(*) FROM requests').get();
            migrated = ready(open({ busyTimeoutMs: 50 }));
        } finally {
            reader.exec('COMMIT');
            reader.close();
        }
        assert.ok(fs.statSync(`${file}-wal`).size > 0, 'the premise: the log was held');
        assert.deepStrictEqual(migrated.finishClear(), { settled: true, copiesLeft: 0 });
        assert.strictEqual(fs.statSync(`${file}-wal`).size, 0, 'the log was left as large as the table');
        assert.ok(fs.existsSync(`${file}.bak-v2`), "the migration's backup went with it");
    });

    test("a version 3 history gains each request's owner and account names, with no backup or compaction, and older backups go", () => {
        const store = ready(open());
        store.transaction(() => {
            store.upsertRequests([req({ messageId: 'kept' })]);
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: '/work', cwdTs: 1, projectDir: 'p', firstTs: 1, lastTs: 2 });
        });
        store.close();
        opened.length = 0;
        asSchema(file, 3);
        // What 2.2.1 and 2.3.0 left beside it, a backup cut short, and another history's backup.
        const beside = (name: string) => path.join(path.dirname(file), name);
        const base = path.basename(file);
        for (const name of [`${base}.bak-v1`, `${base}.bak-v2`, `${base}.bak-v2.0123456789ab`, 'usage-0000000000000000000a.sqlite.bak-v2']) {
            fs.writeFileSync(beside(name), 'a copy');
        }
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const prototype = sqlite.DatabaseSync.prototype as unknown as { exec: (this: unknown, sql: string) => void };
        const exec = prototype.exec;
        const statements: string[] = [];
        prototype.exec = function (this: unknown, sql: string) {
            statements.push(sql);
            exec.call(this, sql);
        };
        let migrated: UsageStore;
        try {
            migrated = ready(open());
        } finally {
            prototype.exec = exec;
        }
        assert.deepStrictEqual(statements.filter(sql => /VACUUM/.test(sql)), [], 'it only adds: nothing to back up or give back');
        assert.deepStrictEqual(
            fs.readdirSync(path.dirname(file)).filter(name => name.includes('.bak-v')).sort(),
            ['usage-0000000000000000000a.sqlite.bak-v2', `${base}.bak-v2.0123456789ab`],
        );
        assert.deepStrictEqual([...migrated.requests()].map(r => [r.messageId, r.owner]), [['kept', null]]);
        assert.deepStrictEqual(migrated.sessions().map(s => [s.sessionId, s.cwd, s.owners]), [['session-a', '/work', []]]);
        assert.deepStrictEqual(migrated.accountNames('claude-code'), []);
    });

    test("a version 4 history gains a reader's own state beside each checkpoint, with no backup or compaction, every row kept", () => {
        const store = ready(open());
        const checkpoint: FileCheckpoint = {
            provider: 'claude-code', path: '/root/projects/p/session-a.jsonl', root: '/root', kind: 'main', sessionId: 'session-a', runId: null,
            agentId: null, projectDir: 'p', dev: null, ino: null, size: 10, mtimeMs: 1, offset: 10, tailHash: null, parserVersion: PARSER_VERSION,
            oversizeLines: 0, malformedLines: 0, newestVersion: null, readerState: null,
        };
        store.transaction(() => {
            store.upsertRequests([req({ messageId: 'kept' })]);
            store.putFile(checkpoint);
        });
        store.close();
        opened.length = 0;
        asSchema(file, 4);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const prototype = sqlite.DatabaseSync.prototype as unknown as { exec: (this: unknown, sql: string) => void };
        const exec = prototype.exec;
        const statements: string[] = [];
        prototype.exec = function (this: unknown, sql: string) {
            statements.push(sql);
            exec.call(this, sql);
        };
        let migrated: UsageStore;
        try {
            migrated = ready(open());
        } finally {
            prototype.exec = exec;
        }
        assert.deepStrictEqual(statements.filter(sql => /VACUUM/.test(sql)), [], 'it only adds: nothing to back up or give back');
        assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter(name => name.includes('.bak-v')), []);
        assert.deepStrictEqual([...migrated.requests()].map(r => r.messageId), ['kept']);
        assert.deepStrictEqual(migrated.getFile('claude-code', checkpoint.path), checkpoint);
        // And the state a reader keeps is kept with the checkpoint from then on.
        migrated.transaction(() => migrated.putFile({ ...checkpoint, readerState: '{"thread":"t"}' }));
        assert.strictEqual(migrated.getFile('claude-code', checkpoint.path)?.readerState, '{"thread":"t"}');
    });

    const A = { accountUuid: 'a', organizationUuid: 'o' };
    const B = { accountUuid: 'b', organizationUuid: null };
    const MAIN = '/root/projects/p/session-a.jsonl';
    const change = (offset: number, owner: SessionOwner, sinceTs: number | null, sessionId = 'session-a') => ({ sessionId, offset, owner, sinceTs });

    test('owner changes are kept where they are in their transcript: a read on times the last one before it, one from the start retires them', () => {
        const store = ready(open());
        const C = { accountUuid: 'c', organizationUuid: null };
        const owners = () => store.sessions()[0]?.owners;
        const put = (changes: ReturnType<typeof change>[], first: number | null, fromStart = false) =>
            store.transaction(() => store.putOwnerChanges('claude-code', MAIN, 'p', changes, new Map(first === null ? [] : [['session-a', first]]), fromStart));
        store.transaction(() =>
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: 1, lastTs: 100 }),
        );
        // Read to its end: A, then B with no request after it yet.
        put([change(0, A, 10), change(50, B, null)], 10);
        assert.deepStrictEqual(Object.fromEntries(store.ownersInForce('claude-code', MAIN)), { 'session-a': B });
        // Read on from 60: its first request is B's first.
        put([], 30);
        assert.deepStrictEqual(owners(), [{ owner: A, sinceTs: 10 }, { owner: B, sinceTs: 30 }]);
        // Resumed under C, then under A, before any request: C was never in
        // force, and only A takes the time of the request that follows.
        put([change(120, C, null)], null);
        put([change(200, A, null)], null);
        put([], 50);
        assert.deepStrictEqual(owners(), [{ owner: A, sinceTs: 10 }, { owner: B, sinceTs: 30 }, { owner: A, sinceTs: 50 }, { owner: C, sinceTs: null }]);
        // Read again from its start: what it says now is in force, and what it
        // said before is still the session's history, which its rows keep.
        put([change(0, B, 60)], 60, true);
        assert.deepStrictEqual(Object.fromEntries(store.ownersInForce('claude-code', MAIN)), { 'session-a': B });
        assert.deepStrictEqual(owners(), [
            { owner: A, sinceTs: 10 },
            { owner: B, sinceTs: 30 },
            { owner: A, sinceTs: 50 },
            { owner: B, sinceTs: 60 },
            { owner: C, sinceTs: null },
        ]);
        // A retired change waiting for its time is not given one.
        put([], 70);
        assert.strictEqual(owners()?.at(-1)?.sinceTs, null);
        // Read from its start once more: what was retired stays as it was.
        put([change(0, A, 80)], 80, true);
        assert.deepStrictEqual(Object.fromEntries(store.ownersInForce('claude-code', MAIN)), { 'session-a': A });
        assert.strictEqual(owners()?.length, 6);
    });

    test('a retired change waiting for its time at the offset of the one in force now is not given the time of a request read on', () => {
        const store = ready(open());
        const put = (changes: ReturnType<typeof change>[], first: number | null, fromStart = false) =>
            store.transaction(() => store.putOwnerChanges('claude-code', MAIN, 'p', changes, new Map(first === null ? [] : [['session-a', first]]), fromStart));
        store.transaction(() =>
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: 1, lastTs: 100 }),
        );
        // A file holding an owner record alone, under B; rewritten with A's in its place.
        put([change(0, B, null)], null);
        put([change(0, A, null)], null, true);
        // Its first request read on: A's, not B's, whose line is gone.
        put([], 40);
        assert.deepStrictEqual(store.sessions()[0]?.owners, [
            { owner: A, sinceTs: 40 },
            { owner: B, sinceTs: null },
        ]);
    });

    test("a session's owners are its changes in every transcript of it, in time order, one after itself told once, those no request followed last", () => {
        const store = ready(open());
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: 1, lastTs: 100 });
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, 10), change(100, B, 40), change(200, A, null)], new Map(), false);
            store.putOwnerChanges('claude-code', '/root/projects/q/session-a.jsonl', 'q', [change(0, A, 20)], new Map(), false);
        });
        assert.deepStrictEqual(store.sessions().map(s => s.owners), [
            [
                { owner: A, sinceTs: 10 },
                { owner: B, sinceTs: 40 },
                { owner: A, sinceTs: null },
            ],
        ]);
    });

    test("a request's owner, once known, is kept by a record that does not know it; a limit hit's is given by a later sighting, never replaced", () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ owner: A, parserVersion: 3 })]));
        // A record that represents it instead, with more output, but no owner.
        store.transaction(() => store.upsertRequests([req({ owner: null, parserVersion: 3, output: 5 })]));
        assert.deepStrictEqual([...store.requests()].map(r => [r.output, r.owner]), [[5, A]]);
        // One that does not represent it changes nothing.
        store.transaction(() => store.upsertRequests([req({ owner: B, parserVersion: 3, output: 1 })]));
        assert.deepStrictEqual([...store.requests()].map(r => [r.output, r.owner]), [[5, A]]);
        const hit = { provider: 'claude-code' as const, uuid: 'h', sessionId: 'session-a', timestamp: 1, limitType: 'five_hour', resetsAt: null };
        store.transaction(() => store.insertLimitHits([{ ...hit, owner: null }]));
        assert.deepStrictEqual(store.limitHits().map(h => h.owner), [null]);
        store.transaction(() => store.insertLimitHits([{ ...hit, owner: A }]));
        store.transaction(() => store.insertLimitHits([{ ...hit, owner: B }]));
        assert.deepStrictEqual(store.limitHits().map(h => h.owner), [A]);
    });

    test("rows an older parser read get their owners by where they are in the file searched: none before the first, none undone, a subagent's and a limit's left to the report", () => {
        const store = ready(open());
        const agent = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const elsewhere = '/root/projects/q/session-a/subagents/agent-y.jsonl';
        const hit = (uuid: string, timestamp: number) => ({ provider: 'claude-code' as const, uuid, sessionId: 'session-a', timestamp, limitType: 'five_hour', resetsAt: null });
        store.transaction(() => {
            store.upsertRequests([
                req({ messageId: 'm0', file: MAIN, byteOffset: 0, timestamp: 1, parserVersion: 2 }),
                req({ messageId: 'm1', file: MAIN, byteOffset: 200, timestamp: 10, parserVersion: 2 }),
                req({ messageId: 'm2', file: MAIN, byteOffset: 400, timestamp: 40, parserVersion: 2 }),
                req({ messageId: 'n1', file: MAIN, byteOffset: 500, timestamp: 45, parserVersion: 3, owner: A }),
                req({ messageId: 'x1', file: agent, kind: 'task', timestamp: 20, parserVersion: 2 }),
                req({ messageId: 'x2', file: agent, kind: 'task', timestamp: 50, parserVersion: 2 }),
                req({ messageId: 'y1', file: elsewhere, kind: 'task', timestamp: 50, parserVersion: 2 }),
                req({ messageId: 'z1', sessionId: 'session-b', file: MAIN, byteOffset: 450, timestamp: 42, parserVersion: 2 }),
            ]);
            // The first request after a change, a limit reached, is under it.
            store.insertLimitHits([hit('h0', 5), hit('h1', 10), hit('h2', 45)]);
            store.giveOwners('claude-code', MAIN, [change(100, A, 10), change(300, B, 40)]);
        });
        // A subagent's and a limit hit's have no place in the file: a report takes them by time.
        assert.deepStrictEqual(Object.fromEntries([...store.requests()].map(r => [r.messageId, r.owner])), {
            m0: null,
            m1: A,
            m2: B,
            n1: A,
            x1: null,
            x2: null,
            y1: null,
            z1: null,
        });
        assert.deepStrictEqual(store.limitHits().map(h => [h.uuid, h.owner]), [['h0', null], ['h1', null], ['h2', null]]);
    });

    test('an account is numbered once, by first use among those numbered together, and keeps its number', () => {
        const store = ready(open());
        const sight = (sessionId: string, accountUuid: string, firstTs: number, organizationUuid: string | null = null) => {
            store.upsertSession('claude-code', { sessionId, root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs, lastTs: firstTs });
            store.putOwnerChanges(
                'claude-code',
                `/root/projects/p/${sessionId}.jsonl`,
                'p',
                [{ sessionId, offset: 0, owner: { accountUuid, organizationUuid }, sinceTs: firstTs }],
                new Map(),
                false,
            );
        };
        store.transaction(() => {
            sight('s1', 'b', 20);
            sight('s2', 'a', 10);
            sight('s3', 'a', 30, 'o');
        });
        assert.ok(store.hasUnnumberedAccounts('claude-code'));
        assert.strictEqual(store.transaction(() => store.numberAccounts('claude-code')), 3);
        assert.ok(!store.hasUnnumberedAccounts('claude-code'));
        // An account's organizations share its number, each with its own after it.
        const numbers = () => Object.fromEntries([...store.accountNumbers('claude-code')].map(([key, n]) => [key, `${n.ordinal}.${n.organization}`]));
        assert.deepStrictEqual(numbers(), { 'a/': '1.1', 'b/': '2.1', 'a/o': '1.2' });
        // A session from before the others, signed in to a new account: next, not first.
        store.transaction(() => sight('s0', 'c', 1));
        assert.strictEqual(store.transaction(() => store.numberAccounts('claude-code')), 1);
        assert.deepStrictEqual(numbers(), { 'a/': '1.1', 'b/': '2.1', 'a/o': '1.2', 'c/': '3.1' });
        // An account named before any request was made with it: numbered once one is, its name kept.
        store.transaction(() => store.rememberAccounts('claude-code', [{ accountUuid: 'd', organizationUuid: null, email: 'd@example.com', organizationName: null }], 5));
        assert.ok(!store.hasUnnumberedAccounts('claude-code'));
        store.transaction(() => sight('s4', 'd', 40));
        store.transaction(() => store.numberAccounts('claude-code'));
        assert.deepStrictEqual([store.accountNumbers('claude-code').get('d/')?.ordinal, store.accountNames('claude-code').map(n => n.email)], [4, ['d@example.com']]);
        assert.strictEqual(store.transaction(() => store.numberAccounts('claude-code')), 0);
        // A session from before Claude Code recorded owners, resumed under one
        // later: used from its first request, before an account first used in between.
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 's5', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: 41, lastTs: 90 });
            store.putOwnerChanges('claude-code', '/root/projects/p/s5.jsonl', 'p', [change(500, { accountUuid: 'g', organizationUuid: null }, 90, 's5')], new Map(), false);
            sight('s6', 'f', 45);
        });
        store.transaction(() => store.numberAccounts('claude-code'));
        assert.deepStrictEqual([store.accountNumbers('claude-code').get('g/')?.ordinal, store.accountNumbers('claude-code').get('f/')?.ordinal], [5, 6]);
        // A session's later owner, which no request has followed yet: not numbered until one has.
        const later = { sessionId: 's4', offset: 100, owner: { accountUuid: 'e', organizationUuid: null }, sinceTs: null };
        store.transaction(() => store.putOwnerChanges('claude-code', '/root/projects/p/s4.jsonl', 'p', [later], new Map(), false));
        assert.ok(!store.hasUnnumberedAccounts('claude-code'));
        store.transaction(() => store.putOwnerChanges('claude-code', '/root/projects/p/s4.jsonl', 'p', [], new Map([['s4', 50]]), false));
        assert.strictEqual(store.transaction(() => store.numberAccounts('claude-code')), 1);
        assert.strictEqual(store.accountNumbers('claude-code').get('e/')?.ordinal, 7);
    });

    /** A main transcript's checkpoint, as a build that read it with `parserVersion` left it. */
    const checkpoint = (filePath: string, sessionId: string, parserVersion: number): FileCheckpoint => ({
        provider: 'claude-code',
        path: filePath,
        root: '/root',
        kind: 'main',
        sessionId,
        runId: null,
        agentId: null,
        projectDir: 'p',
        dev: '1',
        ino: '2',
        size: 100,
        mtimeMs: 1,
        offset: 100,
        tailHash: null,
        parserVersion,
        oversizeLines: 0,
        malformedLines: 0,
        newestVersion: null,
        readerState: null,
    });

    /** The columns of the index on owner changes, in its order. */
    const indexColumns = (store: UsageStore) => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(store.file, { readOnly: true });
        try {
            return (raw.prepare("SELECT name FROM pragma_index_info('owner_changes_session') ORDER BY seqno").all() as { name: string }[]).map(c => c.name);
        } finally {
            raw.close();
        }
    };

    /** Each account's tokens in the whole history, by key, as a report gives them. */
    const tokensByAccount = (store: UsageStore) =>
        Object.fromEntries(
            queryReport(store, { range: 'coverage', zone: 'UTC', workspaceFolders: null, now: Date.UTC(2026, 10, 13), platform: 'linux', realpath: p => p }).accounts.map(
                a => [a.key, a.totals.input],
            ),
        );

    test('a history at version 4 that a build before 2.4.0 made, with changes no file could retire, keeps what that build read from its transcripts', () => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const store = ready(open());
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(70) });
            // A main transcript's requests under the owner recorded before each;
            // a subagent's under the one that build took by time, and wrongly.
            store.upsertRequests([
                req({ messageId: 'm1', file: MAIN, parserVersion: 3, byteOffset: 50, timestamp: at(10), input: 1, owner: A }),
                req({ messageId: 'm2', file: MAIN, parserVersion: 3, byteOffset: 150, timestamp: at(60), input: 10, owner: B }),
                req({ messageId: 'x1', file: SUB, kind: 'task', parserVersion: 3, timestamp: at(70), input: 100, owner: A }),
            ]);
            store.insertLimitHits([{ provider: 'claude-code', uuid: 'h1', sessionId: 'session-a', timestamp: at(65), limitType: 'five_hour', resetsAt: null, owner: A }]);
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, at(10)), change(100, B, at(60))], new Map(), false);
            store.rememberAccounts('claude-code', [{ accountUuid: 'a', organizationUuid: 'o', email: 'a@example.com', organizationName: 'Org' }], 5);
            store.numberAccounts('claude-code');
            store.putFile(checkpoint(MAIN, 'session-a', 3));
            store.putFile({ ...checkpoint(SUB, 'session-a', 3), kind: 'task', agentId: 'x' });
        });
        assert.strictEqual(store.accountNumbers('claude-code').size, 2);
        store.close();
        opened.length = 0;
        // As 99f34af..7d4fae7 left it: changes keyed without `retired`, no
        // organization numbers, and parser 3 the newest to hold the lease.
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`
            BEGIN;
            DROP TRIGGER clear_accounts;
            CREATE TABLE old_changes (provider TEXT NOT NULL DEFAULT 'claude-code', file INTEGER NOT NULL, offset INTEGER NOT NULL,
                session_id TEXT NOT NULL, project_dir TEXT NOT NULL, owner INTEGER NOT NULL, since_ts INTEGER,
                PRIMARY KEY (provider, file, offset)) STRICT;
            INSERT INTO old_changes SELECT provider, file, offset, session_id, project_dir, owner, since_ts FROM owner_changes;
            DROP TABLE owner_changes;
            ALTER TABLE old_changes RENAME TO owner_changes;
            CREATE INDEX owner_changes_session ON owner_changes (session_id);
            ALTER TABLE accounts DROP COLUMN organization_ordinal;
            CREATE TRIGGER clear_accounts AFTER UPDATE OF value ON meta WHEN new.key = 'store_generation' AND NOT EXISTS (SELECT 1 FROM requests)
            BEGIN DELETE FROM accounts; DELETE FROM owner_changes; END;
            INSERT OR REPLACE INTO meta (key, value) VALUES ('newest_parser', '3');
            COMMIT;`);
        raw.close();

        const again = ready(open());
        // A main transcript's own owners, and its changes, are kept; a
        // subagent's owner and a limit's go, for a report to take by time.
        assert.deepStrictEqual([...again.requests()].map(r => [r.messageId, r.owner]), [['m1', A], ['m2', B], ['x1', null]]);
        assert.deepStrictEqual(again.limitHits().map(h => h.owner), [null]);
        assert.deepStrictEqual(again.sessions()[0].owners, [{ owner: A, sinceTs: at(10) }, { owner: B, sinceTs: at(60) }]);
        assert.deepStrictEqual(tokensByAccount(again), { 'a/o': 1, 'b/': 110 });
        // The names are kept; the numbers are given again, by the next pass.
        assert.deepStrictEqual(again.accountNames('claude-code').map(n => n.email), ['a@example.com']);
        assert.strictEqual(again.accountNumbers('claude-code').size, 0);
        assert.ok(again.hasUnnumberedAccounts('claude-code'));
        // The main transcript is searched again; a subagent's holds what this parser would, and is its from now. A window still running that build stops.
        assert.deepStrictEqual([again.getFile('claude-code', MAIN)?.parserVersion, again.getFile('claude-code', SUB)?.parserVersion], [OWNERS_SINCE - 1, PARSER_VERSION]);
        assert.ok(again.outdated(3) && !again.outdated(PARSER_VERSION));
        assert.ok(!again.acquireLease('import', 'a window of that build', 3));
        // The search finds the changes again where they were: what it says replaces what was kept.
        again.transaction(() => {
            again.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, at(10)), change(100, B, at(61))], new Map(), false);
            again.giveOwners('claude-code', MAIN, [change(0, A, at(10)), change(100, B, at(61))]);
            again.numberAccounts('claude-code');
        });
        assert.deepStrictEqual(again.sessions()[0].owners, [{ owner: A, sinceTs: at(10) }, { owner: B, sinceTs: at(61) }]);
        assert.deepStrictEqual(Object.fromEntries([...again.accountNumbers('claude-code')].map(([key, n]) => [key, n.ordinal])), { 'a/o': 1, 'b/': 2 });
        // Clear works, and the history is not brought again: its shape is this one now.
        assert.strictEqual(again.clear().settled, true);
        again.transaction(() => again.upsertRequests([req({ messageId: 'n', file: MAIN, parserVersion: 3, owner: B })]));
        again.close();
        opened.length = 0;
        assert.deepStrictEqual([...ready(open()).requests()].map(r => r.owner), [B]);
    });

    test('a history at version 4 that a build before 2.4.0 made, with one owner per session, keeps the names, and the owner of a session whose transcripts are gone', () => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const HERE = path.join(dir, 'projects', 'p', 'session-b.jsonl');
        fs.mkdirSync(path.dirname(HERE), { recursive: true });
        fs.writeFileSync(HERE, '');
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        // The two shapes: d2a828e's, names with when they were seen; f3f4e38's, names with when they were given, and numbers.
        const shapes = {
            seen: `CREATE TABLE accounts (provider TEXT NOT NULL DEFAULT 'claude-code', account_uuid TEXT NOT NULL, organization_uuid TEXT NOT NULL,
                       email TEXT, organization_name TEXT, seen_ts INTEGER NOT NULL, PRIMARY KEY (provider, account_uuid, organization_uuid)) STRICT;
                   INSERT INTO accounts VALUES ('claude-code', 'a', 'o', 'a@example.com', 'Org', 5);`,
            named: `ALTER TABLE sessions ADD COLUMN owner_named INTEGER; ALTER TABLE sessions ADD COLUMN owner_mtime INTEGER;
                    CREATE TABLE accounts (provider TEXT NOT NULL DEFAULT 'claude-code', account_uuid TEXT NOT NULL, organization_uuid TEXT NOT NULL,
                        ordinal INTEGER, email TEXT, organization_name TEXT, named_ts INTEGER, PRIMARY KEY (provider, account_uuid, organization_uuid)) STRICT;
                    INSERT INTO accounts VALUES ('claude-code', 'a', 'o', 1, 'a@example.com', 'Org', 5), ('claude-code', 'b', '', 2, NULL, NULL, NULL);
                    CREATE TRIGGER clear_accounts AFTER UPDATE OF value ON meta WHEN new.key = 'store_generation' AND NOT EXISTS (SELECT 1 FROM requests)
                    BEGIN DELETE FROM accounts; END;`,
        };
        for (const [name, shape] of Object.entries(shapes)) {
            for (const store of opened.splice(0)) {
                store.close();
            }
            fs.rmSync(path.dirname(file), { recursive: true, force: true });
            const store = ready(open());
            store.transaction(() => {
                // session-a's transcripts are gone; session-b's is still there.
                store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(15) });
                store.upsertSession('claude-code', { sessionId: 'session-b', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(30), lastTs: at(30) });
                store.upsertRequests([
                    req({ messageId: 'a1', sessionId: 'session-a', file: MAIN, parserVersion: 3, timestamp: at(10), input: 1 }),
                    req({ messageId: 'a2', sessionId: 'session-a', file: '/root/projects/p/session-a/subagents/agent-x.jsonl', kind: 'task', parserVersion: 3, timestamp: at(15), input: 10 }),
                    req({ messageId: 'b1', sessionId: 'session-b', file: HERE, parserVersion: 3, timestamp: at(30), input: 100 }),
                ]);
                store.putFile(checkpoint(MAIN, 'session-a', 3));
                store.putFile(checkpoint(HERE, 'session-b', 3));
            });
            store.close();
            opened.length = 0;
            const raw = new sqlite.DatabaseSync(file);
            raw.exec(`
                BEGIN;
                DROP TRIGGER clear_accounts; DROP TABLE owner_changes; DROP TABLE accounts; DROP INDEX requests_codex_uses;
                ALTER TABLE requests DROP COLUMN owner; ALTER TABLE limit_hits DROP COLUMN owner;
                ALTER TABLE sessions ADD COLUMN account_uuid TEXT; ALTER TABLE sessions ADD COLUMN organization_uuid TEXT;
                ${shape}
                UPDATE sessions SET account_uuid = 'a', organization_uuid = 'o' WHERE session_id = 'session-a';
                UPDATE sessions SET account_uuid = 'b', organization_uuid = NULL WHERE session_id = 'session-b';
                INSERT OR REPLACE INTO meta (key, value) VALUES ('newest_parser', '3');
                COMMIT;`);
            raw.close();

            const again = ready(open());
            assert.deepStrictEqual(again.accountNames('claude-code').map(n => n.email), ['a@example.com'], name);
            // Its requests have their owners again, and Codex's are indexed by them, which version 6 could not do before.
            assert.ok(codexUsesIndexed(file), name);
            // session-a keeps its owner, where nothing else will say it; session-b's transcript is searched again instead.
            const owners = () => Object.fromEntries(again.sessions().map(s => [s.sessionId, s.owners]));
            assert.deepStrictEqual(owners(), { 'session-a': [{ owner: A, sinceTs: null }], 'session-b': [] }, name);
            assert.deepStrictEqual(tokensByAccount(again), { 'a/o': 11, none: 100 }, name);
            assert.deepStrictEqual([again.getFile('claude-code', MAIN)?.parserVersion, again.getFile('claude-code', HERE)?.parserVersion], [OWNERS_SINCE - 1, OWNERS_SINCE - 1], name);
            assert.ok(again.outdated(3), name);
            again.transaction(() => {
                again.putOwnerChanges('claude-code', HERE, 'p', [change(0, B, at(30), 'session-b')], new Map(), false);
                again.numberAccounts('claude-code');
            });
            assert.deepStrictEqual(owners()['session-b'], [{ owner: B, sinceTs: at(30) }], name);
            assert.deepStrictEqual(tokensByAccount(again), { 'a/o': 11, 'b/': 100 }, name);
            assert.deepStrictEqual(Object.fromEntries([...again.accountNumbers('claude-code')].map(([key, n]) => [key, n.ordinal])), { 'a/o': 1, 'b/': 2 }, name);
            // The kept owner is no change a file says now: no request settles it, and no read from the start retires it again.
            again.transaction(() => {
                again.putOwnerChanges('claude-code', MAIN, 'p', [], new Map([['session-a', at(10)]]), false);
                again.putOwnerChanges('claude-code', MAIN, 'p', [], new Map([['session-a', at(10)]]), true);
            });
            assert.deepStrictEqual(owners()['session-a'], [{ owner: A, sinceTs: null }], name);
        }
    });

    test('a history in this shape that a build before 2.4.0 wrote to has the owners it took by time undone, its changes searched again, and its numbers given anew', () => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const GONE = '/root/projects/p/session-g.jsonl';
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const store = ready(open());
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(70) });
            store.upsertSession('claude-code', { sessionId: 'session-g', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(60), lastTs: at(60) });
            // As a window of that build left it: a subagent's request and a
            // limit under an owner taken by time, and, in a transcript since
            // gone, a change never in force given the next one's time.
            store.upsertRequests([
                req({ messageId: 'm1', file: MAIN, parserVersion: 3, byteOffset: 50, timestamp: at(10), input: 1, owner: A }),
                req({ messageId: 'x1', file: SUB, kind: 'task', parserVersion: 3, timestamp: at(70), input: 100, owner: B }),
            ]);
            store.insertLimitHits([{ provider: 'claude-code', uuid: 'h1', sessionId: 'session-a', timestamp: at(65), limitType: 'five_hour', resetsAt: null, owner: B }]);
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, at(10))], new Map(), false);
            store.putOwnerChanges('claude-code', GONE, 'p', [change(0, B, at(60), 'session-g'), change(100, A, at(60), 'session-g')], new Map(), false);
            store.numberAccounts('claude-code');
            store.putFile(checkpoint(MAIN, 'session-a', 3));
            store.putFile({ ...checkpoint(SUB, 'session-a', 3), kind: 'task', agentId: 'x' });
        });
        assert.strictEqual(store.accountNumbers('claude-code').size, 2);
        store.close();
        opened.length = 0;
        // Its parser the newest to hold the lease, and the index without times.
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('newest_parser', '3');
                  DROP INDEX owner_changes_session; CREATE INDEX owner_changes_session ON owner_changes (session_id);`);
        raw.close();

        const again = ready(open());
        assert.deepStrictEqual([...again.requests()].map(r => [r.messageId, r.owner]), [['m1', A], ['x1', null]]);
        assert.deepStrictEqual(again.limitHits().map(h => h.owner), [null]);
        assert.deepStrictEqual(
            [again.getFile('claude-code', MAIN)?.parserVersion, again.getFile('claude-code', SUB)?.parserVersion],
            [OWNERS_SINCE - 1, PARSER_VERSION],
            "the main transcript is searched again; a subagent's is this parser's",
        );
        // Of two changes given one time, only the last had it.
        const owners = Object.fromEntries(again.sessions().map(s => [s.sessionId, s.owners]));
        assert.deepStrictEqual(owners['session-g'], [{ owner: A, sinceTs: at(60) }, { owner: B, sinceTs: null }]);
        assert.strictEqual(again.accountNumbers('claude-code').size, 0);
        assert.ok(again.outdated(3) && !again.outdated(PARSER_VERSION));
        assert.deepStrictEqual(indexColumns(again), ['session_id', 'since_ts']);
        // Done once: what this build gives from now on stays.
        again.transaction(() => {
            again.upsertRequests([req({ messageId: 'm2', file: MAIN, parserVersion: PARSER_VERSION, byteOffset: 60, timestamp: at(80), owner: B })]);
            again.numberAccounts('claude-code');
        });
        const numbers = [...again.accountNumbers('claude-code')];
        assert.ok(numbers.length > 0);
        again.close();
        opened.length = 0;
        const third = ready(open());
        assert.deepStrictEqual([...third.requests()].map(r => r.owner), [A, B, null]);
        assert.deepStrictEqual([...third.accountNumbers('claude-code')], numbers);
    });

    test('a history the last builds before 2.4.0 wrote, at parser 4, is undone as well, once', () => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const store = ready(open());
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(70) });
            store.upsertRequests([req({ messageId: 'm1', file: MAIN, parserVersion: 4, byteOffset: 50, timestamp: at(10), owner: A })]);
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, at(10))], new Map(), false);
            store.numberAccounts('claude-code');
            store.putFile(checkpoint(MAIN, 'session-a', 4));
            store.putFile({ ...checkpoint(SUB, 'session-a', 4), kind: 'task', agentId: 'x' });
        });
        store.close();
        opened.length = 0;
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('newest_parser', '4');
                  DROP INDEX owner_changes_session; CREATE INDEX owner_changes_session ON owner_changes (session_id);`);
        raw.close();
        const again = ready(open());
        assert.deepStrictEqual([again.getFile('claude-code', MAIN)?.parserVersion, again.getFile('claude-code', SUB)?.parserVersion], [OWNERS_SINCE - 1, PARSER_VERSION]);
        assert.deepStrictEqual(indexColumns(again), ['session_id', 'since_ts']);
        assert.strictEqual(again.accountNumbers('claude-code').size, 0);
        assert.ok(again.outdated(4) && !again.outdated(PARSER_VERSION));
        assert.strictEqual(again.transaction(() => again.undoPrereleasePasses()), false, 'nothing of that build left to undo');
    });

    test("what a pass of a build before 2.4.0 already under way writes after the history is brought is undone by the next pass", () => {
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const OTHER = '/root/projects/p/session-b.jsonl';
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const store = ready(open());
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(70) });
            store.upsertSession('claude-code', { sessionId: 'session-b', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(70) });
            store.putFile(checkpoint(MAIN, 'session-a', PARSER_VERSION));
            store.putFile(checkpoint(OTHER, 'session-b', PARSER_VERSION));
            store.insertLimitHits([{ provider: 'claude-code', uuid: 'hb', sessionId: 'session-b', timestamp: at(30), limitType: 'five_hour', resetsAt: null, owner: A }]);
        });
        assert.strictEqual(store.transaction(() => store.undoPrereleasePasses()), false, 'nothing of that build: nothing done');
        // That pass reads session-a's transcripts its way, after this build brought the history.
        store.transaction(() => {
            store.upsertRequests([req({ messageId: 'x1', file: SUB, kind: 'task', parserVersion: 3, timestamp: at(70), owner: B })]);
            store.insertLimitHits([{ provider: 'claude-code', uuid: 'ha', sessionId: 'session-a', timestamp: at(65), limitType: 'five_hour', resetsAt: null, owner: B }]);
            store.putFile(checkpoint(MAIN, 'session-a', 3));
            store.putFile({ ...checkpoint(SUB, 'session-a', 3), kind: 'task', agentId: 'x' });
        });
        assert.strictEqual(store.transaction(() => store.undoPrereleasePasses()), true);
        assert.deepStrictEqual([...store.requests()].map(r => r.owner), [null]);
        // Its session's limits go to the report's time; another session's, this build's, stay.
        assert.deepStrictEqual(store.limitHits().map(h => [h.uuid, h.owner]), [['hb', A], ['ha', null]]);
        assert.deepStrictEqual([store.getFile('claude-code', MAIN)?.parserVersion, store.getFile('claude-code', OTHER)?.parserVersion], [OWNERS_SINCE - 1, PARSER_VERSION]);
        // The subagent's file, gone or not, is this parser's now: the next pass finds nothing to undo, and leaves this build's limits be.
        assert.strictEqual(store.getFile('claude-code', SUB)?.parserVersion, PARSER_VERSION);
        store.transaction(() => store.insertLimitHits([{ provider: 'claude-code', uuid: 'ha2', sessionId: 'session-a', timestamp: at(66), limitType: 'five_hour', resetsAt: null, owner: A }]));
        assert.strictEqual(store.transaction(() => store.undoPrereleasePasses()), false);
        assert.deepStrictEqual(store.limitHits().map(h => [h.uuid, h.owner]), [['hb', A], ['ha', null], ['ha2', A]]);
    });

    test('a history at version 4 that a build before 2.4.0 made, with one owner per session, keeps it for a session with no request, one whose file another shares, and one set aside', () => {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const at = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const COPY = path.join(dir, 'projects', 'p', 'session-c.jsonl.superseded-1791000000');
        fs.mkdirSync(path.dirname(COPY), { recursive: true });
        fs.writeFileSync(COPY, '');
        // session-m's transcript is still there, in the folder it moved to.
        const MOVED = path.join(dir, 'projects', 'q', 'session-m.jsonl');
        fs.mkdirSync(path.dirname(MOVED), { recursive: true });
        fs.writeFileSync(MOVED, '');
        const store = ready(open());
        store.transaction(() => {
            for (const id of ['session-l', 'session-s', 'session-t', 'session-c', 'session-m']) {
                store.upsertSession('claude-code', { sessionId: id, root: id === 'session-c' ? dir : '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: at(10), lastTs: at(20) });
            }
            // session-l only reached a limit; session-s's request was read from session-t's transcript.
            store.insertLimitHits([{ provider: 'claude-code', uuid: 'hl', sessionId: 'session-l', timestamp: at(15), limitType: 'five_hour', resetsAt: null, owner: null }]);
            store.upsertRequests([
                req({ messageId: 's1', sessionId: 'session-s', file: '/root/projects/p/session-t.jsonl', parserVersion: 3, timestamp: at(10), input: 1 }),
                req({ messageId: 't1', sessionId: 'session-t', file: '/root/projects/p/session-t.jsonl', parserVersion: 3, byteOffset: 10, timestamp: at(11), input: 10 }),
                req({ messageId: 'c1', sessionId: 'session-c', file: path.join(dir, 'projects', 'p', 'session-c.jsonl'), parserVersion: 3, timestamp: at(12), input: 100 }),
            ]);
            store.putFile({ ...checkpoint(COPY, 'session-c', 3), root: dir });
            store.putFile({ ...checkpoint(MOVED, 'session-m', 3), root: dir, projectDir: 'q' });
        });
        store.close();
        opened.length = 0;
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`
            BEGIN;
            DROP TRIGGER clear_accounts; DROP TABLE owner_changes; DROP TABLE accounts; DROP INDEX requests_codex_uses;
            ALTER TABLE requests DROP COLUMN owner; ALTER TABLE limit_hits DROP COLUMN owner;
            ALTER TABLE sessions ADD COLUMN account_uuid TEXT; ALTER TABLE sessions ADD COLUMN organization_uuid TEXT;
            CREATE TABLE accounts (provider TEXT NOT NULL DEFAULT 'claude-code', account_uuid TEXT NOT NULL, organization_uuid TEXT NOT NULL,
                email TEXT, organization_name TEXT, seen_ts INTEGER NOT NULL, PRIMARY KEY (provider, account_uuid, organization_uuid)) STRICT;
            UPDATE sessions SET account_uuid = 'a', organization_uuid = 'o' WHERE session_id IN ('session-l', 'session-s', 'session-c', 'session-m');
            UPDATE sessions SET account_uuid = 'b' WHERE session_id = 'session-t';
            INSERT OR REPLACE INTO meta (key, value) VALUES ('newest_parser', '3');
            COMMIT;`);
        raw.close();

        const again = ready(open());
        const owners = Object.fromEntries(again.sessions().map(s => [s.sessionId, s.owners.map(o => o.owner)]));
        assert.deepStrictEqual(owners, { 'session-c': [A], 'session-l': [A], 'session-m': [], 'session-s': [A], 'session-t': [B] });
        assert.deepStrictEqual(again.limitHits().map(h => h.owner), [null]);
        assert.deepStrictEqual(tokensByAccount(again), { 'a/o': 101, 'b/': 10 });
    });

    test('a session used with two accounts has its requests that record none summed apart by the change in force, not one by one', () => {
        const store = ready(open());
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        // One quarter hour: A from 10:05, B from 10:10.
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(1), lastTs: t(13) });
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(5)), change(500, B, t(10))], new Map(), false);
            store.upsertRequests(
                [1, 2, 6, 7, 10, 11, 12, 13].map(minute => req({ messageId: `x${minute}`, file: SUB, kind: 'task', timestamp: t(minute), input: minute })),
            );
        });
        const rows = store.bucketSums(0).map(r => [r.requests, r.input, r.firstTs, r.lastTs]);
        // Before any change, under A, under B from the moment it began: three rows, one per change in force, whatever the requests.
        assert.deepStrictEqual(rows.sort((x, y) => x[2] - y[2]), [
            [2, 3, t(1), t(2)],
            [2, 13, t(6), t(7)],
            [4, 46, t(10), t(13)],
        ]);
        // Each row goes to one owner, as each of its requests would.
        const owners = store.sessions()[0].owners;
        assert.deepStrictEqual(
            store.bucketSums(0).map(r => [r.input, ownerAt(owners, r.firstTs), ownerAt(owners, r.lastTs)]).sort((x, y) => (x[0] as number) - (y[0] as number)),
            [
                [3, A, A],
                [13, A, A],
                [46, B, B],
            ],
        );
        // Found by the index on each session's changes in time order.
        assert.deepStrictEqual(indexColumns(store), ['session_id', 'since_ts']);
        // A session that never changed account is summed as before, by the quarter hour.
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-b', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(1), lastTs: t(2) });
            store.putOwnerChanges('claude-code', '/root/projects/p/session-b.jsonl', 'p', [change(0, A, t(1), 'session-b')], new Map(), false);
            store.upsertRequests([1, 2].map(minute => req({ messageId: `y${minute}`, sessionId: 'session-b', file: '/root/projects/p/session-b/subagents/agent-y.jsonl', kind: 'task', timestamp: t(minute), input: 100 })));
        });
        assert.deepStrictEqual(store.bucketSums(0).filter(r => r.sessionId === 'session-b').map(r => r.requests), [2]);
    });

    test("two agents' sessions with one id are two: their rows, sums, owners, uses, limits, compactions and latest requests keep to their own", () => {
        const store = ready(open());
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const ROLLOUT = '/codex/sessions/2026/11/05/rollout-2026-11-05T10-00-00-session-a.jsonl';
        const codex = (overrides: Partial<UsageRequest>) => req({ provider: 'codex', file: ROLLOUT, model: 'gpt-5.5', claudeCodeVersion: null, ...overrides });
        const X = { accountUuid: 'x', organizationUuid: null };
        store.transaction(() => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: '/repo', cwdTs: t(1), projectDir: 'p', firstTs: t(1), lastTs: t(12) });
            store.upsertSession('codex', { sessionId: 'session-a', root: '/codex', cwd: '/elsewhere', cwdTs: t(2), projectDir: '', firstTs: t(2), lastTs: t(11) });
            // Claude Code's session-a went from A to B at 10:10; Codex's was X's from 10:05, its one owner.
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(1)), change(500, B, t(10))], new Map(), false);
            store.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(5))], new Map(), false);
            // One message id in both, by chance.
            store.upsertRequests([
                req({ messageId: 'm', timestamp: t(4), input: 1 }),
                req({ messageId: 'm3', timestamp: t(6), input: 3, byteOffset: 300 }),
                req({ messageId: 'm2', timestamp: t(12), input: 2, byteOffset: 600 }),
                codex({ messageId: 'm', timestamp: t(2), input: 10 }),
                codex({ messageId: 'n', timestamp: t(11), input: 20, byteOffset: 100 }),
            ]);
            store.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 'session-a', timestamp: t(11), limitType: 'five_hour', resetsAt: null, owner: null }]);
            store.insertCompactions([
                { provider: 'claude-code', uuid: 'c', sessionId: 'session-a', kind: 'main', timestamp: t(3), trigger: 'auto', preTokens: 100, postTokens: 10 },
                { provider: 'codex', uuid: 'c', sessionId: 'session-a', kind: 'main', timestamp: t(4), trigger: 'auto', preTokens: 200, postTokens: 20 },
            ]);
        });
        assert.deepStrictEqual(
            [...store.requests()].map(r => [r.provider, r.messageId, r.input]),
            [
                ['claude-code', 'm', 1],
                ['claude-code', 'm2', 2],
                ['claude-code', 'm3', 3],
                ['codex', 'm', 10],
                ['codex', 'n', 20],
            ],
        );
        // Claude Code's requests are summed apart by its own change of account in force, never Codex's at 10:05;
        // Codex's two, in the same quarter hour, are one row: its session never changed account.
        assert.deepStrictEqual(
            store
                .bucketSums(0)
                .map(r => [r.provider, r.requests, r.input])
                .sort((x, y) => String(x[0]).localeCompare(String(y[0])) || (x[2] as number) - (y[2] as number)),
            [
                ['claude-code', 1, 2],
                ['claude-code', 2, 4],
                ['codex', 2, 30],
            ],
        );
        const [claude, other] = store.sessions();
        const byStart = (spans: { firstTs: number }[]) => [...spans].sort((x, y) => x.firstTs - y.firstTs);
        assert.deepStrictEqual(
            [claude.provider, claude.owners.map(o => o.owner), byStart(claude.uses), claude.limitSpans, claude.unownedHitTs, claude.lastTs],
            [
                'claude-code',
                [A, B],
                [
                    { owner: null, firstTs: t(4), lastTs: t(6) },
                    { owner: null, firstTs: t(12), lastTs: t(12) },
                ],
                [],
                null,
                t(12),
            ],
        );
        assert.deepStrictEqual(
            [other.provider, other.cwd, other.owners, other.uses, other.limitSpans, other.unownedHitTs, other.lastTs],
            ['codex', '/elsewhere', [{ owner: X, sinceTs: t(5) }], [], [{ owner: null, firstTs: t(11), lastTs: t(11) }], t(11), t(11)],
        );
        assert.deepStrictEqual(
            [store.latestMainRequest('claude-code', 'session-a')?.input, store.latestMainRequest('codex', 'session-a')?.input],
            [2, 20],
        );
        assert.deepStrictEqual(
            [store.sessionCompactions('claude-code', 'session-a').map(c => c.preTokens), store.sessionCompactions('codex', 'session-a').map(c => [c.provider, c.preTokens])],
            [[100], [['codex', 200]]],
        );
        assert.deepStrictEqual(store.compactions().map(c => c.provider), ['claude-code', 'codex']);
        assert.deepStrictEqual(store.limitHits().map(h => [h.provider, h.sessionId]), [['codex', 'session-a']]);
    });

    suite("two agents' sessions with one id, in each grouping and match", () => {
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const ROLLOUT = '/codex/sessions/2026/11/05/rollout-2026-11-05T10-00-00-session-a.jsonl';
        const codex = (overrides: Partial<UsageRequest>) => req({ provider: 'codex', file: ROLLOUT, claudeCodeVersion: null, ...overrides });
        const X = { accountUuid: 'x', organizationUuid: null };
        const Y = { accountUuid: 'y', organizationUuid: null };
        const both = (store: UsageStore, codexLast = t(13)) => {
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(1), lastTs: t(12) });
            store.upsertSession('codex', { sessionId: 'session-a', root: '/codex', cwd: null, cwdTs: null, projectDir: '', firstTs: t(1), lastTs: codexLast });
        };
        // Every read, inside a read as a report reads and outside one.
        const inAndOut = <T>(store: UsageStore, read: () => T): T => {
            const inside = store.read(read);
            assert.deepStrictEqual(read(), inside);
            return inside;
        };

        test('requests of one model in one quarter hour are summed by agent', () => {
            const store = ready(open());
            store.transaction(() => store.upsertRequests([req({ messageId: 'm', timestamp: t(1), input: 1 }), codex({ messageId: 'm', timestamp: t(2), input: 10 })]));
            assert.deepStrictEqual(
                inAndOut(store, () => store.bucketSums(0).map(r => [r.provider, r.model, r.requests, r.input])).sort(),
                [
                    ['claude-code', 'claude-opus-5-5', 1, 1],
                    ['codex', 'claude-opus-5-5', 1, 10],
                ],
            );
        });

        test("a limit reached that records no owner is its own session's", () => {
            const store = ready(open());
            store.transaction(() => {
                both(store);
                store.insertLimitHits([
                    { provider: 'claude-code', uuid: 'h1', sessionId: 'session-a', timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner: null },
                    { provider: 'codex', uuid: 'h2', sessionId: 'session-a', timestamp: t(11), limitType: 'five_hour', resetsAt: null, owner: null },
                ]);
            });
            assert.deepStrictEqual(
                inAndOut(store, () => store.sessions().map(s => [s.provider, s.limitSpans, s.unownedHitTs])),
                [
                    ['claude-code', [{ owner: null, firstTs: t(3), lastTs: t(3) }], t(3)],
                    ['codex', [{ owner: null, firstTs: t(11), lastTs: t(11) }], t(11)],
                ],
            );
        });

        test("a session is switched by its own changes of account alone, whichever agent's change of its id came first", () => {
            const store = ready(open());
            store.transaction(() => {
                both(store);
                // Codex's session-a was X's from 10:00, before Claude Code's first change: its one owner.
                store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(1)), change(500, B, t(10))], new Map(), false);
                store.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(0))], new Map(), false);
                store.upsertRequests([
                    req({ messageId: 'm1', timestamp: t(4), input: 1, byteOffset: 100 }),
                    req({ messageId: 'm2', timestamp: t(6), input: 3, byteOffset: 200 }),
                    req({ messageId: 'm3', timestamp: t(12), input: 2, byteOffset: 600 }),
                    codex({ messageId: 'n1', timestamp: t(5), input: 10 }),
                ]);
            });
            // Claude Code's requests that record none are summed apart by its own change in force; Codex's is one row.
            assert.deepStrictEqual(
                inAndOut(store, () => store.bucketSums(0).map(r => [r.provider, r.requests, r.input])).sort(),
                [
                    ['claude-code', 1, 2],
                    ['claude-code', 2, 4],
                    ['codex', 1, 10],
                ],
            );
            assert.deepStrictEqual(
                inAndOut(store, () => store.sessions().map(s => [s.provider, s.uses.length])),
                [
                    ['claude-code', 2],
                    ['codex', 0],
                ],
            );
        });

        test('two switched sessions with one id each keep their own uses', () => {
            const store = ready(open());
            store.transaction(() => {
                both(store);
                store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(5)), change(500, B, t(10))], new Map(), false);
                store.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(5)), change(500, Y, t(10))], new Map(), false);
                // Each one's request before its first change, under no owner and no change in force.
                store.upsertRequests([req({ messageId: 'm1', timestamp: t(1), input: 1 }), codex({ messageId: 'n1', timestamp: t(2), input: 10 })]);
            });
            assert.deepStrictEqual(
                inAndOut(store, () => store.sessions().map(s => [s.provider, s.uses.map(u => [u.owner, u.firstTs, u.lastTs])])),
                [
                    ['claude-code', [[null, t(1), t(1)]]],
                    ['codex', [[null, t(2), t(2)]]],
                ],
            );
        });

        test("a session's last time before the end is its own agent's last request's", () => {
            const store = ready(open());
            store.transaction(() => {
                both(store, t(11));
                // Claude Code's last record is dated two days ahead.
                store.upsertRequests([
                    req({ messageId: 'm1', timestamp: t(4), input: 1 }),
                    req({ messageId: 'm2', timestamp: t(4) + 2 * 86_400_000, input: 1, byteOffset: 10 }),
                    codex({ messageId: 'n', timestamp: t(11), input: 10 }),
                ]);
                store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(4), lastTs: t(4) + 2 * 86_400_000 });
            });
            assert.deepStrictEqual(
                inAndOut(store, () => store.sessions(t(30)).map(s => [s.provider, s.lastTs])),
                [
                    ['claude-code', t(4)],
                    ['codex', t(11)],
                ],
            );
        });

        test("the window a session shows is its own: another agent's other model, variant, larger request or compaction under its id change nothing", () => {
            const store = ready(open());
            store.transaction(() => {
                store.upsertRequests([
                    req({ messageId: 'm1', timestamp: t(1), input: 100 }),
                    // Codex's: another model, which would start Claude Code's window anew; then its own model with a variant and a larger context.
                    codex({ messageId: 'n1', timestamp: t(3), model: 'gpt-5.5', input: 7 }),
                    codex({ messageId: 'n2', timestamp: t(4), variant: '1m', input: 500_000, byteOffset: 10 }),
                    req({ messageId: 'm2', timestamp: t(5), input: 1, byteOffset: 10 }),
                ]);
                store.insertCompactions([{ provider: 'codex', uuid: 'c', sessionId: 'session-a', kind: 'main', timestamp: t(4), trigger: 'auto', preTokens: 700_000, postTokens: 2 }]);
            });
            const latest = store.latestMainRequest('claude-code', 'session-a');
            assert.deepStrictEqual([latest?.model, latest?.variant, latest?.largestContext], ['claude-opus-5-5', null, 100]);
            assert.deepStrictEqual(store.latestMainRequest('codex', 'session-a')?.largestContext, 700_000);
        });

        test("an owner is its agent's account, though one call writes two agents' requests and limits naming it", () => {
            const store = ready(open());
            store.transaction(() => {
                store.upsertRequests([req({ owner: A }), codex({ messageId: 'n', owner: A })]);
                store.upsertRequests([codex({ messageId: 'n2', owner: B }), req({ messageId: 'm2', owner: B })]);
                store.insertLimitHits([
                    { provider: 'claude-code', uuid: 'h', sessionId: 'session-a', timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner: X },
                    { provider: 'codex', uuid: 'h', sessionId: 'session-a', timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner: X },
                ]);
            });
            assert.ok(sqlite, 'this runtime has no node:sqlite');
            const raw = new sqlite.DatabaseSync(store.file, { readOnly: true });
            try {
                const rows = (table: string) =>
                    raw.prepare(`SELECT t.provider AS row, a.provider AS account FROM ${table} t JOIN accounts a ON a.id = t.owner ORDER BY t.provider`).all();
                for (const table of ['requests', 'limit_hits']) {
                    assert.deepStrictEqual(
                        rows(table).filter(r => r.row !== r.account),
                        [],
                        table,
                    );
                }
                assert.strictEqual(rows('requests').length, 4);
            } finally {
                raw.close();
            }
        });

        test('rows of two agents at one time come in agent order', () => {
            const store = ready(open());
            store.transaction(() => {
                both(store);
                store.insertLimitHits([
                    { provider: 'codex', uuid: 'a', sessionId: 'session-a', timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner: null },
                    { provider: 'claude-code', uuid: 'b', sessionId: 'session-a', timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner: null },
                ]);
                store.insertCompactions([
                    { provider: 'codex', uuid: 'a', sessionId: 'session-a', kind: 'main', timestamp: t(4), trigger: 'auto', preTokens: 2, postTokens: 1 },
                    { provider: 'claude-code', uuid: 'b', sessionId: 'session-a', kind: 'main', timestamp: t(4), trigger: 'auto', preTokens: 2, postTokens: 1 },
                ]);
            });
            assert.deepStrictEqual(
                [store.limitHits().map(h => h.provider), store.compactions().map(c => c.provider), store.sessions().map(s => s.provider)],
                [
                    ['claude-code', 'codex'],
                    ['claude-code', 'codex'],
                    ['claude-code', 'codex'],
                ],
            );
        });

        test("the agents a history holds are each table's: one agent's requests beside another's limits, changes of owner or requests alone are two agents' rows", () => {
            const fresh = (name: string) => {
                assert.ok(sqlite, 'this runtime has no node:sqlite');
                const store = ready(UsageStore.open(sqlite, path.join(dir, name, 'usage.sqlite')));
                opened.push(store);
                store.transaction(() => both(store));
                return store;
            };
            // Claude Code's requests; Codex's limit alone.
            const limits = fresh('limits');
            limits.transaction(() => {
                limits.upsertRequests([req({ messageId: 'm', timestamp: t(1), input: 1 })]);
                limits.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 'session-a', timestamp: t(2), limitType: 'five_hour', resetsAt: null, owner: null }]);
            });
            assert.deepStrictEqual(
                limits.read(() => limits.sessions().map(s => [s.provider, s.limitSpans.length])),
                [
                    ['claude-code', 0],
                    ['codex', 1],
                ],
            );
            // Claude Code's requests; Codex's change of owner alone.
            const changes = fresh('changes');
            changes.transaction(() => {
                changes.upsertRequests([req({ messageId: 'm', timestamp: t(1), input: 1 })]);
                changes.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(2))], new Map(), false);
            });
            assert.deepStrictEqual(
                changes.read(() => changes.sessions().map(s => [s.provider, s.owners.map(o => o.owner)])),
                [
                    ['claude-code', []],
                    ['codex', [X]],
                ],
            );
            // Claude Code's limit and change of owner; Codex's requests alone.
            const requests = fresh('requests');
            requests.transaction(() => {
                requests.insertLimitHits([{ provider: 'claude-code', uuid: 'h', sessionId: 'session-a', timestamp: t(2), limitType: 'five_hour', resetsAt: null, owner: null }]);
                requests.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(1))], new Map(), false);
                requests.upsertRequests([codex({ messageId: 'n', timestamp: t(3), input: 10 })]);
            });
            assert.deepStrictEqual(
                requests.read(() => requests.bucketSums(0).map(r => [r.provider, r.input])),
                [['codex', 10]],
            );
            // Codex's rows alone, read by id: Codex's, the session of Claude Code's of that id given none of them.
            const codexAlone = fresh('codex');
            codexAlone.transaction(() => {
                codexAlone.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(1)), change(100, Y, t(5))], new Map(), false);
                codexAlone.upsertRequests([codex({ messageId: 'n', timestamp: t(3), input: 10 }), codex({ messageId: 'n2', timestamp: t(6), input: 20, byteOffset: 10 })]);
                codexAlone.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 'session-a', timestamp: t(7), limitType: 'five_hour', resetsAt: null, owner: null }]);
            });
            const read = () => ({
                sums: codexAlone.bucketSums(0).map(r => [r.provider, r.input]).sort(),
                sessions: codexAlone.sessions().map(s => [s.provider, s.owners.length, s.uses.length, s.limitSpans.length]),
            });
            assert.deepStrictEqual(codexAlone.read(read), {
                sums: [
                    ['codex', 10],
                    ['codex', 20],
                ],
                sessions: [
                    ['claude-code', 0, 0, 0],
                    ['codex', 2, 2, 1],
                ],
            });
            assert.deepStrictEqual(read(), codexAlone.read(read));
        });

        test("a history of one agent's rows reads by id as it reads by agent and id, and as beside another agent's", () => {
            assert.ok(sqlite, 'this runtime has no node:sqlite');
            const owners = [A, B, { accountUuid: 'c', organizationUuid: null }];
            const sorted = <T>(rows: T[]) => [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
            // The order of a session's spans is no read's.
            const sessions = (rows: ReturnType<UsageStore['sessions']>) => rows.map(s => ({ ...s, limitSpans: sorted(s.limitSpans), uses: sorted(s.uses) }));
            let switched = 0;
            for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
                const random = seeded(seed);
                const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)];
                const store = ready(UsageStore.open(sqlite, path.join(dir, `seed-${seed}`, 'usage.sqlite')));
                opened.push(store);
                store.transaction(() => {
                    for (let s = 0; s < 8; s++) {
                        const id = `session-${s}`;
                        const main = `/root/projects/p/${id}.jsonl`;
                        const sub = `/root/projects/p/${id}/subagents/agent-${s}.jsonl`;
                        store.upsertSession('claude-code', { sessionId: id, root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(0), lastTs: t(150) });
                        // Up to three changes of owner, some with no request after them yet.
                        const changes = Array.from({ length: Math.floor(random() * 4) }, (_, i) =>
                            change(i * 100, pick(owners), random() < 0.2 ? null : t(i * 40 + Math.floor(random() * 40)), id),
                        );
                        store.putOwnerChanges('claude-code', main, 'p', changes, new Map(), false);
                        store.upsertRequests(
                            Array.from({ length: Math.floor(random() * 12) }, (_, i) => {
                                const task = random() < 0.4;
                                return req({
                                    messageId: `${id}-${i}`,
                                    sessionId: id,
                                    file: task ? sub : main,
                                    kind: task ? 'task' : 'main',
                                    isMain: !task,
                                    timestamp: t(Math.floor(random() * 150)),
                                    model: pick(['claude-opus-5-5', 'claude-sonnet-5-5']),
                                    input: Math.floor(random() * 1000),
                                    owner: !task && random() < 0.5 ? pick(owners) : null,
                                    byteOffset: i * 10,
                                });
                            }),
                        );
                        store.insertLimitHits(
                            Array.from({ length: Math.floor(random() * 3) }, (_, i) => ({
                                provider: 'claude-code' as const,
                                uuid: `${id}-h${i}`,
                                sessionId: id,
                                timestamp: t(Math.floor(random() * 150)),
                                limitType: 'five_hour',
                                resetsAt: null,
                                owner: random() < 0.5 ? pick(owners) : null,
                            })),
                        );
                    }
                });
                const reads = () => ({
                    sessions: sessions(store.sessions()),
                    until: sessions(store.sessions(t(100))),
                    sums: sorted(store.bucketSums(0)),
                    sumsUntil: sorted(store.bucketSums(t(20), t(100))),
                });
                // In a read, by id alone; outside one, by agent and id.
                const alone = store.read(reads);
                assert.deepStrictEqual(alone, reads(), `seed ${seed}`);
                switched += alone.sessions.filter(s => s.uses.length > 0).length;
                // Beside another agent's sessions, its own read the same.
                store.transaction(() => {
                    store.upsertSession('codex', { sessionId: 'other', root: '/codex', cwd: null, cwdTs: null, projectDir: '', firstTs: t(1), lastTs: t(2) });
                    store.putOwnerChanges('codex', ROLLOUT, '', [change(0, X, t(1), 'other'), change(100, Y, t(2), 'other')], new Map(), false);
                    store.upsertRequests([codex({ messageId: 'n', sessionId: 'other', timestamp: t(2), input: 5 })]);
                    store.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 'other', timestamp: t(2), limitType: 'five_hour', resetsAt: null, owner: null }]);
                });
                const beside = store.read(reads);
                assert.deepStrictEqual(
                    {
                        sessions: beside.sessions.filter(s => s.provider === 'claude-code'),
                        until: beside.until.filter(s => s.provider === 'claude-code'),
                        sums: beside.sums.filter(r => r.provider === 'claude-code'),
                        sumsUntil: beside.sumsUntil.filter(r => r.provider === 'claude-code'),
                    },
                    alone,
                    `seed ${seed}`,
                );
            }
            // Sessions made with more than one account were among them.
            assert.ok(switched > 5, String(switched));
        });
    });

    test("a version 5 history gains each account's plan, none until a read reports one, with no backup or compaction, every row kept", () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ messageId: 'kept', owner: A })]));
        store.close();
        opened.length = 0;
        asSchema(file, 5);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const prototype = sqlite.DatabaseSync.prototype as unknown as { exec: (this: unknown, sql: string) => void };
        const exec = prototype.exec;
        const statements: string[] = [];
        prototype.exec = function (this: unknown, sql: string) {
            statements.push(sql);
            exec.call(this, sql);
        };
        let migrated: UsageStore;
        try {
            migrated = ready(open());
        } finally {
            prototype.exec = exec;
        }
        assert.deepStrictEqual(statements.filter(sql => /VACUUM/.test(sql)), [], 'it only adds: nothing to back up or give back');
        assert.deepStrictEqual(fs.readdirSync(path.dirname(file)).filter(name => name.includes('.bak-v')), []);
        assert.deepStrictEqual([...migrated.requests()].map(r => [r.messageId, r.owner]), [['kept', A]]);
        assert.deepStrictEqual([...migrated.accountPlans('claude-code')], []);
        assert.ok(codexUsesIndexed(file), "Codex's requests not indexed by account");
        const X = { accountUuid: 'user-x', organizationUuid: 'w' };
        migrated.transaction(() => {
            migrated.upsertRequests([req({ provider: 'codex', messageId: 'x', sessionId: 'sx', owner: X })]);
            migrated.notePlan('codex', X, 'plus', 10);
        });
        assert.deepStrictEqual([...migrated.accountPlans('codex')], [['user-x/w', 'plus']]);
    });

    test("a Codex account's plan is its newest thread's first, whatever order its threads are read in", () => {
        const store = ready(open());
        const X = { accountUuid: 'user-x', organizationUuid: null };
        store.transaction(() => {
            store.upsertRequests([req({ provider: 'codex', messageId: 'x', sessionId: 'sx', owner: X })]);
            store.notePlan('codex', X, 'pro', 20);
            // An older thread read later.
            store.notePlan('codex', X, 'plus', 10);
        });
        assert.deepStrictEqual([...store.accountPlans('codex')], [['user-x/', 'pro']]);
        store.transaction(() => store.notePlan('codex', X, 'team', 30));
        assert.deepStrictEqual([...store.accountPlans('codex')], [['user-x/', 'team']]);
        assert.deepStrictEqual([...store.accountPlans('claude-code')], []);
    });

    test('a plan alone names no account: one no request or limit recorded gets no row, and none left unnumbered', () => {
        const store = ready(open());
        const X = { accountUuid: 'user-x', organizationUuid: 'w' };
        const Y = { accountUuid: 'user-x', organizationUuid: 'v' };
        store.transaction(() => {
            store.upsertRequests([req({ provider: 'codex', messageId: 'x', sessionId: 'sx', owner: X })]);
            // A thread stopped before its first response, in another workspace: its plan, and nothing it used.
            store.notePlan('codex', Y, 'team', 20);
            store.notePlan('codex', X, 'plus', 10);
            store.numberAccounts('codex');
        });
        assert.deepStrictEqual([...store.accountPlans('codex')], [['user-x/w', 'plus']]);
        assert.deepStrictEqual([...store.accountNumbers('codex').keys()], ['user-x/w']);
        assert.strictEqual(store.hasUnnumberedAccounts('codex'), false);
    });

    test("Codex's accounts are numbered by what its rows record, by first use, apart from Claude Code's, and keep their numbers when its rows are forgotten and read again", () => {
        const store = ready(open());
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const X = { accountUuid: 'user-x', organizationUuid: 'w' };
        const Y = { accountUuid: 'user-y', organizationUuid: null };
        const Z = { accountUuid: 'user-z', organizationUuid: null };
        const ROLLOUT = '/codex/sessions/2026/11/05/rollout-2026-11-05T10-00-00-s.jsonl';
        const rows = (first: SessionOwner, then: SessionOwner) => {
            store.upsertRequests([
                req({ provider: 'codex', messageId: 'r1', sessionId: 's1', file: ROLLOUT, timestamp: t(5), owner: first }),
                req({ provider: 'codex', messageId: 'r0', sessionId: 's0', file: ROLLOUT, timestamp: t(0), owner: null }),
            ]);
            // Used first in a limit, before any request.
            store.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 's2', timestamp: t(1), limitType: 'five_hour', resetsAt: null, owner: then }]);
        };
        store.transaction(() => rows(X, Y));
        assert.strictEqual(store.hasUnnumberedAccounts('codex'), true);
        store.transaction(() => store.numberAccounts('codex'));
        const ordinals = () => Object.fromEntries([...store.accountNumbers('codex')].map(([key, n]) => [key, n.ordinal]));
        assert.deepStrictEqual(ordinals(), { 'user-y/': 1, 'user-x/w': 2 });
        assert.deepStrictEqual([store.hasUnnumberedAccounts('codex'), store.accountNumbers('claude-code').size], [false, 0]);
        // Forgotten, as a newer parser does, and read again in another order: the numbers stay, and a newer account takes the next.
        store.transaction(() => store.putFile({ ...checkpoint(ROLLOUT, 's1', CODEX_ROWS_SINCE - 1), provider: 'codex' }));
        assert.strictEqual(store.transaction(() => store.forgetReadsBefore('codex', CODEX_ROWS_SINCE)), true);
        store.transaction(() => {
            rows(Y, X);
            store.upsertRequests([req({ provider: 'codex', messageId: 'r9', sessionId: 's9', file: ROLLOUT, timestamp: t(9), owner: Z })]);
            store.numberAccounts('codex');
        });
        assert.deepStrictEqual(ordinals(), { 'user-y/': 1, 'user-x/w': 2, 'user-z/': 3 });
    });

    test("each of Codex's accounts' uses: its sessions, and its first and last request or limit before the clock, those that record none as none", () => {
        const store = ready(open());
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const X = { accountUuid: 'user-x', organizationUuid: 'w' };
        store.transaction(() => {
            store.upsertRequests([
                req({ provider: 'codex', messageId: 'a', sessionId: 's1', timestamp: t(1), owner: X }),
                req({ provider: 'codex', messageId: 'b', sessionId: 's2', timestamp: t(3), owner: X }),
                req({ provider: 'codex', messageId: 'c', sessionId: 's3', timestamp: t(2), owner: null }),
                // Dated past the clock: none of the uses yet.
                req({ provider: 'codex', messageId: 'ahead', sessionId: 's4', timestamp: t(100), owner: X }),
                // Another agent's, of an account that reads the same: never Codex's.
                req({ provider: 'claude-code', messageId: 'claude', sessionId: 's1', timestamp: t(0), owner: X }),
            ]);
            store.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 's5', timestamp: t(4), limitType: 'five_hour', resetsAt: null, owner: X }]);
        });
        assert.deepStrictEqual(store.accountUses('codex', t(50)), [
            { owner: X, sessions: 3, firstTs: t(1), lastTs: t(4) },
            { owner: null, sessions: 1, firstTs: t(2), lastTs: t(2) },
        ]);
        // Claude Code's are numbered by its sessions' changes of owner, never by its rows: none here.
        assert.deepStrictEqual(store.accountUses('claude-code', t(50)), []);
    });

    test("a history a build of 2.6.0 brought to version 6 before Codex's requests were indexed by account is indexed when opened", () => {
        ready(open()).close();
        opened.length = 0;
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(file);
        raw.exec('DROP INDEX requests_codex_uses');
        raw.close();
        assert.ok(!codexUsesIndexed(file));
        ready(open()).close();
        opened.length = 0;
        assert.ok(codexUsesIndexed(file));
    });

    test("Codex's account uses are read from the index of its requests by account alone, with no statistics to steer the planner to it", () => {
        ready(open()).close();
        opened.length = 0;
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(file, { readOnly: true });
        try {
            const plan = raw.prepare(`EXPLAIN QUERY PLAN ${CODEX_ACCOUNT_USES}`).all({ until: 1 }).map(row => String(row.detail));
            assert.ok(plan.includes('SEARCH requests USING COVERING INDEX requests_codex_uses (provider=?)'), plan.join('\n'));
            assert.strictEqual(raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get(), undefined);
        } finally {
            raw.close();
        }
    });

    test("an agent's accounts are numbered and named among its own, and what builds of 2.4.0 made before its release wrote is undone in Claude Code's files alone", () => {
        const store = ready(open());
        const t = (minute: number) => Date.UTC(2026, 10, 5, 10, minute);
        const X = { accountUuid: 'x', organizationUuid: null };
        const ROLLOUT = '/codex/sessions/2026/11/05/rollout-2026-11-05T10-00-00-s.jsonl';
        store.transaction(() => {
            // Another agent's account, used first and numbered first among its
            // own, by what its rows record: Codex's keep no change of owner.
            store.upsertSession('codex', { sessionId: 's', root: '/codex', cwd: null, cwdTs: null, projectDir: '', firstTs: t(1), lastTs: t(1) });
            store.upsertRequests([req({ provider: 'codex', messageId: 'first', sessionId: 's', file: ROLLOUT, timestamp: t(1), owner: X })]);
            store.rememberAccounts('codex', [{ ...X, email: 'x@example.com', organizationName: null }], 1);
            store.numberAccounts('codex');
            store.upsertSession('claude-code', { sessionId: 'session-a', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: t(2), lastTs: t(2) });
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, t(2))], new Map(), false);
            store.numberAccounts('claude-code');
        });
        const ordinals = (provider: 'claude-code' | 'codex') => Object.fromEntries([...store.accountNumbers(provider)].map(([key, n]) => [key, n.ordinal]));
        assert.deepStrictEqual([ordinals('claude-code'), ordinals('codex')], [{ 'a/o': 1 }, { 'x/': 1 }]);
        assert.deepStrictEqual([store.accountNames('claude-code'), store.accountNames('codex').map(n => n.email)], [[], ['x@example.com']]);

        // Rows of another agent at a parser number those builds used, with owners, in a session Claude Code
        // has too: none is theirs to undo, and they make no Claude Code row theirs.
        const ROLLOUT_A = '/codex/sessions/2026/11/05/rollout-2026-11-05T10-00-00-session-a.jsonl';
        const SUB = '/root/projects/p/session-a/subagents/agent-x.jsonl';
        const checkpoint = (provider: 'claude-code' | 'codex', path: string, kind: 'main' | 'task', sessionId: string) => ({
            provider, path, root: '/r', kind, sessionId, runId: null, agentId: null, projectDir: 'p', dev: null, ino: null, size: 1, mtimeMs: 1,
            offset: 1, tailHash: null, parserVersion: 3, oversizeLines: 0, malformedLines: 0, newestVersion: null, readerState: null,
        });
        const hit = (provider: 'claude-code' | 'codex', uuid: string, sessionId: string, owner: SessionOwner) =>
            ({ provider, uuid, sessionId, timestamp: t(3), limitType: 'five_hour', resetsAt: null, owner });
        store.transaction(() => {
            store.putFile(checkpoint('codex', ROLLOUT, 'main', 's'));
            store.putFile(checkpoint('codex', `${ROLLOUT}.child`, 'task', 's'));
            store.putFile(checkpoint('codex', ROLLOUT_A, 'main', 'session-a'));
            store.upsertRequests([req({ provider: 'codex', messageId: 'k', sessionId: 's', file: `${ROLLOUT}.child`, kind: 'task', owner: X, parserVersion: 3 })]);
            store.insertLimitHits([hit('codex', 'h', 'session-a', X), hit('claude-code', 'hs', 's', A)]);
        });
        const state = () => [
            ...[['codex', ROLLOUT], ['codex', `${ROLLOUT}.child`], ['codex', ROLLOUT_A], ['claude-code', MAIN], ['claude-code', SUB]].map(
                ([provider, path]) => store.getFile(provider as 'claude-code' | 'codex', path)?.parserVersion ?? null,
            ),
            Object.fromEntries([...store.requests()].map(r => [`${r.provider}:${r.messageId}`, r.owner?.accountUuid ?? null])),
            Object.fromEntries(store.limitHits().map(h => [`${h.provider}:${h.uuid}`, h.owner?.accountUuid ?? null])),
        ];
        assert.strictEqual(store.transaction(() => store.undoPrereleasePasses()), false, 'only Claude Code files are such builds');
        assert.deepStrictEqual(state(), [3, 3, 3, null, null, { 'codex:first': 'x', 'codex:k': 'x' }, { 'codex:h': 'x', 'claude-code:hs': 'a' }]);

        // Now one such build's pass over Claude Code's session-a: it alone is undone.
        store.transaction(() => {
            store.putFile(checkpoint('claude-code', MAIN, 'main', 'session-a'));
            store.putFile(checkpoint('claude-code', SUB, 'task', 'session-a'));
            store.upsertRequests([req({ messageId: 'c1', file: SUB, kind: 'task', owner: A, parserVersion: 3 })]);
            store.insertLimitHits([hit('claude-code', 'ha', 'session-a', A)]);
        });
        assert.strictEqual(store.transaction(() => store.undoPrereleasePasses()), true);
        assert.deepStrictEqual(state(), [
            3,
            3,
            3,
            OWNERS_SINCE - 1,
            PARSER_VERSION,
            { 'claude-code:c1': null, 'codex:first': 'x', 'codex:k': 'x' },
            { 'claude-code:ha': null, 'claude-code:hs': 'a', 'codex:h': 'x' },
        ]);
    });

    test('an account first used in a session with no request, only a limit reached, is numbered by when it was', () => {
        const store = ready(open());
        store.transaction(() => {
            // s5 reached Z's limit at 1 and made no request; s6 made Y's first at 3.
            store.upsertSession('claude-code', { sessionId: 's5', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: null, lastTs: null });
            store.upsertSession('claude-code', { sessionId: 's6', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: 3, lastTs: 3 });
            store.putOwnerChanges('claude-code', '/root/projects/p/s5.jsonl', 'p', [change(0, { accountUuid: 'z', organizationUuid: null }, 1, 's5')], new Map(), false);
            store.putOwnerChanges('claude-code', '/root/projects/p/s6.jsonl', 'p', [change(0, { accountUuid: 'y', organizationUuid: null }, 3, 's6')], new Map(), false);
            // s7 was quit before it asked anything: its owner was never used.
            store.upsertSession('claude-code', { sessionId: 's7', root: '/root', cwd: null, cwdTs: null, projectDir: 'p', firstTs: null, lastTs: null });
            store.putOwnerChanges('claude-code', '/root/projects/p/s7.jsonl', 'p', [change(0, { accountUuid: 'h', organizationUuid: null }, null, 's7')], new Map(), false);
            store.numberAccounts('claude-code');
        });
        assert.deepStrictEqual(Object.fromEntries([...store.accountNumbers('claude-code')].map(([key, n]) => [key, n.ordinal])), { 'z/': 1, 'y/': 2 });
    });

    test('a Clear in a build before this schema, which knows nothing of accounts, leaves no account named on disk', () => {
        // As 2.3.0 runs it, in a window not reloaded since the update.
        const store = ready(open());
        store.transaction(() => {
            store.upsertRequests([req({ owner: { accountUuid: 'a', organizationUuid: null } })]);
            store.rememberAccounts('claude-code', [{ accountUuid: 'a', organizationUuid: null, email: 'Secret-Person-0xFACE@example.com', organizationName: 'Secret-Org-0xFEED' }], 1);
            store.putOwnerChanges('claude-code', MAIN, 'p', [change(0, A, 10, 'Secret-Session-0xBEEF')], new Map(), false);
        });
        assert.ok(holding('Secret-Person-0xFACE').length > 0);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const old = new sqlite.DatabaseSync(file);
        try {
            old.exec('PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
            for (const table of ['files', 'read_guards', 'requests', 'paths', 'sessions', 'compactions', 'limit_hits']) {
                old.exec(`DELETE FROM ${table}`);
            }
            old.exec("DELETE FROM lease; UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'store_generation'");
            old.exec('COMMIT');
            old.exec('VACUUM');
            old.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        } finally {
            old.close();
        }
        assert.deepStrictEqual(store.accountNames('claude-code'), []);
        assert.deepStrictEqual(
            [holding('Secret-Person-0xFACE'), holding('Secret-Org-0xFEED'), holding('Secret-Session-0xBEEF')],
            [[], [], []],
            "an account's name, or a session's change of owner, is still on disk",
        );
        // Another update of the generation, with the history not empty, empties nothing.
        store.transaction(() => {
            store.upsertRequests([req()]);
            store.rememberAccounts('claude-code', [{ accountUuid: 'a', organizationUuid: null, email: 'a@example.com', organizationName: null }], 2);
        });
        const raw = new sqlite.DatabaseSync(file);
        raw.exec("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'store_generation'");
        raw.close();
        assert.strictEqual(store.accountNames('claude-code').length, 1);
    });

    test('account names are kept as Claude Code last gave them, and kept once it no longer does', () => {
        const store = ready(open());
        store.transaction(() =>
            store.rememberAccounts(
                'claude-code',
                [
                    { accountUuid: 'a', organizationUuid: 'o', email: 'one@example.com', organizationName: 'Org' },
                    { accountUuid: 'b', organizationUuid: null, email: 'two@example.com', organizationName: null },
                ],
                1,
            ),
        );
        // Signed in to a again later, its organization renamed, its email not given this time.
        store.transaction(() => store.rememberAccounts('claude-code', [{ accountUuid: 'a', organizationUuid: 'o', email: null, organizationName: 'Org 2' }], 2));
        assert.deepStrictEqual(store.accountNames('claude-code'), [
            { accountUuid: 'a', organizationUuid: 'o', email: 'one@example.com', organizationName: 'Org 2' },
            { accountUuid: 'b', organizationUuid: null, email: 'two@example.com', organizationName: null },
        ]);
        store.clear();
        assert.deepStrictEqual(store.accountNames('claude-code'), [], 'Clear forgets them with the rest');
    });

    test('a build before this schema that had the history open as it was migrated stops writing, and says to reload', () => {
        // A window not reloaded since the update. 2.2.0 takes itself for
        // outdated, as when a newer parser has held the lease, once its
        // parser is older than `max_parser_version`; and its upsert would
        // write a path where an id now goes.
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req()]));
        store.close();
        opened.length = 0;
        asSchema(file, 2);
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const old = new sqlite.DatabaseSync(file);
        try {
            const newest = () => Number((old.prepare("SELECT value FROM meta WHERE key = 'max_parser_version'").get() as { value: string } | undefined)?.value ?? 0);
            assert.strictEqual(newest(), 0);
            const migrated = ready(open());
            for (const parser of [2, 1_000]) {
                assert.ok(parser < newest(), `a build at parser ${parser} would go on importing`);
            }
            const write = old.prepare(
                `INSERT INTO requests (provider, message_id, parser_version, file, byte_offset, is_main, complete, ts, session_id, kind, model)
                 VALUES ('claude-code', 'msg_2', 2, '/root/projects/p/session-a.jsonl', 0, 1, 1, 0, 'session-a', 'main', 'm')`,
            );
            assert.throws(() => write.run(), /TEXT value in INTEGER column/);
            // This build is not outdated by it.
            assert.ok(!migrated.outdated(2));
            assert.ok(migrated.acquireLease('import', 'window-a', 2));
        } finally {
            old.close();
        }
    });

    test("a request's more complete record replaces its speed and where it ran with the rest of it", () => {
        const store = ready(open());
        store.transaction(() => store.upsertRequests([req({ messageId: 'm', output: 1 })]));
        store.transaction(() => store.upsertRequests([req({ messageId: 'm', output: 50, byteOffset: 10, speed: 'fast', inferenceGeo: 'us' })]));
        assert.deepStrictEqual([...store.requests()].map(r => [r.output, r.speed, r.inferenceGeo]), [[50, 'fast', 'us']]);
    });

    test('request sums are apart by speed, where the requests ran, and their prompt size past 100,000 and 200,000', () => {
        const store = ready(open());
        let n = 0;
        const sent = (input: number, extra: Partial<UsageRequest> = {}) =>
            req({ messageId: `m${++n}`, requestId: `r${n}`, input, cacheCreation: 0, cacheRead: 0, output: 1, ...extra });
        store.transaction(() =>
            store.upsertRequests([
                // Input, cache writes and cache reads together: 100,000, 100,001, 200,000 and 200,001.
                sent(100_000),
                sent(60_000, { cacheRead: 40_001 }),
                sent(200_000),
                sent(100_000, { cacheCreation: 100_001 }),
                sent(10, { speed: 'fast' }),
                sent(10, { inferenceGeo: 'us' }),
                // A counter missing: its size is unknown.
                sent(10, { cacheRead: null }),
            ]),
        );
        const sums = store.bucketSums(0).map(s => [s.promptSize, s.speed, s.inferenceGeo, s.requests]);
        assert.deepStrictEqual(sums.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)), [
            ['100k-to-200k', null, null, 2],
            ['over-200k', null, null, 1],
            ['up-to-100k', 'fast', null, 1],
            ['up-to-100k', null, 'us', 1],
            ['up-to-100k', null, null, 1],
            [null, null, null, 1],
        ]);
    });

    test('a read sees one snapshot, whatever another window commits during it', () => {
        const store = ready(open());
        const other = ready(open());
        store.transaction(() => store.upsertRequests([req()]));
        const seen = store.read(() => {
            const before = [...store.requests()].length;
            other.transaction(() => other.upsertRequests([req({ messageId: 'msg_2', requestId: 'req_2' })]));
            return [before, [...store.requests()].length];
        });
        assert.deepStrictEqual(seen, [1, 1]);
        assert.strictEqual([...store.requests()].length, 2);
        assert.throws(() => store.read(() => { throw new Error('inside'); }), /inside/);
        assert.strictEqual(store.read(() => [...store.requests()].length), 2, 'a failed read left its transaction open');
    });

    test('a history created by a newer version opens read-only', () => {
        const first = ready(open());
        first.close();
        opened.length = 0;
        assert.ok(sqlite);
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
        raw.close();

        const result = open();
        assert.strictEqual(result.status, 'read-only');
        const store = result.store;
        assert.strictEqual([...store.requests()].length, 0, 'it should still be readable');
        assert.throws(() => store.transaction(() => store.upsertRequests([req()])), /newer LLM Tokenizer/);
    });

    test('a history a newer version created opens read-only, even without a column this version writes', () => {
        // As schema 3 had to keep the path's column, for the builds before it.
        ready(open()).close();
        opened.length = 0;
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(file);
        raw.exec(`ALTER TABLE requests DROP COLUMN request_id; PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
        raw.close();
        const result = open();
        assert.strictEqual(result.status, 'read-only', JSON.stringify(result));
        assert.strictEqual(result.store.coverage().requests, 0);
    });

    for (const [what, schema] of [
        ['creates', 0],
        ['migrates', 2],
    ] as const) {
        test(`a history a newer build ${what} at the moment this one opens it opens read-only`, () => {
            // Both windows read the old version; the newer build has given it
            // its own by the time this one holds the write lock.
            assert.ok(sqlite, 'this runtime has no node:sqlite');
            const base = sqlite;
            if (schema > 0) {
                ready(open()).close();
                opened.length = 0;
                asSchema(file, 2);
            }
            const race = racing(() => {
                if (schema === 0) {
                    ready(UsageStore.open(base, file)).close();
                }
                const newer = new base.DatabaseSync(file);
                newer.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
                newer.close();
            });
            const result = UsageStore.open(race.sqlite, file);
            assert.ok(race.raced(), 'nothing ran between the two reads');
            if (result.status === 'ready' || result.status === 'read-only') {
                opened.push(result.store);
            }
            assert.strictEqual(result.status, 'read-only', JSON.stringify(result));
            assert.strictEqual(result.schema, SCHEMA_VERSION + 1);
            const store = result.store;
            assert.strictEqual(store.coverage().requests, 0);
            assert.throws(() => store.transaction(() => store.upsertRequests([req()])), /newer LLM Tokenizer/);
        });
    }

    test('a corrupt history opens as corrupt, and is left exactly as it is', () => {
        // Not renamed, not rewritten: a window may still have it open, and
        // it is the only copy of what the records on disk no longer hold.
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const bytes = Buffer.from('this is not a database, '.repeat(400));
        fs.writeFileSync(file, bytes);
        assert.deepStrictEqual(open(), { status: 'corrupt' });
        assert.ok(fs.readFileSync(file).equals(bytes), 'the corrupt file was touched');
    });

    test('a rollback journal is used where WAL cannot be trusted', () => {
        const result = open({ forceRollbackJournal: true });
        ready(result);
        assert.strictEqual(result.status === 'ready' && result.journal, 'delete');
    });

    test('one window holds the import lease until it goes quiet or is outdated', () => {
        let now = 1_000_000;
        const store = ready(open({ now: () => now }));

        assert.ok(store.acquireLease('import', 'window-a', 1));
        assert.ok(!store.acquireLease('import', 'window-b', 1), 'a fresh lease was taken over');
        now += 1_000;
        assert.ok(store.acquireLease('import', 'window-a', 1), 'its holder could not renew it');

        now += LEASE_TAKEOVER_MS + 1;
        assert.ok(store.acquireLease('import', 'window-b', 1), 'a stale lease was not released');
        assert.ok(!store.acquireLease('import', 'window-a', 1));

        // A window still running an older parser yields to a newer one at once.
        assert.ok(store.acquireLease('import', 'window-c', 2));
        assert.ok(!store.acquireLease('import', 'window-b', 1));

        // Released, it is free, for that parser or a newer one: not for the older.
        store.releaseLease('import', 'window-c');
        assert.ok(!store.acquireLease('import', 'window-b', 1), 'an older parser took the lease back');
        assert.ok(store.acquireLease('import', 'window-d', 2), 'a released lease stayed held');
    });

    test('a window that read an old version while another migrated skips what is already applied', () => {
        // Two windows opening one new store both read user_version 0; the
        // second gets the write lock after the first committed. Measured on
        // the editors' runtimes, its CREATE TABLE then failed in 1 opening in 5.
        ready(open()).close();
        opened.length = 0;
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const db = new sqlite.DatabaseSync(file);
        try {
            // A static that uses no `this`, called as a second window would.
            const migrate = (UsageStore as unknown as { migrate: (db: unknown, file: string, from: number) => number }).migrate;
            const meta = () => db.prepare('SELECT key, value FROM meta ORDER BY key').all().map(row => ({ ...row }));
            const before = meta();
            assert.strictEqual(migrate(db, file, 0), SCHEMA_VERSION);
            assert.deepStrictEqual(meta(), before, 'the second window wrote its own meta rows');
        } finally {
            db.close();
        }
    });

    test("a holder's pid is judged only on its own host", () => {
        // On a home shared over a network filesystem, another machine's pid
        // looks dead here; its lease must stand until its heartbeat ages.
        let now = 1_000_000;
        const store = ready(open({ now: () => now, isAlive: () => false }));
        assert.ok(sqlite);
        const raw = new sqlite.DatabaseSync(file);
        try {
            raw.prepare('INSERT OR REPLACE INTO lease (role, holder, host, pid, parser_version, heartbeat) VALUES (?, ?, ?, ?, ?, ?)')
                .run('import', 'remote-window', 'some-other-host', 4242, 1, now);
        } finally {
            raw.close();
        }
        assert.ok(!store.acquireLease('import', 'this-window', 1), "another host's lease was taken on a local pid check");
        now += LEASE_TAKEOVER_MS + 1;
        assert.ok(store.acquireLease('import', 'this-window', 1), 'a stale remote lease was never released');
    });

    test('Clear leaves no lease behind: one an import cut short left names this machine and a pid', () => {
        const store = ready(open());
        assert.ok(store.acquireLease('import', 'Holder-Marker-0xBEEF', 1));
        assert.deepStrictEqual(store.clear(), { settled: true, copiesLeft: 0 });
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(file);
        try {
            assert.deepStrictEqual({ ...raw.prepare('SELECT count(*) AS n FROM lease').get() }, { n: 0 });
        } finally {
            raw.close();
        }
        assert.deepStrictEqual(holding('Holder-Marker-0xBEEF'), [], "the lease's holder is still on disk");
        // Another window takes it at once.
        assert.ok(store.acquireLease('import', 'next-window', 1));
    });

    test('once a newer parser has held the lease, an older one never takes it again, Clear or not', () => {
        let now = 1_000_000;
        const store = ready(open({ now: () => now }));
        assert.ok(store.acquireLease('import', 'reloaded-window', 2));
        store.releaseLease('import', 'reloaded-window');
        assert.ok(!store.acquireLease('import', 'old-window', 1), 'the older parser took a free lease');
        now += LEASE_TAKEOVER_MS * 10;
        assert.ok(!store.acquireLease('import', 'old-window', 1), 'the older parser took it once the heartbeat aged');
        assert.deepStrictEqual([store.outdated(1), store.outdated(2)], [true, false]);
        store.clear();
        assert.ok(store.outdated(1), 'Clear let the older parser back in');
    });

    test('a lease whose holder has exited is taken over at once', () => {
        // A window closed mid-import, or a test run that ended: no need to
        // wait out the heartbeat.
        let holderAlive = true;
        const store = ready(open({ isAlive: () => holderAlive }));
        assert.ok(store.acquireLease('import', 'window-a', 1));
        assert.ok(!store.acquireLease('import', 'window-b', 1));
        holderAlive = false;
        assert.ok(store.acquireLease('import', 'window-b', 1), 'a dead holder kept the lease');
    });
});
