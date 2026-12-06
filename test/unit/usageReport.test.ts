import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { BUCKET_MS, byDay, localDate } from '../../src/usage/aggregate';
import { importRoots } from '../../src/usage/importer';
import { comparablePath, isWithin, projectLabel, sessionRoot } from '../../src/usage/projects';
import type { UsageWorkerRequest, UsageWorkerResponse } from '../../src/usage/protocol';
import { inFolders, queryReport, reportSessions, type ReportQuery } from '../../src/usage/queries';
import { buildReport, ownerAt, rangeSince, rangeUntil, type RangeKey } from '../../src/usage/report';
import { createHistory, currentHistory, publishHistory, resolveHistory } from '../../src/usage/historyFiles';
import { SCHEMA_VERSION, UsageStore, loadSqlite } from '../../src/usage/store';
import { PARSER_VERSION } from '../../src/usage/lines';
import type { SessionOwner, UsageRequest } from '../../src/usage/types';
import { WorkerHost } from '../../src/workerHost';

const FIXTURE_ROOT = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'claude-config');
const sqlite = loadSqlite();

/** The history a worker keeps in `storeFile`'s folder: the one in use there. */
const historyIn = (storeFile: string) => currentHistory(path.dirname(storeFile)) ?? storeFile;

/** Permissions hold here: not on Windows, and not for root. */
const permissionsHold = process.platform !== 'win32' && process.getuid?.() !== 0;

/** Another window starting a new history in `storeFile`'s folder, as it does for one it finds corrupt. */
function replaceHistory(storeFile: string): string {
    assert.ok(sqlite, 'this runtime has no node:sqlite');
    const folder = path.dirname(storeFile);
    const over = resolveHistory(folder).pointer;
    const file = createHistory(folder);
    const fresh = UsageStore.open(sqlite, file);
    assert.strictEqual(fresh.status, 'ready');
    fresh.store.close();
    return publishHistory(folder, file, over);
}

/** Files in `storeFile`'s folder whose bytes hold `marker`. */
function holdingMarker(storeFile: string, marker: string): string[] {
    const folder = path.dirname(storeFile);
    return fs.readdirSync(folder).filter(name => fs.statSync(path.join(folder, name)).isFile() && fs.readFileSync(path.join(folder, name)).includes(marker));
}

/** The day the fixture's requests fall on, at noon UTC: R4 is already the 10th in Rome. */
const FIXTURE_NOW = Date.UTC(2026, 9, 10, 12);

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

function request(overrides: Partial<UsageRequest>): UsageRequest {
    return {
        provider: 'claude-code',
        messageId: 'm',
        requestId: null,
        sessionId: 's',
        kind: 'main',
        isMain: true,
        timestamp: Date.UTC(2026, 9, 9, 12),
        model: 'claude-opus-5-5',
        variant: null,
        speed: null,
        inferenceGeo: null,
        input: 1,
        cacheCreation: 2,
        cacheRead: 3,
        output: 4,
        cacheWrite5m: null,
        cacheWrite1h: null,
        thinking: null,
        effort: null,
        webSearchRequests: null,
        webFetchRequests: null,
        claudeCodeVersion: null,
        agentId: null,
        runId: null,
        file: '/f.jsonl',
        byteOffset: 0,
        parserVersion: 1,
        ...overrides,
    };
}

/** One JSON line. */
const line = (record: object) => JSON.stringify(record) + '\n';

/** A main transcript's opening user record, carrying its cwd. */
function userRecord(sessionId: string, cwd: string, timestamp: string): object {
    return { type: 'user', uuid: `u-${sessionId}-${timestamp}`, sessionId, timestamp, cwd, message: { role: 'user', content: 'x' } };
}

/** An assistant record in Claude Code's own key order: the message first. */
function assistantRecord(sessionId: string, id: string, timestamp: string, output = 1): object {
    return {
        parentUuid: null,
        isSidechain: false,
        message: {
            model: 'claude-opus-5-5',
            id,
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: output },
        },
        type: 'assistant',
        uuid: `a-${id}`,
        timestamp,
        sessionId,
    };
}

suite('usage projects', () => {
    test('a session root is its cwd, cut at the first .claude/worktrees/ segment', () => {
        const cases: [string, string][] = [
            ['/repo/app', '/repo/app'],
            ['/repo/app/', '/repo/app'],
            ['/repo/.claude/worktrees/feat-x', '/repo'],
            ['/repo/.claude/worktrees/feat-x/src', '/repo'],
            // A worktree made inside a worktree still belongs to the outer repository.
            ['/repo/.claude/worktrees/a/.claude/worktrees/b', '/repo'],
            ['C:\\repo\\.claude\\worktrees\\x', 'C:\\repo'],
            ['C:\\repo/.claude\\worktrees/x', 'C:\\repo'],
            ['/.claude/worktrees/x', '/'],
            ['C:\\.claude\\worktrees\\x', 'C:\\'],
            ['/repo/.claude/worktreesX/y', '/repo/.claude/worktreesX/y'],
            ['/repo/.claude', '/repo/.claude'],
            ['/', '/'],
        ];
        assert.deepStrictEqual(
            cases.map(([cwd]) => sessionRoot(cwd)),
            cases.map(([, root]) => root),
        );
    });

    test('paths compare as their platform folds them', () => {
        // fsPath lower-cases a drive letter that a recorded cwd keeps upper.
        assert.ok(isWithin('C:\\Users\\m\\repo\\pkg', 'c:\\users\\m\\repo', 'win32'));
        assert.ok(isWithin('C:/Users/m/repo', 'C:\\Users\\m\\repo\\', 'win32'));
        assert.ok(isWithin('\\\\srv\\share\\repo', '\\\\srv\\share\\', 'win32'));
        assert.ok(isWithin('D:\\x', 'D:\\', 'win32'));
        assert.ok(!isWithin('C:\\x', 'D:\\', 'win32'));
        // APFS folds case and Unicode normalisation by default; ext4 neither.
        assert.ok(isWithin('/Repo/a', '/repo', 'darwin'));
        assert.ok(!isWithin('/Repo/a', '/repo', 'linux'));
        assert.ok(isWithin('/caf\u00e9', '/cafe\u0301', 'darwin'));
        assert.ok(!isWithin('/caf\u00e9', '/cafe\u0301', 'linux'));
        // A shared prefix is not a parent folder.
        assert.ok(!isWithin('/repo2', '/repo', 'linux'));
        assert.ok(isWithin('/anything', '/', 'linux'));
        assert.strictEqual(comparablePath('/repo///', 'linux'), '/repo');
    });

    test('a project is labelled by its last folder, or as Unattributed', () => {
        assert.strictEqual(projectLabel({ kind: 'root', path: '/repo/app' }), 'app');
        assert.strictEqual(projectLabel({ kind: 'root', path: 'C:\\work\\api' }), 'api');
        assert.strictEqual(projectLabel({ kind: 'root', path: '/' }), '/');
        assert.strictEqual(projectLabel({ kind: 'unattributed', projectDir: '-repo-app' }), 'Unattributed (-repo-app)');
        // A Codex session whose rollouts name no cwd: its agent's layout has no folder for it.
        assert.strictEqual(projectLabel({ kind: 'unattributed', projectDir: '' }), 'Unattributed');
    });
});

