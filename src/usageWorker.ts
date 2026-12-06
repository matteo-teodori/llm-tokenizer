/**
 * The usage worker: the only thread that touches the usage history or reads
 * Claude Code's session records.
 *
 * Built only from `node:` built-ins, so it inlines no package; `node:sqlite`
 * stays external and is required at run time, so a host without it still
 * loads the worker and is told why there is nothing to show.
 *
 * Imports, Clears and closes are handled one at a time, in order: an import
 * yields between files, and a Clear or a close handled in one of those yields
 * would have emptied or closed the store under it. Instead each cancels the
 * imports queued ahead of it, which stop at their next file. A query only
 * reads, so it is answered at once, between an import's files, rather than
 * after the whole import; meanwhile it reads the history the import writes,
 * even when another window has started a new one, and says how far the
 * import has gone.
 *
 * A look at a running session first imports that session's transcript, so
 * it waits its turn too, except behind a full pass: that is a first import's
 * half a minute, and the pass reads the session's file anyway. Then the look
 * only reads what is stored, at once, as a query does, and the status item
 * looks again when the pass is done.
 */

import * as fs from 'fs';
import * as path from 'path';
import { parentPort, workerData } from 'worker_threads';

import { ACCOUNT_AGENTS, isAccountFilter } from './usage/accounts';
import { isTimeZone } from './usage/aggregate';
import { readClaudeAccounts } from './usage/claudeAccounts';
import { importUnderLease, type AgentRoots } from './usage/importer';
import { queryReport } from './usage/queries';
import { RANGE_KEYS, rangeUntil } from './usage/report';
import { PARSER_VERSION } from './usage/lines';
import { readerOf } from './usage/readers';
import { sessionTranscripts } from './usage/transcripts';
import { HistoryFileError, claimFound, createHistory, publishHistory, removeHistory, removeLeftovers, resolveHistory, type Pointer } from './usage/historyFiles';
import { UsageStore, loadSqlite, type OpenResult } from './usage/store';
import {
    MAX_ROOTS,
    SESSION_ID,
    isAccountFiles,
    type AgentSource,
    type ImportProgress,
    type SqliteResult,
    type UsageFailure,
    type UsageWorkerRequest,
    type UsageWorkerResponse,
} from './usage/protocol';

if (!parentPort) {
    throw new Error('usageWorker.ts must be run as a worker thread');
}
const port = parentPort;

/** More named paths than this are a full pass's job. */
const MAX_PATHS = 1000;

/** Whether `roots` are a few folders, each an absolute path, as the host resolves them. */
function isRoots(roots: unknown): roots is string[] {
    return Array.isArray(roots) && roots.length <= MAX_ROOTS && roots.every(root => typeof root === 'string' && root.length > 0 && root.length <= 4096 && path.isAbsolute(root));
}

/** Whether `sources` name agents this build reads, each once, with a few roots. */
function isSources(sources: unknown): sources is AgentSource[] {
    if (!Array.isArray(sources)) {
        return false;
    }
    const named = new Set<string>();
    return sources.every(source => {
        const s = source as Partial<AgentSource> | null;
        if (typeof s !== 'object' || s === null || typeof s.provider !== 'string' || readerOf(s.provider) === undefined || named.has(s.provider)) {
            return false;
        }
        named.add(s.provider);
        return isRoots(s.roots);
    });
}


/** Holds the import lease when the window does not name itself; unique per thread. */
const ownHolder = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function holderOf(request: { holder?: unknown }): string {
    return typeof request.holder === 'string' && request.holder.length > 0 && request.holder.length <= 100 ? request.holder : ownHolder;
}

/**
 * Timings a test may shorten, through the worker's `workerData`; the
 * extension passes none.
 */
const knobs = (workerData ?? {}) as { beatMs?: unknown; busyTimeoutMs?: unknown };
const knob = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback);

const sqlite = loadSqlite();
const storeOptions = { busyTimeoutMs: knob(knobs.busyTimeoutMs, 5_000) };

interface Opened {
    /** The folder as the request named it. */
    folder: string;
    /** The history in it. */
    file: string;
    result: OpenResult;
    /** That file's device and inode when it was opened. */
    identity: string | undefined;
}

/** The history open now. */
let opened: Opened | undefined;
/** Imports reading into `opened` now: it is not switched for another under them. */
let holding = 0;
/** A corrupt history this worker set aside, until an answer has said so. */
let recovered: string | undefined;

/** The import under way, for a report read meanwhile: how far it has gone. */
interface Pass {
    sources: readonly AgentRoots[];
    paths: readonly string[] | undefined;
    /** Files gone through so far. */
    files: number;
    /** Files it has to go through: a named pass's from the start, a full one's once a report asked. */
    of: number | undefined;
}

let pass: Pass | undefined;

/**
 * How far `current` has gone, with how many files it has when `total`: for
 * a full pass, that takes a walk of every root (24 ms for 3,880 transcripts,
 * 75 ms cold), done once a pass, and only for a page that shows it.
 */
function progressOf(current: Pass, total: boolean): ImportProgress {
    if (total && current.of === undefined) {
        current.of = current.sources.reduce((n, { provider, roots }) => {
            const reader = readerOf(provider);
            return reader ? roots.reduce((m, root) => m + reader.walk(root).files.length, n) : n;
        }, 0);
    }
    // A transcript Claude Code started since the walk can take the pass past it.
    return current.of === undefined ? { files: current.files } : { files: current.files, of: Math.max(current.of, current.files) };
}

/** The name of the history set aside, once. */
function takeRecovered(): { recovered?: string } {
    const name = recovered;
    recovered = undefined;
    return name ? { recovered: name } : {};
}

function reply(response: UsageWorkerResponse): void {
    port.postMessage(response);
}

/** The longest the worker goes without a word while it works. */
const BEAT_MS = knob(knobs.beatMs, 5_000);
let lastBeat = -BEAT_MS;

/** Tell the host this worker is still at work, at most every BEAT_MS. */
function beat(): void {
    const now = performance.now();
    if (now - lastBeat >= BEAT_MS) {
        lastBeat = now;
        reply({ type: 'progress', id: 0 });
    }
}

/** Which file is at `file` now: its device and inode, or undefined when there is none. */
function identityOf(file: string): string | undefined {
    try {
        const stat = fs.statSync(file, { bigint: true });
        return `${stat.dev}:${stat.ino}`;
    } catch {
        return undefined;
    }
}

/**
 * The history in the folder of `storeFile`, opened once and kept while it is
 * the one in use there. Another window may have started a new one, setting a
 * corrupt one aside, or the history may have been deleted under this worker,
 * as 2.1.2's Clear Downloaded Tokenizers deletes the extension's storage:
 * then the one in use is opened instead, unless an import is reading into
 * this one, which is switched once it is done. A corrupt history is left
 * where it is, and a new one started beside it under a name of its own.
 */
function storeAt(storeFile: string): OpenResult {
    const folder = path.dirname(storeFile);
    if (opened && holding > 0 && opened.folder === folder) {
        // Closed under the import, it would fail at its next file.
        return opened.result;
    }
    let history: ReturnType<typeof resolveHistory>;
    try {
        history = resolveHistory(folder);
    } catch (error) {
        if (error instanceof HistoryFileError) {
            // Which history is in use cannot be told: nothing is changed.
            return { status: 'failed', category: 'io' };
        }
        throw error;
    }
    try {
        history = claimFound(folder, history);
    } catch {
        // Not published, so not opened: another window may be about to delete it.
        return { status: 'failed', category: 'io' };
    }
    if (opened && (opened.folder !== folder || opened.file !== history.file || identityOf(opened.file) !== opened.identity)) {
        closeOpened();
    }
    if (!opened) {
        opened = openHistory(folder, history.file, history.pointer);
    }
    const result = opened.result;
    // A failure is not kept: a store busy or briefly unreachable at the first
    // request would otherwise fail every request after it, and a corrupt
    // one is set aside at the next.
    if (result.status === 'failed' || result.status === 'corrupt') {
        opened = undefined;
    }
    return result;
}