suite('usage report', () => {
    let tmp: string;
    let stores: UsageStore[] = [];

    function freshStore(): UsageStore {
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const result = UsageStore.open(sqlite, path.join(tmp, 'store', `usage-${stores.length}.sqlite`));
        assert.strictEqual(result.status, 'ready');
        stores.push(result.store);
        return result.store;
    }

    /** A query on this machine's paths as they are, unresolved: the fixture's folders do not exist. */
    const query = (overrides: Partial<ReportQuery> = {}): ReportQuery => ({
        range: 'coverage',
        zone: 'Europe/Rome',
        workspaceFolders: null,
        now: FIXTURE_NOW,
        platform: 'linux',
        realpath: p => p,
        ...overrides,
    });

    /** Write `records` as `<tmp>/root/projects/<dir>/<file>`. */
    function transcript(dir: string, file: string, records: object[]): void {
        const full = path.join(tmp, 'root', 'projects', dir, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, records.map(line).join(''));
    }

    setup(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-report-'));
    });

    teardown(() => {
        for (const store of stores) {
            store.close();
        }
        stores = [];
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('the fixtures report the totals worked out by hand', async () => {
        const store = freshStore();
        await importRoots(store, [FIXTURE_ROOT]);
        const report = queryReport(store, query());

        assert.deepStrictEqual([report.from, report.to, report.zone, report.scope], ['2026-10-09', '2026-10-10', 'Europe/Rome', 'all']);
        assert.deepStrictEqual(
            [report.totals.input, report.totals.cacheCreation, report.totals.cacheRead, report.totals.output, report.totals.processed],
            [197, 61, 917, 103, 1_278],
        );
        assert.strictEqual(report.totals.coverage.requests, 4);
        assert.deepStrictEqual(report.days.map(d => [d.date, d.totals.processed]), [['2026-10-09', 1_262], ['2026-10-10', 16]]);
        assert.deepStrictEqual(report.models.map(m => [m.model, m.variant, m.totals.processed]), [
            ['claude-opus-5-5', null, 1_068],
            ['claude-opus-5-5', '1m', 210],
        ]);
        assert.deepStrictEqual(report.kinds.map(k => [k.kind, k.totals.processed]), [['main', 1_240], ['task', 22], ['workflow', 16]]);
        assert.deepStrictEqual(report.efforts.map(e => [e.effort, e.totals.processed]), [[null, 1_068], ['high', 210]]);
        assert.deepStrictEqual(report.projects.map(p => [p.label, p.project, p.sessions, p.totals.processed]), [
            ['app', { kind: 'root', path: '/repo/app' }, 1, 1_278],
        ]);
        const [session] = report.sessions;
        assert.deepStrictEqual(
            [session.sessionId, session.firstTs, session.lastTs, session.totals.processed],
            ['sess-main-1', Date.parse('2026-10-09T10:00:06.000Z'), Date.parse('2026-10-09T23:30:00.000Z'), 1_278],
        );
        assert.deepStrictEqual(session.compactions.map(c => [c.trigger, c.preTokens, c.postTokens]), [['auto', 160_000, 12_000]]);
        assert.deepStrictEqual(report.limitWindows, [
            { provider: 'claude-code', account: 'none', limitType: 'five_hour', resetsAt: 1791561600, hits: 1, firstTs: Date.parse('2026-10-09T10:06:00.000Z'), date: '2026-10-09' },
        ]);
        assert.deepStrictEqual(report.omitted, { sessions: 0, projects: 0, models: 0, efforts: 0, dayModels: 0, limitWindows: 0, accounts: 0, accountsSeen: 0 });
        assert.deepStrictEqual([report.coverage.requests, report.coverage.files], [4, 4]);
    });

    test('a range starts on its local day, and Today is where the reader is', async () => {
        const store = freshStore();
        await importRoots(store, [FIXTURE_ROOT]);
        const processed = (range: RangeKey, zone: string) => {
            const report = queryReport(store, query({ range, zone }));
            return [report.from, report.totals.processed];
        };
        // R4, at 23:30 UTC on the 9th, is already the 10th in Rome.
        assert.deepStrictEqual(processed('today', 'Europe/Rome'), ['2026-10-10', 16]);
        assert.deepStrictEqual(processed('today', 'UTC'), ['2026-10-10', 0]);
        assert.deepStrictEqual(processed('7d', 'Europe/Rome'), ['2026-10-04', 1_278]);
        assert.deepStrictEqual(processed('30d', 'UTC'), ['2026-09-11', 1_278]);

        const since = rangeSince('today', 'Europe/Rome', FIXTURE_NOW);
        assert.strictEqual(since % BUCKET_MS, 0);
        assert.ok(since <= Date.parse('2026-10-09T22:00:00.000Z'), 'the bound cuts into the first local day');
    });

    test('15-minute buckets fold into the same days as the requests themselves, in every zone', () => {
        // Around the April and October changes, in zones with half- and
        // quarter-hour offsets and the two extremes, ±14 and −11.
        const random = seeded(2026);
        const windows = [Date.UTC(2026, 2, 20), Date.UTC(2026, 9, 15)];
        const span = 27 * 86_400_000;
        const requests: UsageRequest[] = Array.from({ length: 400 }, (_, i) =>
            request({
                messageId: `m${i}`,
                sessionId: `s${i % 7}`,
                kind: (['main', 'task', 'workflow'] as const)[i % 3],
                model: i % 5 === 0 ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
                timestamp: windows[i % 2] + Math.floor(random() * span),
                input: i % 11 === 0 ? null : Math.floor(random() * 1000),
                output: Math.floor(random() * 500),
                thinking: i % 4 === 0 ? 7 : null,
            }),
        );
        const store = freshStore();
        store.transaction(() => store.upsertRequests(requests));
        const zones = ['UTC', 'Europe/Rome', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

        for (const zone of zones) {
            const expected = [...byDay(requests, zone)].sort(([a], [b]) => (a < b ? -1 : 1));
            for (const range of ['coverage', 'today', '7d', '30d'] as const) {
                // A `now` near the end of each window, so each range cuts
                // through requests.
                for (const now of windows.map(w => w + span - 3 * 3_600_000)) {
                    const report = buildReport(
                        {
                            sums: store.bucketSums(rangeSince(range, zone, now)),
                            sessions: [],
                            compactions: [],
                            limitHits: [],
                            coverage: store.coverage(),
                        },
                        { range, zone, now, scope: 'all' },
                    );
                    const kept = expected.filter(([date]) => report.from === null || date >= report.from);
                    assert.deepStrictEqual(
                        report.days.map(d => [d.date, d.totals]),
                        kept,
                        `${zone}, ${range}, now ${new Date(now).toISOString()}`,
                    );
                }
            }
        }
        assert.strictEqual(localDate(windows[0], 'Pacific/Kiritimati'), '2026-03-20');
    });

    test("a session's active time is its time between requests, subagents' included once, with every pause of over 15 minutes left out", () => {
        const at = (h: number, m: number, s = 0) => Date.UTC(2026, 9, 9, h, m, s);
        const requests = [
            // The main conversation: 5 minutes, then a pause of exactly 15, which counts, then one of 15 and a second, which does not.
            ...[at(10, 0), at(10, 5), at(10, 20), at(10, 35, 1), at(10, 39, 1)].map((timestamp, i) => request({ messageId: `m${i}`, timestamp })),
            // A subagent at work inside the first five minutes adds nothing to them.
            ...[at(10, 1), at(10, 4)].map((timestamp, i) => request({ messageId: `t${i}`, kind: 'task', isMain: false, agentId: 'a', timestamp })),
            // Another session's request never closes this one's pause.
            request({ messageId: 'o', sessionId: 'other', timestamp: at(10, 28) }),
        ];
        const store = freshStore();
        store.transaction(() => store.upsertRequests(requests));
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: at(12, 0), scope: 'all' },
        );
        const active = Object.fromEntries(report.sessions.map(s => [s.sessionId, s.activeMs]));
        assert.deepStrictEqual(active, { s: (5 + 15 + 4) * 60_000, other: 0 });
    });

    test("a pause into the range counts from the range's start, where the range starts earliest, at +14's midnight", () => {
        // In Kiritimati, today starts at 10:00 UTC the day before, exactly
        // where the store's bound for the first local day falls: the bucket
        // before it, where the pause starts, is fetched too, and of the pause
        // only what falls in the range counts.
        const midnight = Date.UTC(2026, 9, 9, 10);
        assert.strictEqual(localDate(midnight, 'Pacific/Kiritimati'), '2026-10-10');
        const store = freshStore();
        store.transaction(() =>
            store.upsertRequests([
                request({ messageId: 'before', timestamp: midnight - 5 * 60_000 }),
                request({ messageId: 'after', timestamp: midnight + 5 * 60_000 }),
            ]),
        );
        const now = midnight + 3_600_000;
        const report = buildReport(
            {
                sums: store.bucketSums(rangeSince('today', 'Pacific/Kiritimati', now), rangeUntil(now)),
                sessions: [],
                compactions: [],
                limitHits: [],
                coverage: store.coverage(),
            },
            { range: 'today', zone: 'Pacific/Kiritimati', now, scope: 'all' },
        );
        assert.deepStrictEqual(
            report.sessions.map(s => [s.sessionId, s.activeMs, s.totals.coverage.requests]),
            [['s', 5 * 60_000, 1]],
        );
    });

    test('the active time is exact from 15-minute buckets, in every zone and range, a pause into the range counted in it', () => {
        // Bursts seconds to minutes apart, pauses of hours, and pauses on
        // either side of 15 minutes, across several local midnights.
        const random = seeded(77);
        const requests: UsageRequest[] = [];
        for (let s = 0; s < 5; s++) {
            let t = Date.UTC(2026, 9, 1) + Math.floor(random() * 86_400_000);
            for (let i = 0; i < 160; i++) {
                const roll = random();
                t +=
                    roll < 0.6
                        ? Math.floor(random() * 180_000)
                        : roll < 0.8
                          ? 14 * 60_000 + Math.floor(random() * 2 * 60_000)
                          : roll < 0.85
                            ? 15 * 60_000
                            : Math.floor(random() * 10 * 3_600_000);
                // Kinds and models apart, so that one bucket holds several groups of sums.
                requests.push(
                    request({
                        messageId: `m${s}-${i}`,
                        sessionId: `s${s}`,
                        kind: (['main', 'task', 'workflow'] as const)[Math.floor(random() * 3)],
                        model: random() < 0.3 ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
                        timestamp: t,
                    }),
                );
            }
        }
        const store = freshStore();
        store.transaction(() => store.upsertRequests(requests));
        const bySession = new Map<string, number[]>();
        for (const r of requests) {
            bySession.set(r.sessionId, [...(bySession.get(r.sessionId) ?? []), r.timestamp]);
        }
        const last = Math.max(...requests.map(r => r.timestamp));
        for (const zone of ['UTC', 'Europe/Rome', 'Asia/Kathmandu', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
            for (const range of ['coverage', 'today', '7d', '30d'] as const) {
                for (const now of [last, last - 3 * 86_400_000, last - 9 * 86_400_000]) {
                    const until = rangeUntil(now);
                    const report = buildReport(
                        { sums: store.bucketSums(rangeSince(range, zone, now), until), sessions: [], compactions: [], limitHits: [], coverage: store.coverage(until) },
                        { range, zone, now, scope: 'all' },
                    );
                    // Worked out from every request: each pause of 15 minutes or
                    // less, as far as it lies in the range, which starts at the
                    // first local midnight of its first day.
                    const inRange = (ts: number) => report.from === null || localDate(ts, zone) >= report.from;
                    // Every zone's midnight falls on a whole minute: the first
                    // minute in the range at or before `after`.
                    const rangeStart = (after: number) => {
                        let t = Math.floor(after / 60_000) * 60_000;
                        while (inRange(t - 60_000)) {
                            t -= 60_000;
                        }
                        return t;
                    };
                    const expected: Record<string, number> = {};
                    for (const [id, times] of bySession) {
                        const sorted = times.filter(ts => ts < until).sort((a, b) => a - b);
                        if (!sorted.some(inRange)) {
                            continue;
                        }
                        let active = 0;
                        for (let i = 1; i < sorted.length; i++) {
                            const pause = sorted[i] - sorted[i - 1];
                            if (inRange(sorted[i]) && pause <= 15 * 60_000) {
                                active += sorted[i] - (inRange(sorted[i - 1]) ? sorted[i - 1] : rangeStart(sorted[i]));
                            }
                        }
                        expected[id] = active;
                    }
                    assert.deepStrictEqual(
                        Object.fromEntries(report.sessions.map(s => [s.sessionId, s.activeMs])),
                        expected,
                        `${zone}, ${range}, now ${new Date(now).toISOString()}`,
                    );
                }
            }
        }
    });

    test('This workspace holds the sessions whose root is in one of its folders, each once', async () => {
        // Real paths: on macOS the temporary folder is reached through the
        // /var symlink, and the workspace folder is given as /private/var.
        const repo = path.join(tmp, 'repo');
        fs.mkdirSync(path.join(repo, 'packages', 'app'), { recursive: true });
        fs.mkdirSync(path.join(tmp, 'elsewhere'));
        transcript('-repo', 'a.jsonl', [userRecord('a', repo, '2026-10-09T10:00:00Z'), assistantRecord('a', 'ma', '2026-10-09T10:00:01Z', 1)]);
        transcript('-repo-packages-app', 'b.jsonl', [
            userRecord('b', path.join(repo, 'packages', 'app'), '2026-10-09T10:00:00Z'),
            assistantRecord('b', 'mb', '2026-10-09T10:00:01Z', 10),
        ]);
        transcript('-repo--claude-worktrees-feat', 'c.jsonl', [
            userRecord('c', path.join(repo, '.claude', 'worktrees', 'feat'), '2026-10-09T10:00:00Z'),
            assistantRecord('c', 'mc', '2026-10-09T10:00:01Z', 100),
        ]);
        transcript('-elsewhere', 'd.jsonl', [userRecord('d', path.join(tmp, 'elsewhere'), '2026-10-09T10:00:00Z'), assistantRecord('d', 'md', '2026-10-09T10:00:01Z', 1000)]);
        // A session whose main transcript is gone: only its subagent remains.
        transcript('-repo', path.join('e', 'subagents', 'agent-x.jsonl'), [assistantRecord('e', 'me', '2026-10-09T10:00:01Z', 10_000)]);

        const store = freshStore();
        await importRoots(store, [path.join(tmp, 'root')]);
        const folders = [fs.realpathSync(repo), fs.realpathSync(path.join(repo, 'packages'))];
        const report = queryReport(store, query({ workspaceFolders: folders, platform: process.platform, realpath: undefined }));

        // a (1), b (10) and c (100): nested folders count each session once.
        assert.strictEqual(report.totals.output, 111);
        assert.deepStrictEqual(report.projects.map(p => [p.label, p.sessions, p.totals.output]), [
            ['repo', 2, 101],
            ['app', 1, 10],
        ]);
        const all = queryReport(store, query({ platform: process.platform, realpath: undefined }));
        assert.deepStrictEqual(all.projects.map(p => [p.label, p.totals.output]), [
            ['Unattributed (-repo)', 10_000],
            ['elsewhere', 1_000],
            ['repo', 101],
            ['app', 10],
        ]);
    });

    test("a session's folder on a share or an automount is compared as written, never resolved", () => {
        // Resolving one would connect to the host it names, and wait on it.
        // The module itself, as queries.ts sees it, not this file's view of it.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const shared = require('fs') as { realpathSync: typeof fs.realpathSync };
        const original = shared.realpathSync;
        const resolved: string[] = [];
        shared.realpathSync = Object.assign((p: fs.PathLike) => (resolved.push(String(p)), String(p)), { native: original.native }) as unknown as typeof fs.realpathSync;
        try {
            assert.ok(inFolders('/net/build-host/repo', ['/net/build-host/repo'], 'darwin'));
            assert.ok(inFolders('/Network/Servers/host/repo/src', ['/Network/Servers/host/repo'], 'darwin'));
            assert.ok(inFolders('\\\\srv\\share\\repo', ['\\\\srv\\share\\repo'], 'win32'));
            assert.strictEqual(resolved.length, 0, resolved.join(', '));
            // Anywhere else, resolved as before.
            inFolders('/work/repo', ['/work'], 'darwin');
            assert.ok(resolved.includes('/work/repo') && resolved.includes('/work'), resolved.join(', '));
        } finally {
            shared.realpathSync = original;
        }
    });

    test('two cwds that encode to one folder are two projects', async () => {
        transcript('-x-a-b', 's1.jsonl', [userRecord('s1', '/x/a-b', '2026-10-09T10:00:00Z'), assistantRecord('s1', 'm1', '2026-10-09T10:00:01Z')]);
        transcript('-x-a-b', 's2.jsonl', [userRecord('s2', '/x/a/b', '2026-10-09T10:00:00Z'), assistantRecord('s2', 'm2', '2026-10-09T10:00:01Z')]);
        const store = freshStore();
        await importRoots(store, [path.join(tmp, 'root')]);
        assert.deepStrictEqual(
            queryReport(store, query())
                .projects.map(p => p.project)
                .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
            [
                { kind: 'root', path: '/x/a-b' },
                { kind: 'root', path: '/x/a/b' },
            ],
        );
    });

    test('the earliest cwd is the session root, whatever order its files are read in', async () => {
        // `/cd` moved the session: its later transcript sorts first by path.
        transcript('-a-moved', 's.jsonl', [userRecord('s', '/a/moved', '2026-10-09T11:00:00Z'), assistantRecord('s', 'm2', '2026-10-09T11:00:01Z')]);
        transcript('-z-start', 's.jsonl', [userRecord('s', '/z/start', '2026-10-09T10:00:00Z'), assistantRecord('s', 'm1', '2026-10-09T10:00:01Z')]);
        const store = freshStore();
        await importRoots(store, [path.join(tmp, 'root')]);
        assert.deepStrictEqual(
            store.sessions().map(s => [s.sessionId, s.cwd]),
            [['s', '/z/start']],
        );

        // In the store, by time, then by text, and a known time beats none.
        const sighting = (cwd: string | null, cwdTs: number | null) => ({
            sessionId: 't', root: '/r', cwd, cwdTs, projectDir: 'p', firstTs: null, lastTs: null,
        });
        const orders: [string | null, number | null][][] = [
            [['/late', 2], ['/early', 1]],
            [['/early', 1], ['/late', 2]],
            [['/b', 1], ['/a', 1]],
            [['/timed', 5], ['/untimed', null]],
            [['/untimed', null], ['/timed', 5]],
            [[null, null], ['/only', 9]],
        ];
        const winners = orders.map(order => {
            const s = freshStore();
            s.transaction(() => order.forEach(([cwd, ts]) => s.upsertSession('claude-code', sighting(cwd, ts))));
            return s.sessions()[0].cwd;
        });
        assert.deepStrictEqual(winners, ['/early', '/early', '/a', '/timed', '/timed', '/only']);
    });

    test('a request copied from an earlier session is kept under that session', async () => {
        // A resumed transcript opening with a record of the session it resumed.
        transcript('-repo', 'new.jsonl', [
            userRecord('new', '/repo', '2026-10-09T10:00:00Z'),
            assistantRecord('old', 'm-old', '2026-10-09T09:00:00Z', 5),
            assistantRecord('new', 'm-new', '2026-10-09T10:00:01Z', 7),
        ]);
        const store = freshStore();
        await importRoots(store, [path.join(tmp, 'root')]);
        assert.deepStrictEqual(
            store.sessions().map(s => [s.sessionId, s.cwd, s.firstTs]),
            [
                ['new', '/repo', Date.parse('2026-10-09T10:00:01Z')],
                ['old', null, Date.parse('2026-10-09T09:00:00Z')],
            ],
        );
        const report = queryReport(store, query());
        assert.deepStrictEqual(report.sessions.map(s => [s.sessionId, s.label, s.totals.output]).sort(), [
            ['new', 'repo', 7],
            ['old', 'Unattributed (-repo)', 5],
        ]);
    });

    test('rows are capped, the rest counted, and the totals keep everything', () => {
        const store = freshStore();
        store.transaction(() =>
            store.upsertRequests([request({ messageId: 'a', sessionId: 's1', output: 5 }), request({ messageId: 'b', sessionId: 's2', output: 9 })]),
        );
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all', maxSessions: 1 },
        );
        assert.deepStrictEqual(report.sessions.map(s => s.sessionId), ['s2']);
        assert.deepStrictEqual([report.omitted.sessions, report.totals.output], [1, 14]);
    });

    test('the model and effort lists are capped too, the largest kept', () => {
        const store = freshStore();
        const pad = (i: number) => String(i).padStart(2, '0');
        store.transaction(() =>
            store.upsertRequests(
                Array.from({ length: 60 }, (_, i) =>
                    request({ messageId: `m${i}`, model: `model-${pad(i)}`, effort: `effort-${pad(i % 25)}`, output: 100 + i }),
                ),
            ),
        );
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual([report.models.length, report.omitted.models], [50, 10]);
        assert.deepStrictEqual([report.models[0].model, report.models.at(-1)?.model], ['model-59', 'model-10']);
        assert.deepStrictEqual([report.efforts.length, report.omitted.efforts], [20, 5]);
        assert.strictEqual(report.totals.output, 60 * 100 + (59 * 60) / 2);
    });

    test('within a day, the day-and-model rows are listed largest first', () => {
        const store = freshStore();
        store.transaction(() =>
            store.upsertRequests([
                request({ messageId: 'h', model: 'claude-haiku-4-5', output: 10 }),
                request({ messageId: 'o', model: 'claude-opus-4-6', output: 900 }),
                request({ messageId: 's', model: 'claude-sonnet-4-6', output: 300 }),
            ]),
        );
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual(report.dayModels.map(r => r.model), ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5']);
    });

    test("a day's rows of one model are apart by what their price depends on; the model's own row is not", () => {
        const store = freshStore();
        store.transaction(() =>
            store.upsertRequests([
                request({ messageId: 'a', model: 'claude-opus-5-5', speed: 'fast', inferenceGeo: 'us', output: 10 }),
                request({ messageId: 'b', model: 'claude-opus-5-5', speed: 'standard', inferenceGeo: 'us', output: 10 }),
                request({ messageId: 'c', model: 'claude-opus-5-5', speed: 'standard', inferenceGeo: 'us', output: 10, input: 150_000 }),
            ]),
        );
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual(
            report.dayModels.map(r => [r.speed, r.inferenceGeo, r.promptSize, r.totals.coverage.requests]).sort(),
            [['fast', 'us', 'up-to-100k', 1], ['standard', 'us', '100k-to-200k', 1], ['standard', 'us', 'up-to-100k', 1]],
        );
        assert.deepStrictEqual(report.models.map(m => [m.model, m.totals.coverage.requests]), [['claude-opus-5-5', 3]]);
    });

    test('day-and-model rows are capped at the newest, the rest counted', () => {
        const store = freshStore();
        const day = (d: number) => Date.UTC(2025, 0, 1 + d, 12);
        const date = (d: number) => new Date(day(d)).toISOString().slice(0, 10);
        // Ten models a day for 501 days.
        store.transaction(() =>
            store.upsertRequests(
                Array.from({ length: 5_010 }, (_, i) => request({ messageId: `m${i}`, model: `model-${i % 10}`, timestamp: day(Math.floor(i / 10)) })),
            ),
        );
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual([report.dayModels.length, report.omitted.dayModels], [5_000, 10]);
        // Listed oldest first: the first day's rows are the ones left out.
        assert.deepStrictEqual([report.dayModels[0].date, report.dayModels.at(-1)?.date], [date(1), date(500)]);
        assert.strictEqual(report.totals.coverage.requests, 5_010);
    });

    test('limit windows are capped at the newest, the rest counted', () => {
        const store = freshStore();
        const hits = Array.from({ length: 210 }, (_, i) => ({
            provider: 'claude-code' as const,
            uuid: `l${i}`,
            sessionId: 's',
            timestamp: Date.UTC(2026, 9, 1) + i * 60_000,
            limitType: 'five_hour',
            resetsAt: 1_791_000_000 + i * 3_600,
        }));
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: hits, coverage: store.coverage() },
            { range: '30d', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual([report.limitWindows.length, report.omitted.limitWindows], [200, 10]);
        assert.deepStrictEqual([report.limitWindows[0].firstTs, report.limitWindows.at(-1)?.firstTs], [hits[10].timestamp, hits[209].timestamp]);
    });

    test("a report is read from one snapshot, whatever another window commits during it", () => {
        const window = (): UsageStore => {
            assert.ok(sqlite, 'this runtime has no node:sqlite');
            const result = UsageStore.open(sqlite, path.join(tmp, 'store', 'shared.sqlite'));
            assert.strictEqual(result.status, 'ready');
            stores.push(result.store);
            return result.store;
        };
        const store = window();
        const other = window();
        store.transaction(() => store.upsertRequests([request({ messageId: 'a' })]));
        // Another window commits a request just after the sums are read.
        const sums = store.bucketSums.bind(store);
        store.bucketSums = since => {
            const read = sums(since);
            other.transaction(() => other.upsertRequests([request({ messageId: 'b' })]));
            return read;
        };
        const report = queryReport(store, query());
        assert.deepStrictEqual([report.totals.coverage.requests, report.coverage.requests], [1, 1]);
        assert.strictEqual(queryReport(store, query()).coverage.requests, 2);
    });

    test("a report of Claude Code's alone, as the status item asks for every minute, reads no Codex account; every agent's does", () => {
        const store = freshStore();
        let reads = 0;
        const uses = store.accountUses.bind(store);
        store.accountUses = (provider, until) => (reads++, uses(provider, until));
        queryReport(store, query({ agent: 'claude-code' }));
        assert.strictEqual(reads, 0);
        queryReport(store, query());
        queryReport(store, query({ agent: 'codex' }));
        assert.strictEqual(reads, 2);
    });

    test('limit windows are account-wide, never narrowed to the workspace', async () => {
        const store = freshStore();
        await importRoots(store, [FIXTURE_ROOT]);
        const report = queryReport(store, query({ workspaceFolders: ['/elsewhere'] }));
        assert.strictEqual(report.totals.processed, 0);
        assert.strictEqual(report.limitWindows.length, 1);
    });

    test('limits that say no reset time are a window a day, not one of every refusal in the range', () => {
        const at = (day: number, hour: number) => Date.UTC(2026, 9, day, hour);
        const hit = (ts: number, uuid: string) => ({ provider: 'codex' as const, uuid, sessionId: 'x', timestamp: ts, limitType: 'premium', resetsAt: null, owner: null });
        const report = buildReport(
            {
                sums: [],
                sessions: [],
                compactions: [],
                limitHits: [hit(at(8, 9), 'a'), hit(at(8, 15), 'b'), hit(at(9, 10), 'c')],
                coverage: { start: at(8, 9), newest: at(9, 10), requests: 0, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 },
            },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual(
            report.limitWindows.map(w => [w.date, w.hits, w.resetsAt]),
            [
                ['2026-10-08', 2, null],
                ['2026-10-09', 1, null],
            ],
        );
    });

    describeAccounts();

    /** The account tests: sessions of two accounts, one with two organizations, and one that records none. */
    function describeAccounts(): void {
        const A = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const ORG_A = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
        const ORG_A2 = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
        const B = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b';
        const owner = (sessionId: string, accountUuid: string, organizationUuid?: string) => ({ type: 'session-owner', accountUuid, organizationUuid, sessionId });
        const limitHit = (sessionId: string, uuid: string, timestamp: string) => ({
            type: 'assistant',
            uuid,
            timestamp,
            sessionId,
            quotaLimits: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1791561600 },
            message: { id: `msg-${uuid}`, model: '<synthetic>', role: 'assistant', content: [], usage: { input_tokens: 0, output_tokens: 0 } },
        });
        const keyA = `${A}/${ORG_A}`;
        const keyA2 = `${A}/${ORG_A2}`;
        const keyB = `${B}/`;

        async function history(): Promise<UsageStore> {
            transcript('-repo-one', 'a1.jsonl', [
                userRecord('a1', '/repo/one', '2026-10-08T10:00:00Z'),
                assistantRecord('a1', 'm-a1', '2026-10-08T10:00:01Z', 100),
                owner('a1', A, ORG_A),
                limitHit('a1', 'hit-a', '2026-10-08T10:05:00Z'),
            ]);
            // Its subagent's tokens are its account's, though only the main transcript names it.
            transcript('-repo-one', path.join('a1', 'subagents', 'agent-x.jsonl'), [
                { ...assistantRecord('a1', 'm-a1-agent', '2026-10-08T10:02:00Z', 50), isSidechain: true, agentId: 'x' },
            ]);
            transcript('-repo-two', 'a2.jsonl', [
                owner('a2', A, ORG_A2),
                userRecord('a2', '/repo/two', '2026-10-09T09:00:00Z'),
                assistantRecord('a2', 'm-a2', '2026-10-09T09:00:01Z', 30),
            ]);
            transcript('-repo-two', 'b1.jsonl', [
                userRecord('b1', '/repo/two', '2026-10-07T08:00:00Z'),
                assistantRecord('b1', 'm-b1', '2026-10-09T08:00:01Z', 300),
                owner('b1', B),
                limitHit('b1', 'hit-b', '2026-10-09T08:05:00Z'),
            ]);
            // B's second session, in another project, with fewer tokens: its projects, the most processed first.
            transcript('-repo-one', 'b2.jsonl', [
                userRecord('b2', '/repo/one', '2026-10-09T13:00:00Z'),
                assistantRecord('b2', 'm-b2', '2026-10-09T13:00:01Z', 5),
                owner('b2', B),
            ]);
            transcript('-repo-one', 'n1.jsonl', [
                userRecord('n1', '/repo/one', '2026-10-09T07:00:00Z'),
                assistantRecord('n1', 'm-n1', '2026-10-09T07:00:01Z', 7),
                limitHit('n1', 'hit-n', '2026-10-09T07:05:00Z'),
            ]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            return store;
        }

        test('a limit reached in a session with no request is offered and numbered as the account it is shown under, or as the sessions that record none', async () => {
            // Refused at once, from before Claude Code recorded owners, then
            // resumed under C and quit before it asked anything: its limit is C's.
            const C = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
            transcript('-repo-one', 'c1.jsonl', [limitHit('c1', 'hit-c', '2026-10-09T06:00:00Z'), limitHit('c1', 'hit-c2', '2026-10-09T06:20:00Z'), owner('c1', C)]);
            // One that records no owner at all: the sessions that record none.
            transcript('-repo-one', 'n2.jsonl', [limitHit('n2', 'hit-n2', '2026-10-09T06:30:00Z')]);
            // And one whose owner changed again before anything followed: neither is used, nothing to offer.
            transcript('-repo-one', 'd1.jsonl', [owner('d1', A, ORG_A), owner('d1', B)]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const report = queryReport(store, query());
            assert.deepStrictEqual(report.limitWindows.map(w => [w.account, w.hits]), [[`${C}/`, 2], ['none', 1]]);
            // Used from its first limit to its last.
            assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.sessions, a.firstTs, a.lastTs]), [
                [`${C}/`, 1, Date.parse('2026-10-09T06:00:00Z'), Date.parse('2026-10-09T06:20:00Z')],
                ['none', 1, Date.parse('2026-10-09T06:30:00Z'), Date.parse('2026-10-09T06:30:00Z')],
            ]);
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.deepStrictEqual([...store.accountNumbers('claude-code').keys()], [`${C}/`]);
            // Chosen, C shows its limit.
            assert.deepStrictEqual(queryReport(store, query({ account: `${C}/` })).limitWindows.map(w => w.account), [`${C}/`]);
        });

        test('an account is used from its first request or limit to its last, whichever records its owner, and the history starts at its first record', async () => {
            const C = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
            const D = '4d5e6f7a-8b9c-4dae-8f0a-2b3c4d5e6f7a';
            const E = '5e6f7a8b-9cad-4ebf-8a0b-3c4d5e6f7a8b';
            // C's request on the 9th, its refusal on the 10th, and a request after it, its last use;
            // then a session under C, its owner first, only refused, on the 10th, twice.
            transcript('-repo-one', 'c1.jsonl', [
                owner('c1', C),
                userRecord('c1', '/repo/one', '2026-10-09T09:00:00Z'),
                assistantRecord('c1', 'm-c1', '2026-10-09T09:00:01Z', 3),
                limitHit('c1', 'hit-c1', '2026-10-10T09:00:00Z'),
                assistantRecord('c1', 'm-c1-after', '2026-10-10T09:30:00Z', 3),
            ]);
            // One more, dated ahead of the report's clock, as only a wrong clock writes: not counted yet.
            transcript('-repo-one', 'c2.jsonl', [
                owner('c2', C),
                limitHit('c2', 'hit-c2a', '2026-10-10T08:00:00Z'),
                limitHit('c2', 'hit-c2b', '2026-10-10T08:30:00Z'),
                limitHit('c2', 'hit-c2c', '2026-11-30T08:00:00Z'),
            ]);
            // A session opened under D, refused at once on the 7th, before any request of the history, then resumed under C, whose request came later.
            transcript('-repo-one', 'd1.jsonl', [
                owner('d1', D),
                limitHit('d1', 'hit-d1', '2026-10-07T07:00:00Z'),
                owner('d1', C),
                userRecord('d1', '/repo/one', '2026-10-09T12:00:00Z'),
                assistantRecord('d1', 'm-d1', '2026-10-09T12:00:01Z', 5),
            ]);
            // E's request, and its refusal after it, its last use.
            transcript('-repo-one', 'e1.jsonl', [owner('e1', E), assistantRecord('e1', 'm-e1', '2026-10-10T10:00:00Z', 2), limitHit('e1', 'hit-e1', '2026-10-10T10:30:00Z')]);
            // Its subagent's requests, which record no owner: one under D, one the very moment C's began, C's.
            transcript('-repo-one', path.join('d1', 'subagents', 'agent-z.jsonl'), [
                { ...assistantRecord('d1', 'm-d1-agent-d', '2026-10-07T08:00:00Z', 1), isSidechain: true, agentId: 'z' },
                { ...assistantRecord('d1', 'm-d1-agent-c', '2026-10-09T12:00:01Z', 1), isSidechain: true, agentId: 'z' },
            ]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const report = queryReport(store, query());
            assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.firstTs, a.lastTs]), [
                // D until its own last use in that session, its subagent's request, not C's after it.
                [`${D}/`, Date.parse('2026-10-07T07:00:00Z'), Date.parse('2026-10-07T08:00:00Z')],
                [`${C}/`, Date.parse('2026-10-09T09:00:01Z'), Date.parse('2026-10-10T09:30:00Z')],
                [`${E}/`, Date.parse('2026-10-10T10:00:00Z'), Date.parse('2026-10-10T10:30:00Z')],
            ]);
            // D was used first: it is 1, by its limit, not by C's request after it.
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.deepStrictEqual(Object.fromEntries([...store.accountNumbers('claude-code')].map(([key, n]) => [key, n.ordinal])), { [`${D}/`]: 1, [`${C}/`]: 2, [`${E}/`]: 3 });
            // Everything held starts at that limit, and lists it; it ends at its newest record, the last limit before the clock.
            assert.strictEqual(report.coverage.start, Date.parse('2026-10-07T07:00:00Z'));
            assert.strictEqual(report.coverage.newest, Date.parse('2026-10-10T10:30:00Z'));
            assert.ok(report.limitWindows.some(w => w.account === `${D}/`));
        });

        test("a session's last account is never dated to a limit another reached, an account used only by a limit dated ahead is offered as it is numbered, and a session with only such a limit is no Not recorded", async () => {
            const F = '6f7a8b9c-adbe-4fc0-8b1c-4d5e6f7a8b9c';
            const [G, H, I] = ['7a8b9cad-bec0-4d1e-8f2a-5b6c7d8e9f0a', '8b9cadbe-c0d1-4e2f-9a3b-6c7d8e9f0a1b', '9cadbec0-d1e2-4f3a-8b4c-7d8e9f0a1b2c'];
            // One session, its transcripts in two folders: under A in one, a request and later A's own refusal; under B in the other, a request between.
            // Each with one more, dated ahead of the clock: not counted yet.
            transcript('-repo-one', 's1.jsonl', [
                owner('s1', A, ORG_A),
                assistantRecord('s1', 'm-a', '2026-10-09T10:10:00Z', 3),
                assistantRecord('s1', 'm-a-later', '2026-10-09T10:40:00Z', 0),
                limitHit('s1', 'hit-a', '2026-10-09T10:50:00Z'),
                limitHit('s1', 'hit-a-ahead', '2026-10-12T11:00:00Z'),
            ]);
            transcript('-repo-two', 's1.jsonl', [
                owner('s1', B),
                userRecord('s1', '/repo/two', '2026-10-09T10:20:00Z'),
                assistantRecord('s1', 'm-b', '2026-10-09T10:20:01Z', 5),
                assistantRecord('s1', 'm-b-ahead', '2026-10-12T11:30:00Z', 100),
            ]);
            // Its subagent's requests and refusal, which record no owner: each the owner's at its time, A's before B's request, B's after.
            transcript('-repo-one', path.join('s1', 'subagents', 'agent-y.jsonl'), [
                { ...assistantRecord('s1', 'm-s1-agent-a', '2026-10-09T10:15:00Z', 1), isSidechain: true, agentId: 'y' },
                { ...assistantRecord('s1', 'm-s1-agent-b', '2026-10-09T10:30:00Z', 1), isSidechain: true, agentId: 'y' },
                { ...limitHit('s1', 'hit-agent-b', '2026-10-09T10:35:00Z'), isSidechain: true, agentId: 'y' },
            ]);
            // One more under G, then resumed under H and I, both only past the clock (a wrong one): neither takes an end from it.
            transcript('-repo-one', 's4.jsonl', [
                owner('s4', G),
                assistantRecord('s4', 'm-s4-g', '2026-10-09T09:30:00Z', 1),
                owner('s4', H),
                assistantRecord('s4', 'm-s4-h', '2026-10-12T11:00:00Z', 1),
                owner('s4', I),
                assistantRecord('s4', 'm-s4-i', '2026-10-12T12:00:00Z', 1),
            ]);
            // A session signed in to F, nothing asked, whose only use is a refusal in its subagent's transcript, dated two days ahead of the clock (a wrong one).
            transcript('-repo-one', 's2.jsonl', [owner('s2', F), userRecord('s2', '/repo/one', '2026-10-09T09:00:00Z')]);
            transcript('-repo-one', path.join('s2', 'subagents', 'agent-x.jsonl'), [{ ...limitHit('s2', 'hit-f', '2026-10-12T12:00:00Z'), isSidechain: true, agentId: 'x' }]);
            transcript('-repo-one', 's3.jsonl', [limitHit('s3', 'hit-n', '2026-10-12T13:00:00Z')]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const report = queryReport(store, query());
            const seen = Object.fromEntries(report.accountsSeen.map(a => [a.key, [a.firstTs, a.lastTs]]));
            // Each until its own last use, though their transcripts took turns: A its refusal, after its own request and B's;
            // B its subagent's refusal, which records no owner, not A's request after it.
            assert.deepStrictEqual(seen[keyA], [Date.parse('2026-10-09T10:10:00Z'), Date.parse('2026-10-09T10:50:00Z')]);
            assert.deepStrictEqual(seen[keyB], [Date.parse('2026-10-09T10:20:01Z'), Date.parse('2026-10-09T10:35:00Z')]);
            // G until its request; H and I from their changes, as the numbering takes them, and with no end.
            assert.deepStrictEqual(
                [seen[`${G}/`], seen[`${H}/`], seen[`${I}/`]],
                [
                    [Date.parse('2026-10-09T09:30:00Z'), Date.parse('2026-10-09T09:30:00Z')],
                    [Date.parse('2026-10-12T11:00:00Z'), null],
                    [Date.parse('2026-10-12T12:00:00Z'), null],
                ],
            );
            // As the report counts their tokens: the subagent's first request A's, its second B's.
            const tokens = Object.fromEntries(report.accounts.map(a => [a.key, a.totals.output]));
            assert.deepStrictEqual([tokens[keyA], tokens[keyB]], [4, 6]);
            // F is used by that refusal: offered as the numbering takes it.
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.ok(`${F}/` in seen, JSON.stringify(Object.keys(seen)));
            assert.ok(store.accountNumbers('claude-code').has(`${F}/`));
            // A session that records no account, its only record a refusal dated ahead: nothing to show, nothing offered.
            assert.ok(!('none' in seen), JSON.stringify(Object.keys(seen)));
        });

        test("an account's dates never run backwards where a transcript's clock went back, a refusal that records no owner is the one account's, and records past the clock offer no Not recorded", async () => {
            const C = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
            // Resumed under B, whose first request is dated past the clock (a wrong one), its next before it.
            transcript('-repo-one', 'w1.jsonl', [
                owner('w1', A, ORG_A),
                assistantRecord('w1', 'm-w1-a', '2026-10-09T09:00:00Z', 1),
                owner('w1', B),
                assistantRecord('w1', 'm-w1-b-ahead', '2026-10-20T09:00:00Z', 1),
                assistantRecord('w1', 'm-w1-b', '2026-10-09T10:00:00Z', 1),
            ]);
            // C's only account: a request past the clock, one before it, then its subagent's request and refusal, which record no owner.
            transcript('-repo-one', 'w2.jsonl', [
                owner('w2', C),
                userRecord('w2', '/repo/one', '2026-10-09T08:59:00Z'),
                assistantRecord('w2', 'm-w2-ahead', '2026-10-20T09:00:00Z', 1),
                assistantRecord('w2', 'm-w2', '2026-10-09T09:00:00Z', 1),
            ]);
            transcript('-repo-one', path.join('w2', 'subagents', 'agent-z.jsonl'), [
                { ...assistantRecord('w2', 'm-w2-agent', '2026-10-09T09:30:00Z', 1), isSidechain: true, agentId: 'z' },
                { ...limitHit('w2', 'hit-w2-agent', '2026-10-09T10:00:00Z'), isSidechain: true, agentId: 'z' },
            ]);
            // A session that records no account, its only request past the clock: nothing to offer.
            transcript('-repo-one', 'w3.jsonl', [userRecord('w3', '/repo/one', '2026-10-20T08:59:00Z'), assistantRecord('w3', 'm-w3-ahead', '2026-10-20T09:00:00Z', 1)]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const seen = Object.fromEntries(queryReport(store, query()).accountsSeen.map(a => [a.key, [a.firstTs, a.lastTs]]));
            assert.deepStrictEqual(seen, {
                [keyA]: [Date.parse('2026-10-09T09:00:00Z'), Date.parse('2026-10-09T09:00:00Z')],
                // From no later than its own last use there, though the change began with a request dated the 20th.
                [keyB]: [Date.parse('2026-10-09T10:00:00Z'), Date.parse('2026-10-09T10:00:00Z')],
                // Until its subagent's refusal, after its last request, though its change began past the clock.
                [`${C}/`]: [Date.parse('2026-10-09T09:00:00Z'), Date.parse('2026-10-09T10:00:00Z')],
            });
        });

        test('a session a transcript names only by a copied change of owner and limit has its row: its limit is offered as the account it is shown under', async () => {
            // s9 holds records copied from s10, whose own transcript was gone
            // before the history first read it: its owner, then a refusal.
            const C = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
            transcript('-repo-one', 's9.jsonl', [
                userRecord('s9', '/repo/one', '2026-10-09T05:00:00Z'),
                assistantRecord('s9', 'm-s9', '2026-10-09T05:00:01Z', 3),
                owner('s10', C),
                limitHit('s10', 'hit-s10', '2026-10-09T05:10:00Z'),
            ]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const report = queryReport(store, query());
            assert.deepStrictEqual(report.limitWindows.map(w => w.account), [`${C}/`]);
            assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.sessions]), [[`${C}/`, 1], ['none', 1]]);
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.deepStrictEqual([...store.accountNumbers('claude-code').keys()], [`${C}/`]);
        });

        test('tokens are split by account and organization, subagents included, the sessions that record none in a row of their own', async () => {
            const report = queryReport(await history(), query());
            assert.strictEqual(report.account, 'all');
            assert.deepStrictEqual(
                report.accounts.map(a => [a.key, a.sessions, a.totals.output, a.projects]),
                [
                    [keyB, 2, 305, ['two', 'one']],
                    [keyA, 1, 150, ['one']],
                    [keyA2, 1, 30, ['two']],
                    ['none', 1, 7, ['one']],
                ],
            );
            assert.deepStrictEqual(
                report.sessions.map(s => [s.sessionId, s.accounts]).sort(),
                [['a1', [keyA]], ['a2', [keyA2]], ['b1', [keyB]], ['b2', [keyB]], ['n1', ['none']]],
            );
            // Every account of the history, not numbered yet, by first use, the ones with none last.
            assert.deepStrictEqual(
                report.accountsSeen.map(a => [a.key, a.sessions, a.firstTs]),
                [
                    [keyA, 1, Date.parse('2026-10-08T10:00:01Z')],
                    [keyB, 2, Date.parse('2026-10-09T08:00:01Z')],
                    [keyA2, 1, Date.parse('2026-10-09T09:00:01Z')],
                    ['none', 1, Date.parse('2026-10-09T07:00:01Z')],
                ],
            );
            // A limit is an account's: two accounts' hits of one window are two windows.
            assert.deepStrictEqual(report.limitWindows.map(w => [w.account, w.hits]), [[keyA, 1], ['none', 1], [keyB, 1]]);
        });

        test('one account chosen narrows everything to its sessions, its limits included; the accounts seen stay whole', async () => {
            const store = await history();
            const a = queryReport(store, query({ account: keyA }));
            assert.deepStrictEqual(
                [a.account, a.totals.output, a.sessions.map(s => s.sessionId), a.projects.map(p => p.label), a.accounts.map(r => r.key)],
                [keyA, 150, ['a1'], ['one'], [keyA]],
            );
            assert.deepStrictEqual(a.limitWindows.map(w => [w.account, w.hits]), [[keyA, 1]]);
            assert.strictEqual(a.accountsSeen.length, 4);
            const none = queryReport(store, query({ account: 'none' }));
            assert.deepStrictEqual([none.totals.output, none.sessions.map(s => s.sessionId), none.limitWindows.length], [7, ['n1'], 1]);
            // An account the history no longer holds, after a Clear say: nothing, rather than everything.
            const gone = queryReport(store, query({ account: `${B}/${ORG_A}` }));
            assert.deepStrictEqual([gone.totals.coverage.requests, gone.sessions.length, gone.limitWindows.length, gone.accountsSeen.length], [0, 0, 0, 4]);
            // With a workspace too: both apply.
            const both = queryReport(store, query({ account: keyB, workspaceFolders: ['/repo/one'] }));
            assert.deepStrictEqual([both.totals.output, both.sessions.map(s => s.sessionId)], [5, ['b2']]);
        });

        test('accounts keep the numbers the history gave them, an account\'s organizations its number and their own, and the worker gives them after each pass', async () => {
            const store = await history();
            const numbers = () => queryReport(store, query()).accountsSeen.map(a => [a.key, a.ordinal, a.organizationOrdinal, a.organizations]);
            // Before the pass that found them numbers them: none, by first use.
            assert.deepStrictEqual(numbers(), [
                [keyA, null, null, 2], [keyB, null, null, 1], [keyA2, null, null, 2], ['none', null, null, 0],
            ]);
            assert.deepStrictEqual(Object.fromEntries(store.accountNumbers('claude-code')), {});
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.strictEqual(store.accountNumbers('claude-code').size, 3);
            assert.deepStrictEqual(numbers(), [
                [keyA, 1, 1, 2], [keyA2, 1, 2, 2], [keyB, 2, 1, 1], ['none', null, null, 0],
            ]);
            // A session from before them all, of a new account: after them, by its number.
            const C = '11111111-2222-4333-8444-555555555555';
            transcript('-repo-one', 'c1.jsonl', [
                userRecord('c1', '/repo/one', '2026-10-01T10:00:00Z'),
                assistantRecord('c1', 'm-c1', '2026-10-01T10:00:01Z', 1),
                owner('c1', C),
            ]);
            await importRoots(store, [path.join(tmp, 'root')]);
            store.transaction(() => store.numberAccounts('claude-code'));
            assert.deepStrictEqual(numbers(), [
                [keyA, 1, 1, 2], [keyA2, 1, 2, 2], [keyB, 2, 1, 1], [`${C}/`, 3, 1, 1], ['none', null, null, 0],
            ]);
        });

        test('a session resumed under another account after a limit: its tokens and the limit split where the account changed, its subagents\' by their time, within one quarter hour', async () => {
            transcript('-repo-one', 'r1.jsonl', [
                // From before Claude Code recorded owners: under the first it records.
                userRecord('r1', '/repo/one', '2026-10-09T09:50:00Z'),
                assistantRecord('r1', 'm-r0', '2026-10-09T09:50:01Z', 1000),
                owner('r1', A, ORG_A),
                userRecord('r1', '/repo/one', '2026-10-09T10:00:00Z'),
                assistantRecord('r1', 'm-r1', '2026-10-09T10:00:01Z', 100),
                limitHit('r1', 'hit-r1', '2026-10-09T10:05:00Z'),
                // Signed in to B, and resumed.
                owner('r1', B),
                userRecord('r1', '/repo/one', '2026-10-09T10:06:00Z'),
                assistantRecord('r1', 'm-r2', '2026-10-09T10:07:00Z', 40),
                limitHit('r1', 'hit-r2', '2026-10-09T10:09:00Z'),
            ]);
            // Signed in to another account at the end, with no request since: not one of its accounts yet.
            transcript('-repo-one', 'r2.jsonl', [
                owner('r2', B),
                userRecord('r2', '/repo/one', '2026-10-09T11:00:00Z'),
                assistantRecord('r2', 'm-r3', '2026-10-09T11:00:01Z', 1),
                owner('r2', A, ORG_A2),
            ]);
            transcript('-repo-one', path.join('r1', 'subagents', 'agent-y.jsonl'), [
                { ...assistantRecord('r1', 'm-r1-early', '2026-10-09T10:02:00Z', 3), isSidechain: true, agentId: 'y' },
                { ...assistantRecord('r1', 'm-r2-agent', '2026-10-09T10:08:00Z', 20), isSidechain: true, agentId: 'y' },
            ]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const all = queryReport(store, query());
            assert.deepStrictEqual(all.accounts.map(a => [a.key, a.sessions, a.totals.output]), [[keyA, 1, 1103], [keyB, 2, 61]]);
            assert.deepStrictEqual(
                all.sessions.map(s => [s.sessionId, s.accounts, s.totals.output]),
                [['r1', [keyA, keyB], 1163], ['r2', [keyB], 1]],
            );
            assert.deepStrictEqual(all.limitWindows.map(w => [w.account, w.hits]), [[keyA, 1], [keyB, 1]]);
            // Each account from its first request in a session to its own last use there: A to its limit, before B's request.
            assert.deepStrictEqual(all.accountsSeen.map(a => [a.key, a.sessions, a.firstTs, a.lastTs]), [
                [keyA, 1, Date.parse('2026-10-09T09:50:01Z'), Date.parse('2026-10-09T10:05:00Z')],
                [keyB, 2, Date.parse('2026-10-09T10:07:00Z'), Date.parse('2026-10-09T11:00:01Z')],
            ]);
            const ofA = queryReport(store, query({ account: keyA }));
            const ofB = queryReport(store, query({ account: keyB }));
            assert.deepStrictEqual(
                [ofA.totals.output, ofA.limitWindows.map(w => w.account), ofA.sessions.map(s => s.accounts), ofB.totals.output, ofB.limitWindows.map(w => w.account)],
                [1103, [keyA], [[keyA]], 61, [keyB]],
            );
        });

        test("an account no request was made under is not the history's: one changed again before any request, and a session quit before it asked anything", async () => {
            const C = '11111111-2222-4333-8444-555555555555';
            const D = '22222222-3333-4444-8555-666666666666';
            transcript('-repo-one', 'u1.jsonl', [
                owner('u1', A, ORG_A),
                userRecord('u1', '/repo/one', '2026-10-09T10:00:00Z'),
                assistantRecord('u1', 'm-u1', '2026-10-09T10:00:01Z', 10),
                // Resumed under B, then under C, before it asked anything.
                owner('u1', B),
                owner('u1', C),
                userRecord('u1', '/repo/one', '2026-10-09T11:00:00Z'),
                assistantRecord('u1', 'm-u2', '2026-10-09T11:00:01Z', 20),
            ]);
            // Started under D, and quit before a request.
            transcript('-repo-one', 'u2.jsonl', [owner('u2', D), userRecord('u2', '/repo/one', '2026-10-09T12:00:00Z')]);
            // Under E, refused at once: a limit reached, and no request.
            const E = '33333333-4444-4555-8666-777777777777';
            transcript('-repo-one', 'u3.jsonl', [owner('u3', E), userRecord('u3', '/repo/one', '2026-10-09T13:00:00Z'), limitHit('u3', 'hit-e', '2026-10-09T13:00:01Z')]);
            const store = freshStore();
            await importRoots(store, [path.join(tmp, 'root')]);
            const before = queryReport(store, query());
            assert.deepStrictEqual(
                before.accountsSeen.map(a => [a.key, a.sessions, a.firstTs]),
                [
                    [keyA, 1, Date.parse('2026-10-09T10:00:01Z')],
                    [`${C}/`, 1, Date.parse('2026-10-09T11:00:01Z')],
                    [`${E}/`, 1, Date.parse('2026-10-09T13:00:01Z')],
                ],
            );
            store.transaction(() => store.numberAccounts('claude-code'));
            const report = queryReport(store, query());
            assert.deepStrictEqual(report.accounts.map(a => [a.key, a.totals.output]), [[`${C}/`, 20], [keyA, 10]]);
            assert.deepStrictEqual(report.limitWindows.map(w => w.account), [`${E}/`]);
            assert.deepStrictEqual(Object.fromEntries([...store.accountNumbers('claude-code')].map(([key, n]) => [key, n.ordinal])), { [keyA]: 1, [`${C}/`]: 2, [`${E}/`]: 3 });
        });

        test('one account chosen narrows a range too, and a request whose session the history has no row for counts under the owner it records, or none', async () => {
            const store = await history();
            // The last 7 days from the 10th: every one of these.
            const week = queryReport(store, query({ range: '7d', account: keyB }));
            assert.deepStrictEqual([week.totals.output, week.sessions.map(s => s.sessionId).sort()], [305, ['b1', 'b2']]);
            const today = queryReport(store, query({ range: 'today', account: keyB }));
            assert.strictEqual(today.totals.coverage.requests, 0);
            // A request whose session has no row, as only a hand-made history
            // holds: a2's alone was made after its session's owner record.
            const bare = (account: string) =>
                buildReport(
                    { sums: store.bucketSums(0), sessions: [], compactions: [], limitHits: [], coverage: store.coverage() },
                    { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all', account },
                ).totals.coverage.requests;
            assert.deepStrictEqual([bare('none'), bare(keyA2)], [store.coverage().requests - 1, 1]);
        });

        test("the names Claude Code gives now stand over those the history kept, which are kept for the rest", async () => {
            const store = await history();
            store.transaction(() =>
                store.rememberAccounts(
                    'claude-code',
                    [
                        { accountUuid: A, organizationUuid: ORG_A, email: 'old@example.com', organizationName: 'Old Org' },
                        { accountUuid: B, organizationUuid: null, email: 'b@example.com', organizationName: null },
                    ],
                    1,
                ),
            );
            const report = queryReport(
                store,
                query({
                    configured: {
                        names: [{ accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: null }],
                        current: [{ accountUuid: A, organizationUuid: ORG_A }],
                    },
                }),
            );
            assert.deepStrictEqual(
                report.accountNames.map(n => [n.accountUuid, n.email, n.organizationName]).sort(),
                [[A, 'a@example.com', 'Old Org'], [B, 'b@example.com', null]],
            );
            assert.deepStrictEqual(report.currentAccounts, [keyA]);
        });
    }

    test('accounts are capped as the other lists are: those with most tokens listed, those with most sessions offered', () => {
        const owner = (i: number) => ({ accountUuid: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`, organizationUuid: null });
        const sessions = Array.from({ length: 260 }, (_, i) => ({
            provider: 'claude-code' as const,
            sessionId: `s${i}`,
            project: { kind: 'root' as const, path: '/repo' },
            projectKey: 'root:/repo',
            inWorkspace: false,
            firstTs: Date.UTC(2026, 9, 9) + i,
            lastTs: Date.UTC(2026, 9, 9) + i,
            owners: [{ owner: owner(i), sinceTs: null }],
            unownedHitTs: null, limitSpans: [], uses: [],
        }));
        // One more session for each of the last ten accounts: the ten with most sessions.
        const extra = Array.from({ length: 10 }, (_, k) => ({ ...sessions[250 + k], sessionId: `x${k}` }));
        const sums = [...sessions, ...extra].map((s, i) => ({
            bucket: Math.floor(Date.UTC(2026, 9, 9, 12) / BUCKET_MS),
            provider: 'claude-code' as const,
            sessionId: s.sessionId,
            model: 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: null,
            requests: 1,
            completeRequests: 1,
            firstTs: Date.UTC(2026, 9, 9, 12),
            lastTs: Date.UTC(2026, 9, 9, 12),
            input: i,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        }));
        const input = { sums, sessions: [...sessions, ...extra], compactions: [], limitHits: [], coverage: { start: 0, newest: 0, requests: 270, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 } };
        const report = buildReport(input, { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all', maxSessions: 5 });
        // 200 with most sessions, 0 to 189 and the ten with two, and those listed, 210 to 259: all but 190 to 209.
        assert.deepStrictEqual([report.accounts.length, report.omitted.accounts, report.accountsSeen.length, report.omitted.accountsSeen], [50, 210, 240, 20]);
        // The ones with most tokens listed; the ones with most sessions offered, in the order they were first used.
        assert.strictEqual(report.accounts[0].key, `${owner(259).accountUuid}/`);
        assert.deepStrictEqual(report.accountsSeen.slice(0, 2).map(a => a.sessions), [1, 1]);
        assert.ok(report.accountsSeen.some(a => a.key === `${owner(250).accountUuid}/` && a.sessions === 2));
        assert.ok(report.accountsSeen.every((a, i, all) => i === 0 || (all[i - 1].firstTs ?? 0) <= (a.firstTs ?? 0)));
        // Every account a list names has its row, and its label with it.
        const seen = new Set(report.accountsSeen.map(a => a.key));
        assert.ok([...report.accounts.map(a => a.key), ...report.sessions.flatMap(s => s.accounts)].every(key => seen.has(key)));
        // The totals keep every account.
        assert.strictEqual(report.totals.coverage.requests, 270);
        // One chosen past the cap is still offered, and not counted among those left out.
        const chosen = buildReport(input, { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all', maxSessions: 5, account: `${owner(200).accountUuid}/` });
        assert.deepStrictEqual(
            [chosen.accountsSeen.some(a => a.key === `${owner(200).accountUuid}/`), chosen.accountsSeen.length, chosen.omitted.accountsSeen],
            [true, 201, 59],
        );
        // In a range where it made no request too.
        const today = buildReport(input, { range: 'today', zone: 'UTC', now: FIXTURE_NOW, scope: 'all', maxSessions: 5, account: `${owner(200).accountUuid}/` });
        assert.deepStrictEqual([today.totals.coverage.requests, today.accountsSeen.some(a => a.key === `${owner(200).accountUuid}/`)], [0, true]);
    });

    test('accounts are offered by the numbers kept, whatever first use says now, and one a session or a limit names is kept past the cap', () => {
        const id = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
        const session = (sessionId: string, accountUuid: string, firstTs: number) => ({
            provider: 'claude-code' as const,
            sessionId,
            project: { kind: 'root' as const, path: '/repo' },
            projectKey: 'root:/repo',
            inWorkspace: false,
            firstTs,
            lastTs: firstTs,
            owners: [{ owner: { accountUuid, organizationUuid: null }, sinceTs: null }],
            unownedHitTs: null, limitSpans: [], uses: [],
        });
        const sum = (sessionId: string, input: number) => ({
            bucket: Math.floor(Date.UTC(2026, 9, 9, 12) / BUCKET_MS),
            provider: 'claude-code' as const,
            sessionId,
            model: 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: null,
            requests: 1,
            completeRequests: 1,
            firstTs: Date.UTC(2026, 9, 9, 12),
            lastTs: Date.UTC(2026, 9, 9, 12),
            input,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        });
        const coverage = { start: 0, newest: 0, requests: 1, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 };
        const options = { range: 'coverage' as const, zone: 'UTC', now: FIXTURE_NOW, scope: 'all' as const };
        // Numbered 1 and 2 when first seen; a session of the second found since, from before them both.
        const kept = buildReport(
            {
                sums: [],
                sessions: [session('s1', id(1), 20), session('s2', id(2), 10)],
                compactions: [],
                limitHits: [],
                coverage,
                accountNumbers: new Map([
                    [`${id(1)}/`, { ordinal: 1, organization: 1 }],
                    [`${id(2)}/`, { ordinal: 2, organization: 1 }],
                ]),
            },
            options,
        );
        assert.deepStrictEqual(kept.accountsSeen.map(a => [a.key, a.ordinal]), [[`${id(1)}/`, 1], [`${id(2)}/`, 2]]);
        // An account's organizations by their own numbers likewise.
        const org = (n: number) => `${String(n).padStart(8, '0')}-1111-4000-8000-000000000000`;
        const inOrganization = (sessionId: string, organizationUuid: string, firstTs: number) => ({
            ...session(sessionId, id(1), firstTs),
            owners: [{ owner: { accountUuid: id(1), organizationUuid }, sinceTs: null }],
        });
        const organizations = buildReport(
            {
                sums: [],
                sessions: [inOrganization('x', org(1), 10), inOrganization('y', org(2), 20)],
                compactions: [],
                limitHits: [],
                coverage,
                accountNumbers: new Map([
                    [`${id(1)}/${org(1)}`, { ordinal: 1, organization: 2 }],
                    [`${id(1)}/${org(2)}`, { ordinal: 1, organization: 1 }],
                ]),
            },
            options,
        );
        assert.deepStrictEqual(organizations.accountsSeen.map(a => [a.key, a.organizationOrdinal]), [[`${id(1)}/${org(2)}`, 1], [`${id(1)}/${org(1)}`, 2]]);
        // 201 accounts of two sessions each, and Z of one, its tokens the fewest: past every cap but for what names it.
        const crowd = Array.from({ length: 201 }, (_, i) => [session(`a${i}`, id(i), i), session(`b${i}`, id(i), i)]).flat();
        const z = session('z', id(999), 1_000);
        const sums = [...crowd.map(s => sum(s.sessionId, 2)), sum('z', 1)];
        const hit = { provider: 'claude-code' as const, uuid: 'h', sessionId: 'z', timestamp: Date.UTC(2026, 9, 9, 12), limitType: 'five_hour', resetsAt: null };
        const base = { sums, sessions: [...crowd, z], compactions: [], coverage };
        const zKey = `${id(999)}/`;
        const listed = buildReport({ ...base, limitHits: [] }, { ...options, maxSessions: 1_000 });
        assert.deepStrictEqual([listed.accountsSeen.some(a => a.key === zKey), listed.omitted.accountsSeen], [true, 0]);
        const limited = buildReport({ ...base, limitHits: [hit] }, { ...options, maxSessions: 1 });
        assert.deepStrictEqual([limited.accountsSeen.some(a => a.key === zKey), limited.omitted.accountsSeen], [true, 0]);
        const neither = buildReport({ ...base, limitHits: [] }, { ...options, maxSessions: 1 });
        assert.deepStrictEqual([neither.accountsSeen.some(a => a.key === zKey), neither.omitted.accountsSeen], [false, 1]);
    });

    test("a session's accounts are named three at most, the rest counted, so that one session cannot fill the page with them", () => {
        const id = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
        const at = (i: number) => Date.UTC(2026, 9, 9, 12) + i * 1_000;
        const owners = Array.from({ length: 300 }, (_, i) => ({ owner: { accountUuid: id(i), organizationUuid: null }, sinceTs: at(i) }));
        const sums = owners.map((o, i) => ({
            bucket: Math.floor(at(i) / BUCKET_MS),
            provider: 'claude-code' as const,
            sessionId: 's',
            model: 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: o.owner,
            requests: 1,
            completeRequests: 1,
            firstTs: at(i),
            lastTs: at(i),
            input: 1,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        }));
        const report = buildReport(
            {
                sums,
                sessions: [{ provider: 'claude-code', sessionId: 's', project: { kind: 'root', path: '/repo' }, projectKey: 'root:/repo', inWorkspace: false, firstTs: at(0), lastTs: at(299), owners, unownedHitTs: null, limitSpans: [], uses: [] }],
                compactions: [],
                limitHits: [],
                coverage: { start: 0, newest: 0, requests: 300, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 },
            },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual([report.sessions[0].accounts, report.sessions[0].moreAccounts], [[`${id(0)}/`, `${id(1)}/`, `${id(2)}/`], 297]);
        assert.deepStrictEqual([report.accountsSeen.length, report.omitted.accountsSeen], [200, 100]);
    });

    suite("two agents' sessions with one id, in each lookup and order", () => {
        const A = { accountUuid: '00000000-0000-4000-8000-00000000000a', organizationUuid: null };
        const keyA = `${A.accountUuid}/`;
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const session = (provider: 'claude-code' | 'codex', owners: { owner: typeof A; sinceTs: number | null }[]) => ({
            provider,
            sessionId: 'x',
            project: { kind: 'root' as const, path: '/repo' },
            projectKey: 'root:/repo',
            inWorkspace: true,
            firstTs: t(1),
            lastTs: t(10),
            owners,
            unownedHitTs: null,
            limitSpans: [],
            uses: [],
        });
        const hit = (provider: 'claude-code' | 'codex') => ({
            provider,
            uuid: `h-${provider}`,
            sessionId: 'x',
            timestamp: t(5),
            limitType: 'five_hour',
            resetsAt: null,
            owner: null,
        });
        const sum = (provider: 'claude-code' | 'codex') => ({
            bucket: Math.floor(t(1) / BUCKET_MS),
            provider,
            sessionId: 'x',
            model: 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: null,
            requests: 1,
            completeRequests: 1,
            firstTs: t(1),
            lastTs: t(2),
            input: 5,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        });
        const coverage = { start: t(1), newest: t(10), requests: 2, ahead: 0, files: 2, oversizeLines: 0, malformedLines: 0 };
        const options = { range: 'today' as const, zone: 'UTC', now: FIXTURE_NOW, scope: 'workspace' as const };
        const orders = [
            ['claude-code', 'codex'],
            ['codex', 'claude-code'],
        ] as const;

        test("a limit that records no owner takes its own agent's session's owner, and two agents' limits of one time are listed in agent order, in any order given", () => {
            const owners = { 'claude-code': [{ owner: A, sinceTs: t(1) }], codex: [] };
            for (const order of orders) {
                const report = buildReport(
                    { sums: [], sessions: order.map(p => session(p, owners[p])), compactions: [], limitHits: order.map(hit), coverage },
                    options,
                );
                assert.deepStrictEqual(
                    report.limitWindows.map(w => [w.provider, w.account]),
                    [
                        ['claude-code', keyA],
                        ['codex', 'codex:none'],
                    ],
                    order.join(),
                );
            }
        });

        test('sessions alike in tokens and time are listed in agent order, in any order given, and kept so at the cap', () => {
            for (const order of orders) {
                const input = { sums: order.map(sum), sessions: order.map(p => session(p, [])), compactions: [], limitHits: [], coverage };
                assert.deepStrictEqual(
                    [buildReport(input, options).sessions.map(s => s.provider), buildReport(input, { ...options, maxSessions: 1 }).sessions.map(s => s.provider)],
                    [['claude-code', 'codex'], ['claude-code']],
                    order.join(),
                );
            }
        });

        test("a limit of one agent's threads that record no account keeps no other agent's past the cap of accounts seen", () => {
            const id = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
            // 201 accounts with a session each, then one session before the range that records none: past the cap of 200.
            const sessions = [
                ...Array.from({ length: 201 }, (_, i) => ({ ...session('claude-code', [{ owner: { accountUuid: id(i), organizationUuid: null }, sinceTs: null }]), sessionId: `s${i}` })),
                { ...session('claude-code', []), sessionId: 'old', firstTs: t(1) - 86_400_000, lastTs: t(1) - 86_400_000 },
                session('codex', []),
            ];
            const report = buildReport({ sums: [], sessions, compactions: [], limitHits: [hit('codex')], coverage }, options);
            assert.deepStrictEqual(
                [report.limitWindows.map(w => [w.provider, w.account]), report.accountsSeen.length, report.accountsSeen.some(a => a.key === 'none')],
                [[['codex', 'codex:none']], 200, false],
            );
        });
    });

    test("two agents' sessions with one id are two, each with its own time, project row, accounts, limits and compactions", () => {
        const A = { accountUuid: '00000000-0000-4000-8000-00000000000a', organizationUuid: null };
        const keyA = `${A.accountUuid}/`;
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const sum = (provider: 'claude-code' | 'codex', first: number, last: number, input: number) => ({
            bucket: Math.floor(t(first) / BUCKET_MS),
            provider,
            sessionId: 'x',
            model: provider === 'codex' ? 'gpt-5.5' : 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: null,
            requests: 2,
            completeRequests: 2,
            firstTs: t(first),
            lastTs: t(last),
            input,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        });
        const session = (provider: 'claude-code' | 'codex', owners: { owner: typeof A; sinceTs: number | null }[]) => ({
            provider,
            sessionId: 'x',
            project: { kind: 'root' as const, path: '/repo' },
            projectKey: 'root:/repo',
            inWorkspace: true,
            firstTs: t(1),
            lastTs: t(10),
            owners,
            unownedHitTs: null,
            limitSpans: [],
            uses: [],
        });
        const hit = (provider: 'claude-code' | 'codex', owner: typeof A | null) => ({
            provider,
            uuid: `h-${provider}`,
            sessionId: 'x',
            timestamp: t(5),
            limitType: 'five_hour',
            resetsAt: null,
            owner,
        });
        const compaction = (provider: 'claude-code' | 'codex', preTokens: number) => ({
            provider,
            uuid: 'c',
            sessionId: 'x',
            kind: 'main' as const,
            timestamp: t(4),
            trigger: 'auto',
            preTokens,
            postTokens: 1,
        });
        // Claude Code's x worked from 11:01 to 11:03 under A; Codex's x, from 11:02 to 11:10, under no account.
        const input = {
            sums: [sum('claude-code', 1, 3, 1), sum('codex', 2, 10, 10)],
            sessions: [session('claude-code', [{ owner: A, sinceTs: null }]), session('codex', [])],
            compactions: [compaction('claude-code', 100), compaction('codex', 200)],
            limitHits: [hit('claude-code', A), hit('codex', null)],
            coverage: { start: t(1), newest: t(10), requests: 4, ahead: 0, files: 2, oversizeLines: 0, malformedLines: 0 },
            codexAccounts: [{ owner: null, sessions: 1, firstTs: t(2), lastTs: t(10) }],
        };
        const options = { range: 'today' as const, zone: 'UTC', now: FIXTURE_NOW, scope: 'workspace' as const };
        const report = buildReport(input, options);
        const rows = Object.fromEntries(report.sessions.map(s => [s.provider, s]));
        assert.deepStrictEqual(
            [rows['claude-code'].activeMs, rows.codex.activeMs, rows['claude-code'].accounts, rows.codex.accounts],
            [2 * 60_000, 8 * 60_000, [keyA], ['codex:none']],
        );
        assert.deepStrictEqual(
            [rows['claude-code'].compactions.map(c => c.preTokens), rows.codex.compactions.map(c => c.preTokens)],
            [[100], [200]],
        );
        // One folder, two sessions; each agent's tokens are in its own accounts, Codex's here in its threads that record none.
        assert.deepStrictEqual([report.projects.length, report.projects[0].sessions, report.totals.input], [1, 2, 11]);
        assert.deepStrictEqual(
            report.accounts.map(a => [a.key, a.provider, a.sessions, a.totals.input]),
            [
                ['codex:none', 'codex', 1, 10],
                [keyA, 'claude-code', 1, 1],
            ],
        );
        assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.sessions]), [[keyA, 1], ['codex:none', 1]]);
        // Each agent's limit is a window of its own, each of its own agent's account.
        assert.deepStrictEqual(
            report.limitWindows.map(w => [w.provider, w.account, w.hits]),
            [
                ['claude-code', keyA, 1],
                ['codex', 'codex:none', 1],
            ],
        );
        // An account chosen is its own agent's: none of the other's requests or limits are its, nor those that record none.
        const chosen = buildReport(input, { ...options, account: keyA });
        assert.deepStrictEqual(
            [chosen.totals.input, chosen.sessions.map(s => s.provider), chosen.limitWindows.map(w => w.provider)],
            [1, ['claude-code'], ['claude-code']],
        );
        const none = buildReport(input, { ...options, account: 'none' });
        assert.deepStrictEqual([none.totals.coverage.requests, none.sessions.length, none.limitWindows.length], [0, 0, 0]);
        const codexNone = buildReport(input, { ...options, account: 'codex:none' });
        assert.deepStrictEqual(
            [codexNone.totals.input, codexNone.sessions.map(s => s.provider), codexNone.limitWindows.map(w => w.provider)],
            [10, ['codex'], ['codex']],
        );
    });

    test("Codex's tokens go to the account each of its rows records, never its session's at their time; two agents' accounts are apart, though their ids read the same", () => {
        // A Claude account and a ChatGPT user whose id is spelled as that account's: two accounts.
        const id = '00000000-0000-4000-8000-00000000000a';
        const claude = { accountUuid: id, organizationUuid: null };
        const user = { accountUuid: id, organizationUuid: 'ws' };
        const helper = { accountUuid: 'user-helper', organizationUuid: null };
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const sum = (provider: 'claude-code' | 'codex', minute: number, input: number, owner: SessionOwner | null, sessionId = 'x') => ({
            bucket: Math.floor(t(minute) / BUCKET_MS), provider, sessionId, model: 'm', variant: null, kind: 'main' as const, effort: null, speed: null,
            inferenceGeo: null, promptSize: null, owner, requests: 1, completeRequests: 1, firstTs: t(minute), lastTs: t(minute), input,
            cacheCreation: 0, cacheRead: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0, webSearchRequests: 0, webFetchRequests: 0,
        });
        const session = (provider: 'claude-code' | 'codex', sessionId: string, owners: { owner: typeof claude; sinceTs: number | null }[]) => ({
            provider, sessionId, project: { kind: 'root' as const, path: '/repo' }, projectKey: 'root:/repo', inWorkspace: true,
            firstTs: t(1), lastTs: t(10), owners, unownedHitTs: null, limitSpans: [], uses: [],
        });
        const input = {
            // Codex's x: its root thread named no creator, a subagent began under the helper's login, then the user's thread.
            sums: [sum('codex', 1, 1, null), sum('codex', 2, 10, helper), sum('codex', 3, 100, user), sum('claude-code', 4, 1000, claude, 'y')],
            sessions: [session('codex', 'x', []), session('claude-code', 'y', [{ owner: claude, sinceTs: null }])],
            compactions: [],
            limitHits: [],
            coverage: { start: t(1), newest: t(10), requests: 4, ahead: 0, files: 2, oversizeLines: 0, malformedLines: 0 },
            codexAccounts: [
                { owner: null, sessions: 1, firstTs: t(1), lastTs: t(1) },
                { owner: helper, sessions: 1, firstTs: t(2), lastTs: t(2) },
                // Used before the Claude account: still listed after it, each agent's together.
                { owner: user, sessions: 1, firstTs: t(0), lastTs: t(3) },
            ],
            accountNumbers: new Map([
                [`${id}/`, { ordinal: 1, organization: 1 }],
                [`codex:${id}/ws`, { ordinal: 1, organization: 1 }],
                ['codex:user-helper/', { ordinal: 2, organization: 1 }],
            ]),
            accountPlans: new Map([[`codex:${id}/ws`, 'plus']]),
        };
        const options = { range: 'today' as const, zone: 'UTC', now: FIXTURE_NOW, scope: 'all' as const };
        const report = buildReport(input, options);
        assert.deepStrictEqual(report.accounts.map(a => [a.key, a.provider, a.totals.input]), [
            [`${id}/`, 'claude-code', 1000],
            [`codex:${id}/ws`, 'codex', 100],
            ['codex:user-helper/', 'codex', 10],
            ['codex:none', 'codex', 1],
        ]);
        // The session lists each, the first used first.
        assert.deepStrictEqual(report.sessions.find(s => s.provider === 'codex')?.accounts, ['codex:none', 'codex:user-helper/', `codex:${id}/ws`]);
        // Seen by agent, then by number, each agent's that record none last; Codex's numbered and planned as the history says.
        assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.ordinal, a.plan, a.organizations]), [
            [`${id}/`, 1, null, 1],
            [`codex:${id}/ws`, 1, 'plus', 1],
            ['codex:user-helper/', 2, null, 1],
            ['codex:none', null, null, 0],
        ]);
        // One chosen is its own agent's requests alone; one agent chosen lists its own accounts alone.
        assert.deepStrictEqual(buildReport(input, { ...options, account: `codex:${id}/ws` }).totals.input, 100);
        assert.deepStrictEqual(buildReport(input, { ...options, account: `${id}/` }).totals.input, 1000);
        assert.deepStrictEqual(
            buildReport(input, { ...options, agent: 'claude-code' }).accountsSeen.map(a => a.key),
            [`${id}/`],
        );
        assert.deepStrictEqual(
            buildReport(input, { ...options, agent: 'codex' }).accountsSeen.map(a => a.key),
            [`codex:${id}/ws`, 'codex:user-helper/', 'codex:none'],
        );
    });

    test("each row carries what its details show: a session its project's key and when each account began, a project its agents and its largest accounts, an account its projects with their tokens", () => {
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const owner = (n: number) => ({ accountUuid: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, organizationUuid: null });
        const key = (n: number) => `${owner(n).accountUuid}/`;
        const sum = (provider: 'claude-code' | 'codex', sessionId: string, minute: number, input: number, who: SessionOwner | null, projectKey = 'root:/repo') => ({
            bucket: Math.floor(t(minute) / BUCKET_MS), provider, sessionId, model: 'm', variant: null, kind: 'main' as const, effort: null, speed: null,
            inferenceGeo: null, promptSize: null, owner: who, requests: 1, completeRequests: 1, firstTs: t(minute), lastTs: t(minute), input,
            cacheCreation: 0, cacheRead: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0, webSearchRequests: 0, webFetchRequests: 0,
            projectKey,
        });
        const session = (provider: 'claude-code' | 'codex', sessionId: string, path = '/repo') => ({
            provider, sessionId, project: { kind: 'root' as const, path }, projectKey: `root:${path}`, inWorkspace: true,
            firstTs: t(1), lastTs: t(30), owners: [], unownedHitTs: null, limitSpans: [], uses: [],
        });
        // Claude Code's x under accounts 1 to 7, the later ones larger; Codex's y in no account; z elsewhere, under account 1.
        const sums = [
            ...Array.from({ length: 7 }, (_, i) => sum('claude-code', 'x', 1 + i, 10 * (i + 1), owner(i + 1))),
            sum('codex', 'y', 9, 500, null),
            ...Array.from({ length: 12 }, (_, i) => sum('claude-code', `p${i}`, 10, 1 + i, owner(1))),
        ];
        const input = {
            sums,
            sessions: [session('claude-code', 'x'), session('codex', 'y'), ...Array.from({ length: 12 }, (_, i) => session('claude-code', `p${i}`, `/other-${String(i).padStart(2, '0')}`))],
            compactions: [],
            limitHits: [],
            coverage: { start: t(1), newest: t(30), requests: 20, ahead: 0, files: 3, oversizeLines: 0, malformedLines: 0 },
        };
        const report = buildReport(input, { range: 'today', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' });
        const x = report.sessions.find(s => s.sessionId === 'x');
        // A session's accounts, three of them named, each with when it began.
        assert.deepStrictEqual([x?.projectKey, x?.accounts, x?.accountsSince, x?.moreAccounts], ['root:/repo', [key(1), key(2), key(3)], [t(1), t(2), t(3)], 4]);
        // A project's agents, the most first, and its five largest accounts, the rest counted.
        const repo = report.projects.find(p => p.projectKey === 'root:/repo');
        assert.deepStrictEqual(repo?.agents, [
            { provider: 'codex', processed: 500 },
            { provider: 'claude-code', processed: 280 },
        ]);
        assert.deepStrictEqual([repo?.accounts.map(a => [a.key, a.processed]), repo?.moreAccounts], [
            [
                ['codex:none', 500],
                [key(7), 70],
                [key(6), 60],
                [key(5), 50],
                [key(4), 40],
            ],
            3,
        ]);
        // An account's projects: three to tell it by, ten with their tokens.
        const one = report.accounts.find(a => a.key === key(1));
        assert.deepStrictEqual([one?.projects.length, one?.projectTotals.length, one?.projectTotals[0]], [3, 10, { label: 'other-11', processed: 12 }]);
    });

    test("a Codex user's two workspaces are one account's two, by its user, as a Claude account's organizations are", () => {
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const one = { accountUuid: 'user-a', organizationUuid: 'w1' };
        const two = { accountUuid: 'user-a', organizationUuid: 'w2' };
        const input = {
            sums: [],
            sessions: [],
            compactions: [],
            limitHits: [],
            coverage: { start: t(1), newest: t(10), requests: 0, ahead: 0, files: 0, oversizeLines: 0, malformedLines: 0 },
            codexAccounts: [
                { owner: one, sessions: 1, firstTs: t(1), lastTs: t(1) },
                { owner: two, sessions: 1, firstTs: t(2), lastTs: t(2) },
            ],
            accountNumbers: new Map([['codex:user-a/w1', { ordinal: 1, organization: 1 }]]),
        };
        const report = buildReport(input, { range: 'today', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' });
        assert.deepStrictEqual(report.accountsSeen.map(a => [a.key, a.ordinal, a.organizationOrdinal, a.organizations]), [
            ['codex:user-a/w1', 1, 1, 2],
            ['codex:user-a/w2', null, null, 2],
        ]);
    });

    test('one agent chosen is the whole page, its limits and its CSV rows included; every agent seen is offered, whatever the range', () => {
        const t = (minute: number) => Date.UTC(2026, 9, 10, 11, minute);
        const sum = (provider: 'claude-code' | 'codex', sessionId: string, minute: number, input: number) => ({
            bucket: Math.floor(t(minute) / BUCKET_MS),
            provider,
            sessionId,
            model: provider === 'codex' ? 'gpt-5.5' : 'claude-opus-5-5',
            variant: null,
            kind: 'main' as const,
            effort: null,
            speed: null,
            inferenceGeo: null,
            promptSize: null,
            owner: null,
            requests: 1,
            completeRequests: 1,
            firstTs: t(minute),
            lastTs: t(minute),
            input,
            cacheCreation: 0,
            cacheRead: 0,
            output: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            thinking: 0,
            webSearchRequests: 0,
            webFetchRequests: 0,
        });
        const session = (provider: 'claude-code' | 'codex', sessionId: string, firstTs: number | null) => ({
            provider,
            sessionId,
            project: { kind: 'root' as const, path: '/repo' },
            projectKey: 'root:/repo',
            inWorkspace: false,
            firstTs,
            lastTs: firstTs,
            owners: [],
            unownedHitTs: null,
            limitSpans: [],
            uses: [],
        });
        const input = {
            sums: [sum('claude-code', 'a', 1, 1), sum('codex', 'b', 2, 10), sum('codex', 'c', 3, 100)],
            // A Codex session sighted with nothing to show, as one it imported from another agent, is no reason to offer it.
            sessions: [session('claude-code', 'a', t(1)), session('codex', 'b', t(2)), session('codex', 'c', t(3))],
            compactions: [],
            limitHits: [
                { provider: 'claude-code' as const, uuid: 'h1', sessionId: 'a', timestamp: t(4), limitType: 'five_hour', resetsAt: null, owner: null },
                { provider: 'codex' as const, uuid: 'h2', sessionId: 'b', timestamp: t(5), limitType: 'weekly', resetsAt: null, owner: null },
            ],
            coverage: { start: t(1), newest: t(5), requests: 3, ahead: 0, files: 3, oversizeLines: 0, malformedLines: 0 },
        };
        const options = { range: 'today' as const, zone: 'UTC', now: FIXTURE_NOW, scope: 'all' as const };
        const all = buildReport(input, options);
        assert.deepStrictEqual(
            [all.agent, all.agentsSeen, all.agents.map(a => [a.provider, a.sessions, a.totals.input]), all.dayModels.map(r => [r.provider, r.model])],
            [
                'all',
                ['claude-code', 'codex'],
                [
                    ['codex', 2, 110],
                    ['claude-code', 1, 1],
                ],
                [
                    ['codex', 'gpt-5.5'],
                    ['claude-code', 'claude-opus-5-5'],
                ],
            ],
        );
        const codex = buildReport(input, { ...options, agent: 'codex' });
        assert.deepStrictEqual(
            [codex.agent, codex.totals.input, codex.sessions.map(s => s.sessionId).sort(), codex.limitWindows.map(w => w.limitType), codex.agents.map(a => a.provider), codex.agentsSeen],
            ['codex', 110, ['b', 'c'], ['weekly'], ['codex'], ['claude-code', 'codex']],
        );
        const claude = buildReport(input, { ...options, agent: 'claude-code' });
        assert.deepStrictEqual([claude.totals.input, claude.limitWindows.map(w => w.limitType), claude.dayModels.map(r => r.provider)], [1, ['five_hour'], ['claude-code']]);
        // Sighted with nothing to show: not offered.
        const quiet = buildReport({ ...input, sums: input.sums.slice(0, 1), sessions: [session('claude-code', 'a', t(1)), session('codex', 'z', null)], limitHits: [] }, options);
        assert.deepStrictEqual(quiet.agentsSeen, ['claude-code']);
        // An agent this build does not read, as a newer one sharing the history may: none of the report's.
        const unknown = 'gemini' as 'codex';
        const shared = buildReport(
            {
                ...input,
                sums: [...input.sums, sum(unknown, 'g', 4, 1000)],
                sessions: [...input.sessions, session(unknown, 'g', t(4))],
                limitHits: [...input.limitHits, { provider: unknown, uuid: 'h3', sessionId: 'g', timestamp: t(6), limitType: 'weekly', resetsAt: null, owner: null }],
            },
            options,
        );
        assert.deepStrictEqual(
            [shared.totals.input, shared.agentsSeen, shared.agents.map(a => a.provider), shared.sessions.length, shared.limitWindows.length, shared.dayModels.length],
            [all.totals.input, all.agentsSeen, all.agents.map(a => a.provider), all.sessions.length, all.limitWindows.length, all.dayModels.length],
        );
        // What was read is the whole history's, whichever agent is shown.
        const whole = { ...input.coverage, requests: 4, files: 4 };
        assert.deepStrictEqual([all.history, buildReport({ ...input, history: whole }, { ...options, agent: 'codex' }).history], [input.coverage, whole]);
    });

    test("one agent's part of the history has its own span, size and files", () => {
        const store = freshStore();
        store.transaction(() => {
            store.upsertRequests([
                request({ messageId: 'a', timestamp: Date.UTC(2026, 9, 1), file: '/claude.jsonl' }),
                request({ provider: 'codex', messageId: 'b', timestamp: Date.UTC(2026, 9, 5), file: '/codex.jsonl' }),
                request({ provider: 'codex', messageId: 'c', timestamp: Date.UTC(2026, 9, 7), file: '/codex.jsonl' }),
            ]);
            store.insertLimitHits([{ provider: 'codex', uuid: 'h', sessionId: 's', timestamp: Date.UTC(2026, 9, 8), limitType: 'weekly', resetsAt: null, owner: null }]);
        });
        const span = (c: { start: number | null; newest: number | null; requests: number; files: number }) => [c.start, c.newest, c.requests, c.files];
        const file = (provider: 'claude-code' | 'codex', name: string) =>
            store.putFile({
                provider, path: name, root: '/r', kind: 'main', sessionId: 's', runId: null, agentId: null, projectDir: '', dev: null, ino: null,
                size: 1, mtimeMs: 1, offset: 1, tailHash: null, parserVersion: PARSER_VERSION, oversizeLines: 0, malformedLines: 0, newestVersion: null, readerState: null,
            });
        store.transaction(() => ['/claude.jsonl', '/codex.jsonl'].forEach((name, i) => file(i === 0 ? 'claude-code' : 'codex', name)));
        // Each inside a read, as a report reads it, and outside one.
        const both = (provider?: 'claude-code' | 'codex') => {
            const outside = store.coverage(Number.MAX_SAFE_INTEGER, provider);
            assert.deepStrictEqual(store.read(() => store.coverage(Number.MAX_SAFE_INTEGER, provider)), outside);
            return span(outside);
        };
        assert.deepStrictEqual(both(), [Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 8), 3, 2]);
        assert.deepStrictEqual(both('codex'), [Date.UTC(2026, 9, 5), Date.UTC(2026, 9, 8), 2, 1]);
        assert.deepStrictEqual(both('claude-code'), [Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 1), 1, 1]);
        const report = queryReport(store, query({ range: 'coverage', agent: 'codex' }));
        assert.deepStrictEqual([report.agent, report.coverage.start, report.totals.coverage.requests], ['codex', Date.UTC(2026, 9, 5), 2]);
        // Beside the agent's part, the whole history: what the page says was read, and how new it is.
        assert.deepStrictEqual(span(report.history), [Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 8), 3, 2]);
        const every = queryReport(store, query({ range: 'coverage' }));
        assert.deepStrictEqual(every.history, every.coverage);
        // Codex's requests and limits gone, its file kept: Claude Code's part is every request there is, its files its own.
        store.transaction(() => store.deleteRequestsFromFile('codex', '/codex.jsonl'));
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(store.file);
        try {
            raw.exec("DELETE FROM limit_hits WHERE provider = 'codex'");
        } finally {
            raw.close();
        }
        assert.deepStrictEqual([both('claude-code'), both('codex'), both()], [
            [Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 1), 1, 1],
            [null, null, 0, 1],
            [Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 1), 1, 2],
        ]);
    });

    test("a session with no cwd is grouped by its project folder, another agent's apart from Claude Code's", () => {
        const stored = (provider: 'claude-code' | 'codex', projectDir: string) => ({
            provider,
            sessionId: 'x',
            root: '/root',
            cwd: null,
            cwdTs: null,
            projectDir,
            firstTs: 1,
            lastTs: 1,
            owners: [],
            unownedHitTs: null,
            limitSpans: [],
            uses: [],
        });
        const sessions = reportSessions([stored('claude-code', 'p'), stored('codex', 'p'), stored('claude-code', 'codex:p')], query());
        assert.deepStrictEqual(
            sessions.map(s => [s.provider, s.projectKey]),
            [
                ['claude-code', 'dir:p'],
                ['codex', 'codex:dir:p'],
                // A folder named like another agent's key is still Claude Code's own.
                ['claude-code', 'dir:codex:p'],
            ],
        );
    });

    test('a missing counter makes the report a lower bound', () => {
        const store = freshStore();
        store.transaction(() => store.upsertRequests([request({ messageId: 'a', input: null }), request({ messageId: 'b' })]));
        const report = buildReport(
            { sums: store.bucketSums(0), sessions: reportSessions(store.sessions(), query()), compactions: [], limitHits: [], coverage: store.coverage() },
            { range: 'coverage', zone: 'UTC', now: FIXTURE_NOW, scope: 'all' },
        );
        assert.deepStrictEqual(
            [report.totals.provenance, report.totals.coverage.incompleteRequests, report.totals.input],
            ['partial', 1, 1],
        );
    });
});

suite('the owner at a time', () => {
    test('is the last owner begun by then, else the first, found by halving as by looking at every one', () => {
        const owners = ['a', 'b', 'c'].map(accountUuid => ({ accountUuid, organizationUuid: null }));
        // As UsageStore.sessions gives them: those with a time in its order, ties included, then those with none.
        const linear = (spans: { owner: (typeof owners)[number]; sinceTs: number | null }[], ts: number) => {
            let owner = spans[0]?.owner ?? null;
            for (const span of spans) {
                if (span.sinceTs !== null && span.sinceTs <= ts) {
                    owner = span.owner;
                }
            }
            return owner;
        };
        let seed = 7;
        const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
        for (let round = 0; round < 2_000; round++) {
            const timed = Array.from({ length: random(6) }, () => random(20)).sort((x, y) => x - y);
            const spans = [...timed.map(sinceTs => ({ owner: owners[random(3)], sinceTs })), ...Array.from({ length: random(3) }, () => ({ owner: owners[random(3)], sinceTs: null }))];
            for (let ts = -1; ts <= 21; ts++) {
                assert.strictEqual(ownerAt(spans, ts), linear(spans, ts), JSON.stringify({ spans, ts }));
            }
        }
        assert.strictEqual(ownerAt([], 5), null);
        // Thousands of changes, a lookup each: a few steps, not a walk of them all.
        const many = Array.from({ length: 100_000 }, (_, i) => ({ owner: owners[i % 3], sinceTs: i }));
        const started = performance.now();
        for (let i = 0; i < 100_000; i++) {
            ownerAt(many, i);
        }
        assert.ok(performance.now() - started < 1_000, `${performance.now() - started} ms`);
    });
});

suite('usage worker queries', () => {
    const WORKER = path.join(__dirname, '..', '..', '..', 'out', 'usageWorker.js');
    let tmp: string;
    const hosts: WorkerHost<UsageWorkerRequest, UsageWorkerResponse>[] = [];
    const host = (workerData?: { busyTimeoutMs?: number }) => {
        const h = new WorkerHost<UsageWorkerRequest, UsageWorkerResponse>(WORKER, {
            name: 'usage',
            fallback: 'showing nothing',
            log: { error: () => undefined, warn: () => undefined },
            workerData,
        });
        hosts.push(h);
        return h;
    };
    const ask = (storeFile: string, overrides: Partial<Extract<UsageWorkerRequest, { type: 'query' }>> = {}): UsageWorkerRequest => ({
        type: 'query',
        id: 0,
        storeFile,
        range: 'coverage',
        zone: 'Europe/Rome',
        workspaceFolders: null,
        ...overrides,
    });

    setup(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-usage-query-'));
    });

    teardown(async () => {
        await Promise.all(hosts.splice(0).map(h => h.dispose()));
        // Windows lets a folder go only once nothing in it is open.
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    test('a query is answered between an import\u2019s files, not after the whole import', async () => {
        const projects = path.join(tmp, 'root', 'projects', 'p');
        fs.mkdirSync(projects, { recursive: true });
        for (let i = 0; i < 120; i++) {
            fs.writeFileSync(path.join(projects, `s${i}.jsonl`), line(assistantRecord(`s${i}`, `m${i}`, '2026-10-09T10:00:00Z')));
        }
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        const order: string[] = [];
        const [imported] = await Promise.all([
            worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [path.join(tmp, 'root')] }] }).then(r => (order.push(r.type), r)),
            worker.send(ask(storeFile)).then(r => order.push(r.type)),
        ]);
        assert.deepStrictEqual(order, ['report', 'imported']);
        // Only a Clear or a close cancels an import; a query leaves it be.
        assert.ok(imported.type === 'imported' && imported.summary?.read === 120 && !imported.summary.cancelled, JSON.stringify(imported));
    });

    test('the fixtures, through the worker; a newer version\u2019s history can still be read', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        assert.strictEqual((await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] })).type, 'imported');
        const first = await worker.send(ask(storeFile));
        assert.ok(first.type === 'report' && first.report.totals.processed === 1_278, JSON.stringify(first).slice(0, 200));
        await worker.send({ type: 'close', id: 0 });

        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const raw = new sqlite.DatabaseSync(historyIn(storeFile));
        raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
        raw.close();
        const again = await worker.send(ask(storeFile));
        assert.ok(again.type === 'report' && again.report.totals.processed === 1_278, JSON.stringify(again).slice(0, 200));
        const refused = await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] });
        assert.deepStrictEqual(refused.type === 'failed' && refused.failure, 'store-read-only');
    });

    test("through the worker: each account's tokens, its name kept once Claude Code has signed out of it, and one account chosen", async () => {
        const A = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const B = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b';
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const root = path.join(tmp, 'root');
        const projects = path.join(root, 'projects', 'p');
        fs.mkdirSync(projects, { recursive: true });
        const owner = (sessionId: string, accountUuid: string) => ({ type: 'session-owner', accountUuid, organizationUuid: '', sessionId });
        fs.writeFileSync(path.join(projects, 'a.jsonl'), line(owner('a', A)) + line(assistantRecord('a', 'm-a', '2026-10-09T10:00:00Z', 10)));
        fs.writeFileSync(path.join(projects, 'b.jsonl'), line(assistantRecord('b', 'm-b', '2026-10-09T11:00:00Z', 20)) + line(owner('b', B)));
        fs.writeFileSync(path.join(projects, 'n.jsonl'), line(assistantRecord('n', 'm-n', '2026-10-09T12:00:00Z', 30)));
        const config = path.join(root, '.claude.json');
        const signedIn = (accountUuid: string, emailAddress: string) =>
            fs.writeFileSync(config, JSON.stringify({ projects: { '/p': {} }, oauthAccount: { accountUuid, emailAddress, organizationName: `${emailAddress}'s Organization` } }));
        signedIn(A, 'a@example.com');

        const worker = host();
        const imported = await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }], accountFiles: [config] });
        assert.strictEqual(imported.type, 'imported');
        // Signed in to B now: A keeps the name it had.
        signedIn(B, 'b@example.com');
        fs.utimesSync(config, new Date(), new Date(Date.now() + 5_000));
        const report = await worker.send(ask(storeFile, { accountFiles: [config] }));
        assert.ok(report.type === 'report');
        assert.deepStrictEqual(
            report.report.accounts.map(a => [a.key, a.totals.output]),
            [['none', 30], [`${B}/`, 20], [`${A}/`, 10]],
        );
        assert.deepStrictEqual(
            report.report.accountNames.map(n => [n.accountUuid, n.email]).sort(),
            [[A, 'a@example.com'], [B, 'b@example.com']],
        );
        assert.deepStrictEqual(report.report.currentAccounts, [`${B}/`]);
        // Numbered by the pass, as they were first used.
        assert.deepStrictEqual(report.report.accountsSeen.map(a => [a.key, a.ordinal]), [[`${A}/`, 1], [`${B}/`, 2], ['none', null]]);

        // A second file, older, still signed in to A: its names count, not who it is signed in to.
        const older = path.join(root, 'older.json');
        fs.writeFileSync(older, JSON.stringify({ oauthAccount: { accountUuid: A, emailAddress: 'a@example.com' } }));
        fs.utimesSync(older, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
        const two = await worker.send(ask(storeFile, { accountFiles: [older, config], signedInFiles: [config] }));
        assert.ok(two.type === 'report');
        assert.deepStrictEqual(two.report.currentAccounts, [`${B}/`]);

        const one = await worker.send(ask(storeFile, { account: `${A}/` }));
        assert.ok(one.type === 'report' && one.report.totals.output === 10 && one.report.account === `${A}/`, JSON.stringify(one).slice(0, 200));
        // One agent's, through the worker; an agent it does not read is no filter.
        const codexOnly = await worker.send(ask(storeFile, { agent: 'codex' }));
        assert.ok(codexOnly.type === 'report' && codexOnly.report.agent === 'codex' && codexOnly.report.totals.coverage.requests === 0, JSON.stringify(codexOnly).slice(0, 200));
        for (const bad of [
            { account: 'everyone' },
            { agent: 'gemini' as unknown as 'codex' },
            { agent: 'constructor' as unknown as 'codex' },
            { accountFiles: 'not a list' as unknown as string[] },
            { accountFiles: Array.from({ length: 17 }, () => config) },
            { signedInFiles: 'not a list' as unknown as string[] },
        ]) {
            const refused = await worker.send(ask(storeFile, bad));
            assert.deepStrictEqual(refused.type === 'failed' && refused.failure, 'bad-request', JSON.stringify(bad).slice(0, 80));
        }
        const badImport = await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }], signedInFiles: [''] });
        assert.deepStrictEqual(badImport.type === 'failed' && badImport.failure, 'bad-request');
    });

    test('through the worker: accounts are numbered once this window has read the history whole, by first use, whatever it read first', async () => {
        const X = '1a2b3c4d-0000-4000-8000-000000000001';
        const Y = '5e6f7a8b-0000-4000-8000-000000000002';
        const Z = '9c0d1e2f-0000-4000-8000-000000000003';
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const root = path.join(tmp, 'root');
        const projects = path.join(root, 'projects', 'p');
        fs.mkdirSync(projects, { recursive: true });
        const owner = (sessionId: string, accountUuid: string) => ({ type: 'session-owner', accountUuid, organizationUuid: '', sessionId });
        const session = (name: string, accountUuid: string, at: string) => {
            const file = path.join(projects, `${name}.jsonl`);
            fs.writeFileSync(file, line(owner(name, accountUuid)) + line(assistantRecord(name, `m-${name}`, at, 10)));
            return file;
        };
        // X is read first, but Y was used first.
        const x = session('x', X, '2026-10-09T12:00:00Z');
        session('y', Y, '2026-10-09T10:00:00Z');
        const worker = host();
        const numbers = async () => {
            const answer = await worker.send(ask(storeFile));
            assert.ok(answer.type === 'report');
            return Object.fromEntries(answer.report.accountsSeen.map(a => [a.key, a.ordinal]));
        };
        // A pass over a few files: some accounts' first uses, not others'.
        assert.strictEqual((await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }], paths: [x] })).type, 'imported');
        assert.deepStrictEqual(await numbers(), { [`${X}/`]: null });
        // A whole pass, while another window holds the history: nothing read here, nothing numbered.
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const opened = UsageStore.open(sqlite, historyIn(storeFile));
        assert.ok(opened.status === 'ready');
        assert.ok(opened.store.acquireLease('import', 'another window', PARSER_VERSION));
        const held = await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }] });
        assert.ok(held.type === 'imported' && held.leaseHeldElsewhere, JSON.stringify(held).slice(0, 200));
        assert.deepStrictEqual(await numbers(), { [`${X}/`]: null });
        opened.store.releaseLease('import', 'another window');
        opened.store.close();
        // Read whole here: numbered as they were first used.
        const whole = await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }] });
        assert.ok(whole.type === 'imported' && whole.summary && !whole.summary.cancelled, JSON.stringify(whole).slice(0, 200));
        assert.deepStrictEqual(await numbers(), { [`${Y}/`]: 1, [`${X}/`]: 2 });
        // After that, a pass over a few files numbers a new account at once.
        const z = session('z', Z, '2026-10-09T13:00:00Z');
        assert.strictEqual((await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [root] }], paths: [z] })).type, 'imported');
        assert.deepStrictEqual(await numbers(), { [`${Y}/`]: 1, [`${X}/`]: 2, [`${Z}/`]: 3 });
    });

    test("through the worker: Codex's accounts are numbered too, by first use, apart from Claude Code's, once this window has read the history whole", async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const home = path.join(tmp, 'codex');
        const dir = path.join(home, 'sessions', '2026', '10', '09');
        fs.mkdirSync(dir, { recursive: true });
        const usage = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0, total_tokens: 11 };
        const entry = (at: string, type: string, payload: object) => `${JSON.stringify({ timestamp: at, type, payload })}\n`;
        const rollout = (thread: string, user: string, at: string) => {
            const file = path.join(dir, `rollout-2026-10-09T10-00-00-${thread}.jsonl`);
            fs.writeFileSync(
                file,
                entry(at, 'session_meta', { id: thread, session_id: thread, timestamp: at, cwd: '/repo', cli_version: '0.172.0', source: 'cli', creator_user_id: user, creator_account_id: 'ws' }) +
                    entry(at, 'turn_context', { cwd: '/repo', model: 'gpt-5.5', effort: 'medium' }) +
                    entry(at, 'token_usage_record', { thread_id: thread, turn_id: 't', session_id: thread, response_id: `resp-${thread}`, usage, turn_token_usage: usage, thread_token_usage: usage }),
            );
            return file;
        };
        // X's thread is read first, but Y's was first.
        const x = rollout('019a0000-0000-7000-8000-00000000000a', 'user-X', '2026-10-09T12:00:00Z');
        rollout('019a0000-0000-7000-8000-00000000000b', 'user-Y', '2026-10-09T10:00:00Z');
        const worker = host();
        const numbers = async () => {
            const answer = await worker.send(ask(storeFile));
            assert.ok(answer.type === 'report');
            return Object.fromEntries(answer.report.accountsSeen.map(a => [a.key, a.ordinal]));
        };
        const sources = [{ provider: 'codex' as const, roots: [home] }];
        assert.strictEqual((await worker.send({ type: 'import', id: 0, storeFile, sources, paths: [x] })).type, 'imported');
        assert.deepStrictEqual(await numbers(), { 'codex:user-X/ws': null });
        const whole = await worker.send({ type: 'import', id: 0, storeFile, sources });
        assert.ok(whole.type === 'imported' && whole.summary && !whole.summary.cancelled, JSON.stringify(whole).slice(0, 200));
        assert.deepStrictEqual(await numbers(), { 'codex:user-Y/ws': 1, 'codex:user-X/ws': 2 });
    });

    test('a history set aside is named once, by its file name, in the next answer', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        fs.mkdirSync(path.dirname(storeFile), { recursive: true });
        fs.writeFileSync(storeFile, 'this is not a database, '.repeat(400));
        const worker = host();
        const first = await worker.send(ask(storeFile));
        const moved = first.type === 'report' ? first.recovered : undefined;
        // Left where it is, under its own name: never renamed, never reused.
        assert.strictEqual(moved, 'usage.sqlite', JSON.stringify(first).slice(0, 200));
        assert.ok(fs.readFileSync(storeFile, 'utf8').startsWith('this is not a database'), 'the corrupt history was touched');
        assert.notStrictEqual(historyIn(storeFile), storeFile, 'the new history took the corrupt one\'s name');
        const again = await worker.send(ask(storeFile));
        assert.ok(again.type === 'report' && !('recovered' in again), JSON.stringify(again).slice(0, 200));
    });

    /**
     * A history of 50 sessions whose folders carry a marker, cleared by
     * `worker` while another window's read holds the checkpoint off. That
     * window stays connected, as its status item keeps it, and reading
     * again it holds nothing off.
     */
    async function clearHeldOff(): Promise<{ storeFile: string; worker: WorkerHost<UsageWorkerRequest, UsageWorkerResponse>; other: { close(): void } }> {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const projects = path.join(tmp, 'root', 'projects', 'p');
        fs.mkdirSync(projects, { recursive: true });
        for (let i = 0; i < 50; i++) {
            fs.writeFileSync(path.join(projects, `s${i}.jsonl`), line(userRecord(`s${i}`, `/Secret-Client-0xFACE/repo-${i}`, '2026-10-09T09:59:00Z')) + line(assistantRecord(`s${i}`, `m${i}`, '2026-10-09T10:00:00Z')));
        }
        const worker = host({ busyTimeoutMs: 50 });
        await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [path.join(tmp, 'root')] }] });
        assert.ok(sqlite, 'this runtime has no node:sqlite');
        const other = new sqlite.DatabaseSync(historyIn(storeFile));
        other.exec('BEGIN');
        other.prepare('SELECT count(*) FROM requests').get();
        const cleared = await worker.send({ type: 'clear', id: 0, storeFile });
        other.exec('COMMIT');
        assert.ok(cleared.type === 'cleared' && !cleared.settled, JSON.stringify(cleared));
        assert.ok(holdingMarker(storeFile, 'Secret-Client-0xFACE').length > 0, 'nothing held off: the test shows nothing');
        return { storeFile, worker, other };
    }

    test("a Clear another window's read held off is finished by the worker's next request", async () => {
        const { storeFile, worker, other } = await clearHeldOff();
        try {
            await worker.send(ask(storeFile));
            assert.deepStrictEqual(holdingMarker(storeFile, 'Secret-Client-0xFACE'), [], 'what Clear deleted is still on disk');
        } finally {
            other.close();
        }
    });

    test('...or by its close, when nothing else comes first', async () => {
        // A Clear while the feature is off, say: the idle release follows at once.
        const { storeFile, worker, other } = await clearHeldOff();
        try {
            await worker.send({ type: 'close', id: 0 });
            assert.deepStrictEqual(holdingMarker(storeFile, 'Secret-Client-0xFACE'), [], 'what Clear deleted is still on disk');
        } finally {
            other.close();
        }
    });

    test('...or by the next request of another window', async () => {
        const { storeFile, other } = await clearHeldOff();
        try {
            await host().send(ask(storeFile));
            assert.deepStrictEqual(holdingMarker(storeFile, 'Secret-Client-0xFACE'), [], 'what Clear deleted is still on disk');
        } finally {
            other.close();
        }
    });

    test('a history the worker finds with no pointer is published before it is read', async () => {
        // Another window's, started and not yet published: unpublished, it
        // could be deleted under this worker when that window lost the race.
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const folder = path.dirname(storeFile);
        const theirs = createHistory(folder);
        const answer = await host().send(ask(storeFile));
        assert.strictEqual(answer.type, 'report', JSON.stringify(answer).slice(0, 200));
        assert.strictEqual(fs.readFileSync(path.join(folder, 'usage.current'), 'utf8'), path.basename(theirs));
    });

    test('Clear where there is no history starts none, and removes what earlier builds left', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const folder = path.dirname(storeFile);
        const worker = host();
        const nothing = await worker.send({ type: 'clear', id: 0, storeFile });
        assert.ok(nothing.type === 'cleared' && nothing.settled && nothing.copiesLeft === 0, JSON.stringify(nothing));
        assert.ok(!fs.existsSync(folder), 'Clear made the folder');
        // A copy an earlier build set aside, with no history beside it.
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(`${storeFile}.corrupt-1791000000000`, 'x');
        fs.writeFileSync(path.join(folder, 'notes.txt'), 'not a history');
        const copies = await worker.send({ type: 'clear', id: 0, storeFile });
        assert.ok(copies.type === 'cleared' && copies.copiesLeft === 0, JSON.stringify(copies));
        assert.deepStrictEqual(fs.readdirSync(folder), ['notes.txt']);
    });

    test('a copy Clear could not remove is removed by a later request, and nothing set aside since', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] });
        const stuck = path.join(path.dirname(storeFile), 'usage.sqlite.corrupt-1');
        // A folder where a file was expected stands in for a copy another window holds open.
        fs.mkdirSync(path.join(stuck, 'inside'), { recursive: true });
        const cleared = await worker.send({ type: 'clear', id: 0, storeFile });
        assert.ok(cleared.type === 'cleared' && cleared.copiesLeft === 1, JSON.stringify(cleared));
        // That window lets go; and a copy is set aside after the Clear, which is not the Clear's to remove.
        fs.rmSync(stuck, { recursive: true });
        fs.writeFileSync(stuck, 'x');
        const later = path.join(path.dirname(storeFile), 'usage.sqlite.corrupt-2');
        fs.writeFileSync(later, 'y');
        await worker.send(ask(storeFile));
        assert.deepStrictEqual([fs.existsSync(stuck), fs.existsSync(later)], [false, true]);
    });

    test('a query during an import reads the history the import writes, though another window starts a new one', async () => {
        const projects = path.join(tmp, 'root', 'projects', 'p');
        fs.mkdirSync(projects, { recursive: true });
        for (let i = 0; i < 400; i++) {
            fs.writeFileSync(path.join(projects, `s${i}.jsonl`), line(assistantRecord(`s${i}`, `m${i}`, '2026-10-09T10:00:00Z')));
        }
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        const order: string[] = [];
        const imported = worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [path.join(tmp, 'root')] }] }).then(r => (order.push('import'), r));
        await worker.send(ask(storeFile));
        order.push('first query');
        replaceHistory(storeFile);
        const during = await worker.send(ask(storeFile));
        order.push('second query');
        const done = await imported;
        assert.deepStrictEqual(order, ['first query', 'second query', 'import'], 'the import ended before the test could start a history');
        assert.ok(done.type === 'imported' && done.summary?.read === 400 && !done.summary.cancelled, JSON.stringify(done).slice(0, 300));
        assert.strictEqual(during.type, 'report');
        // Done, it reads the new history.
        const after = await worker.send(ask(storeFile));
        assert.ok(after.type === 'report' && after.report.totals.processed === 0, JSON.stringify(after).slice(0, 200));
    });

    test('two windows starting at once in an empty folder share one history, and leave no other', async function () {
        this.timeout(60_000);
        for (let trial = 0; trial < 5; trial++) {
            const storeFile = path.join(tmp, `store-${trial}`, 'usage.sqlite');
            const windows = [host(), host()];
            // A close loads each worker and touches no file: then both start together.
            await Promise.all(windows.map(w => w.send({ type: 'close', id: 0 })));
            await Promise.all(windows.map(w => w.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] })));
            const histories = fs.readdirSync(path.dirname(storeFile)).filter(name => /^usage-[0-9a-z]+\.sqlite$/.test(name));
            assert.strictEqual(histories.length, 1, `trial ${trial}: ${histories.join(', ')}`);
            for (const w of windows) {
                const r = await w.send(ask(storeFile));
                assert.ok(r.type === 'report' && r.report.totals.processed === 1_278, `trial ${trial}: ${JSON.stringify(r).slice(0, 200)}`);
            }
            await Promise.all(windows.map(w => w.send({ type: 'close', id: 0 })));
        }
    });

    test('a pointer that cannot be read fails the request, and the history in use is kept', async function () {
        if (!permissionsHold) {
            this.skip();
        }
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] });
        const pointer = path.join(path.dirname(storeFile), 'usage.current');
        const named = fs.readFileSync(pointer, 'utf8');
        fs.chmodSync(pointer, 0o000);
        try {
            const refused = await worker.send(ask(storeFile));
            assert.deepStrictEqual(refused.type === 'failed' && refused.failure, 'store-io', JSON.stringify(refused).slice(0, 200));
        } finally {
            fs.chmodSync(pointer, 0o600);
        }
        assert.strictEqual(fs.readFileSync(pointer, 'utf8'), named, 'the pointer was replaced');
        const again = await worker.send(ask(storeFile));
        assert.ok(again.type === 'report' && again.report.totals.processed === 1_278, JSON.stringify(again).slice(0, 200));
    });

    test('a Clear as the first request on a corrupt history names no copy after it', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        fs.mkdirSync(path.dirname(storeFile), { recursive: true });
        fs.writeFileSync(storeFile, 'this is not a database, '.repeat(400));
        const worker = host();
        assert.strictEqual((await worker.send({ type: 'clear', id: 0, storeFile })).type, 'cleared');
        const after = await worker.send(ask(storeFile));
        assert.ok(after.type === 'report' && !after.recovered && !after.aside, JSON.stringify(after).slice(0, 200));
    });

    test('every window, and every reload, is told of a copy set aside, until Clear removes it', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        fs.mkdirSync(path.dirname(storeFile), { recursive: true });
        fs.writeFileSync(storeFile, 'this is not a database, '.repeat(400));
        const first = await host().send(ask(storeFile));
        assert.ok(first.type === 'report' && first.recovered && first.aside === first.recovered, JSON.stringify(first).slice(0, 200));
        // Another window, or this one reloaded: nothing was moved by it.
        const other = host();
        const told = await other.send(ask(storeFile));
        assert.ok(told.type === 'report' && !told.recovered && told.aside === first.aside, JSON.stringify(told).slice(0, 200));
        await other.send({ type: 'clear', id: 0, storeFile });
        const cleared = await other.send(ask(storeFile));
        assert.ok(cleared.type === 'report' && cleared.aside === undefined);
    });

    test('a history deleted or replaced under a resident worker: the one at the path is the history', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] });
        const processed = async () => {
            const r = await worker.send(ask(storeFile));
            return r.type === 'report' ? r.report.totals.processed : -1;
        };
        assert.strictEqual(await processed(), 1_278);
        if (process.platform !== 'win32') {
            // Deleted, as 2.1.2's Clear Downloaded Tokenizers deletes the storage.
            fs.rmSync(path.dirname(storeFile), { recursive: true, force: true });
            assert.strictEqual(await processed(), 0, 'it went on showing a deleted history');
            // Replaced, as another window replaces a corrupt one: a new
            // history, and the pointer at it.
            await worker.send({ type: 'import', id: 0, storeFile, sources: [{ provider: 'claude-code', roots: [FIXTURE_ROOT] }] });
            replaceHistory(storeFile);
            assert.strictEqual(await processed(), 0, 'it went on showing a replaced history');
        }
    });

    test('a range or zone the worker does not know is refused', async () => {
        const storeFile = path.join(tmp, 'store', 'usage.sqlite');
        const worker = host();
        for (const request of [ask(storeFile, { zone: 'Mars/Olympus' }), ask(storeFile, { range: 'forever' as RangeKey })]) {
            const response = await worker.send(request);
            assert.deepStrictEqual(response.type === 'failed' && response.failure, 'bad-request');
        }
    });
});