/** Open the history in use, or start one when there is none or it is corrupt. */
function openHistory(folder: string, file: string | undefined, pointer: Pointer): Opened {
    if (!sqlite) {
        throw new Error('unreachable: checked by the caller');
    }
    if (file !== undefined) {
        const result = UsageStore.open(sqlite, file, storeOptions);
        if (result.status !== 'corrupt') {
            return { folder, file, result, identity: identityOf(file) };
        }
    }
    const corrupt = file === undefined ? undefined : path.basename(file);
    let started: string;
    try {
        started = createHistory(folder);
    } catch {
        // The folder cannot hold one: a file in its place, say.
        return { folder, file: folder, result: { status: 'failed', category: 'io' }, identity: undefined };
    }
    const result = UsageStore.open(sqlite, started, storeOptions);
    let used: string | undefined;
    /** Whether `started` may be removed: only once the pointer is known not to name it. */
    let unnamed = true;
    if (result.status === 'ready') {
        if (corrupt) {
            // Named before it is published: every window that follows the pointer is told.
            mark(result.store, corrupt);
        }
        try {
            used = publishHistory(folder, started, pointer);
        } catch {
            // Published or not is what the history in use is now, not what
            // threw: on Windows a step after the pointer is replaced can fail.
            const now = inUseNow(folder);
            used = now.known && now.file === started ? started : undefined;
            unnamed = now.known && now.file !== started;
        }
    }
    if (used === started && result.status === 'ready') {
        recovered = corrupt;
        return { folder, file: started, result, identity: identityOf(started) };
    }
    // Not published: no window is pointed at it.
    if (result.status === 'ready' || result.status === 'read-only') {
        result.store.close();
    }
    if (unnamed) {
        removeHistory(started);
    }
    if (used === undefined) {
        return { folder, file: started, result: { status: 'failed', category: result.status === 'failed' ? result.category : 'io' }, identity: undefined };
    }
    // Another window started one first: that one is the history.
    const theirs = UsageStore.open(sqlite, used, storeOptions);
    if (corrupt && theirs.status === 'ready') {
        mark(theirs.store, corrupt);
        recovered = corrupt;
    }
    return { folder, file: used, result: theirs, identity: identityOf(used) };
}

/** The history in use in `folder` now, when that can be told. */
function inUseNow(folder: string): { known: true; file: string | undefined } | { known: false } {
    try {
        return { known: true, file: resolveHistory(folder).file };
    } catch {
        return { known: false };
    }
}

/** Name the corrupt history set aside in `store`. Only a notice: a store too busy to take it is used all the same. */
function mark(store: UsageStore, corrupt: string): void {
    try {
        store.markSetAside(corrupt);
    } catch {
        // This window is still told once, by `recovered`.
    }
}

function closeOpened(): void {
    if (opened?.result.status === 'ready' || opened?.result.status === 'read-only') {
        if (opened.result.status === 'ready') {
            finishClear(opened.result.store);
        }
        opened.result.store.close();
    }
    opened = undefined;
}

/**
 * Finish a Clear that another window's read held off, or that left a copy
 * another window had open: at every request and at the close, in whichever
 * window uses the history, until it is done. A failure here waits for the
 * next one; the request goes on.
 */
function finishClear(store: UsageStore): void {
    try {
        store.finishClear();
    } catch {
        // Busy, say: tried again at the next request.
    }
}

function failure(result: OpenResult): UsageFailure {
    switch (result.status) {
        case 'failed':
            return result.category === 'busy' ? 'store-busy' : 'store-io';
        case 'read-only':
            return 'store-read-only';
        default:
            // Corrupt twice over, the new history too: nothing to read from.
            return 'store-io';
    }
}

/** `storedOnly`: a look behind a full pass, which reads what is stored and imports nothing. */
async function handle(request: UsageWorkerRequest, isCancelled: () => boolean, storedOnly = false): Promise<void> {
    if (request.type === 'close') {
        closeOpened();
        reply({ type: 'closed', id: request.id });
        return;
    }
    if (request.type === 'cancel') {
        // Answered once the passes before it have stopped.
        reply({ type: 'cancelled', id: request.id });
        return;
    }
    if (!sqlite) {
        reply({ type: 'unavailable', id: request.id, node: process.versions.node, electron: process.versions.electron ?? null });
        return;
    }

    if (request.type === 'clear' && !opened) {
        // No history yet: nothing to clear but what earlier ones left, and
        // none is started for the Clear.
        let history: ReturnType<typeof resolveHistory>;
        try {
            history = resolveHistory(path.dirname(request.storeFile));
        } catch {
            reply({ type: 'failed', id: request.id, failure: 'store-io', errorName: 'StoreError' });
            return;
        }
        if (history.file === undefined) {
            const copiesLeft = removeLeftovers(path.dirname(request.storeFile));
            reply({ type: 'cleared', id: request.id, generation: 0, settled: true, copiesLeft });
            return;
        }
    }
    const result = storeAt(request.storeFile);
    // A history a newer version created can still be read.
    const readable = result.status === 'ready' || (result.status === 'read-only' && (request.type === 'query' || request.type === 'liveContext'));
    if (!readable) {
        reply({ type: 'failed', id: request.id, failure: failure(result), errorName: 'StoreError' });
        return;
    }
    const store = result.store;
    if (result.status === 'ready') {
        finishClear(store);
    }

    switch (request.type) {
        case 'query': {
            if (
                !RANGE_KEYS.includes(request.range) ||
                !isTimeZone(request.zone) ||
                (request.account !== undefined && !isAccountFilter(request.account)) ||
                (request.agent !== undefined && !(typeof request.agent === 'string' && readerOf(request.agent) !== undefined)) ||
                (request.accountFiles !== undefined && !isAccountFiles(request.accountFiles)) ||
                (request.signedInFiles !== undefined && !isAccountFiles(request.signedInFiles))
            ) {
                reply({ type: 'failed', id: request.id, failure: 'bad-request', errorName: 'RangeError' });
                return;
            }
            const report = queryReport(store, {
                range: request.range,
                zone: request.zone,
                workspaceFolders: request.workspaceFolders,
                now: Date.now(),
                platform: process.platform,
                account: request.account,
                agent: request.agent,
                configured: readClaudeAccounts(request.accountFiles ?? [], request.signedInFiles),
            });
            reply({
                type: 'report',
                id: request.id,
                report,
                aside: store.setAside(),
                ...(pass ? { reading: progressOf(pass, request.progress === true) } : {}),
                ...takeRecovered(),
            });
            return;
        }
        case 'import': {
            const paths = request.paths;
            if (
                !isSources(request.sources) ||
                (paths !== undefined && !(Array.isArray(paths) && paths.length <= MAX_PATHS && paths.every(p => typeof p === 'string' && p.length <= 4096))) ||
                (request.accountFiles !== undefined && !isAccountFiles(request.accountFiles)) ||
                (request.signedInFiles !== undefined && !isAccountFiles(request.signedInFiles))
            ) {
                reply({ type: 'failed', id: request.id, failure: 'bad-request', errorName: 'RangeError' });
                return;
            }
            if (store.outdated(PARSER_VERSION)) {
                reply({ type: 'failed', id: request.id, failure: 'outdated', errorName: 'StoreError' });
                return;
            }
            const sources: AgentRoots[] = request.sources;
            const current: Pass = { sources, paths, files: 0, of: paths?.length };
            pass = current;
            let summary: Awaited<ReturnType<typeof importUnderLease>>;
            try {
                summary = await holdingStore(() =>
                    importUnderLease(
                        store,
                        sources,
                        holderOf(request),
                        {
                            // The importer asks this once before each file: the count is how far it has gone.
                            isCancelled: () => {
                                current.files++;
                                return isCancelled();
                            },
                            countCrashes: request.crashed === true,
                            progress: beat,
                        },
                        paths,
                    ),
                );
            } finally {
                pass = undefined;
            }
            settleAccounts(store, request.accountFiles ?? [], !summary || summary.cancelled ? 'none' : paths === undefined ? 'whole' : 'some');
            reply(
                summary
                    ? { type: 'imported', id: request.id, summary, leaseHeldElsewhere: false, ...takeRecovered() }
                    : { type: 'imported', id: request.id, summary: null, leaseHeldElsewhere: true, ...takeRecovered() },
            );
            return;
        }
        case 'liveContext': {
            if (typeof request.sessionId !== 'string' || !SESSION_ID.test(request.sessionId) || !isRoots(request.roots)) {
                reply({ type: 'failed', id: request.id, failure: 'bad-request', errorName: 'RangeError' });
                return;
            }
            // Behind a full pass, the pass reads the session's file: see the module comment.
            const paths = storedOnly ? [] : request.roots.flatMap(root => sessionTranscripts(root, request.sessionId));
            // A read-only history is read as it is.
            if (paths.length > 0 && result.status === 'ready' && !store.outdated(PARSER_VERSION)) {
                // Null when another window holds the lease: what is stored is read all the same.
                await holdingStore(() =>
                    importUnderLease(
                        store,
                        [{ provider: 'claude-code', roots: request.roots }],
                        holderOf(request),
                        { isCancelled, countCrashes: request.crashed === true, progress: beat },
                        paths,
                    ),
                );
            }
            reply({
                type: 'liveContext',
                id: request.id,
                // The status item's: Claude Code's live sessions alone.
                latest: store.latestMainRequest('claude-code', request.sessionId, rangeUntil(Date.now())) ?? null,
                compactions: store.sessionCompactions('claude-code', request.sessionId, rangeUntil(Date.now())).slice(0, 20),
                ...takeRecovered(),
            });
            return;
        }
        case 'clear': {
            // What it cannot finish now is finished by a later request, here or in another window.
            const { settled, copiesLeft } = store.clear();
            // A copy this worker set aside is one the Clear removed.
            recovered = undefined;
            reply({ type: 'cleared', id: request.id, generation: store.generation(), settled, copiesLeft });
            return;
        }
    }
}

/** What the configuration said when its names were last kept, in which history and generation of it. */
let remembered: string | undefined;

/** The history and generation of it this window last read whole, in a pass that ran to its end. */
let readThrough: string | undefined;

/**
 * After each pass, whichever window held the lease: keep the names Claude
 * Code's configuration gives its accounts now, so that an account keeps its
 * name in the history once signed out of, and, once this window has read
 * the history whole, number the accounts its requests were made with that
 * have no number yet (see `numberAccounts`). Numbers go by first use, and
 * are kept: a pass another window held (`read` none), or one that stopped
 * part way, has seen some accounts' first uses and not others'. The configuration is read again only once it has changed,
 * and kept again only once it says something else, or the history was
 * cleared; nothing is written when there is nothing new. Never in a history
 * a newer version writes. A failure here is only a number or a name not
 * kept yet: the pass's answer goes out all the same.
 */
function settleAccounts(store: UsageStore, files: string[], read: 'whole' | 'some' | 'none'): void {
    try {
        if (store.readOnly || store.outdated(PARSER_VERSION)) {
            return;
        }
        const history = JSON.stringify([store.file, store.storeId(), store.generation()]);
        if (read === 'whole') {
            readThrough = history;
        }
        // Each agent's numbered apart, as the report reads them; the names
        // below are Claude Code's own configuration's: Codex names none.
        if (read !== 'none' && readThrough === history) {
            for (const provider of ACCOUNT_AGENTS) {
                if (store.hasUnnumberedAccounts(provider)) {
                    store.transaction(() => store.numberAccounts(provider));
                }
            }
        }
        const { names } = readClaudeAccounts(files);
        const said = JSON.stringify([store.file, store.storeId(), store.generation(), names]);
        if (names.length === 0 || said === remembered) {
            return;
        }
        store.transaction(() => store.rememberAccounts('claude-code', names, Date.now()));
        remembered = said;
    } catch {
        // Busy, say: settled after the next pass.
    }
}

/** Run an import that reads into the open history, which no query switches meanwhile. */
async function holdingStore<T>(work: () => Promise<T>): Promise<T> {
    holding++;
    try {
        return await work();
    } finally {
        holding--;
    }
}

/** SQLite's primary results for a database another connection holds: they clear once it lets go. */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/**
 * What a request that threw comes to. The error's name only, never its
 * message: from anything that touched a record, that could quote its bytes.
 * From SQLite, its result code and SQLite's own text for the code too.
 */
function failedOf(request: UsageWorkerRequest, error: unknown): UsageWorkerResponse {
    const sqlite = sqliteResult(error);
    const primary = sqlite === undefined ? undefined : sqlite.code & 0xff;
    return {
        type: 'failed',
        id: request.id,
        // Another window's write, or a checkpoint: busy, not broken.
        failure: primary === SQLITE_BUSY || primary === SQLITE_LOCKED ? 'store-busy' : request.type === 'import' ? 'import-failed' : 'unknown',
        errorName: error instanceof Error ? error.name : 'Error',
        ...(sqlite ? { sqlite } : {}),
    };
}

/** node:sqlite's `errcode` and `errstr` (sqlite3_errstr's text for that code) of an error SQLite raised. */
function sqliteResult(error: unknown): SqliteResult | undefined {
    const { errcode, errstr } = (error ?? {}) as { errcode?: unknown; errstr?: unknown };
    if (typeof errcode !== 'number' || !Number.isInteger(errcode)) {
        return undefined;
    }
    // SQLite's texts are a few words, with at most the slash of "disk I/O error": anything else is not one.
    return typeof errstr === 'string' && /^[A-Za-z][A-Za-z /]{0,63}$/.test(errstr) ? { code: errcode, text: errstr } : { code: errcode };
}

let queue = Promise.resolve();
let received = 0;
/** Imports received before this one are cancelled. */
let cancelBefore = 0;
/** Full passes received and not yet answered: behind one, a look reads only what is stored. */
let fullPasses = 0;

port.on('message', (request: UsageWorkerRequest) => {
    const sequence = ++received;
    if (request.type === 'clear' || request.type === 'close' || request.type === 'cancel') {
        cancelBefore = sequence;
    }
    const full = request.type === 'import' && request.paths === undefined;
    if (full) {
        fullPasses++;
    }
    const storedOnly = request.type === 'liveContext' && fullPasses > 0;
    const run = () =>
        handle(request, () => sequence < cancelBefore, storedOnly)
            .catch((error: unknown) => reply(failedOf(request, error)))
            .finally(() => {
                if (full) {
                    fullPasses--;
                }
            });
    if (request.type === 'query' || storedOnly) {
        void run();
    } else {
        queue = queue.then(run);
    }
});
