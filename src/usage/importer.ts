/**
 * One import pass: every file of each agent's under its roots, read from its
 * checkpoint into the store by that agent's reader (readers.ts).
 *
 * Each file is deduplicated in memory with the comparator before it is
 * written, about 100 files go in each transaction, and every checkpoint is
 * written in the same transaction as the rows it covers, so a crash or a
 * cancel at any point leaves the store as if the pass had stopped at a file
 * boundary; the next pass carries on from there. The pass is idempotent:
 * running it twice changes nothing, and an unchanged file is never opened.
 *
 * Measured on the stand-in schema, platform M7 configuration 3: a full
 * import of about 4 GB in 6.49 s on Node 22.19, with 100 files a transaction
 * and a yield every 50 files.
 */

import * as fs from 'fs';

import { dedupe } from './accounting';
import { GUARDED_READ_BYTES, PARSER_VERSION, fileState, isUnchanged, type FileState, type MalformedCategory } from './lines';
import { readerOf, type AgentReader, type ReadResult } from './readers';
import type { FileCheckpoint, ReadGuard, UsageStore } from './store';
import type { TranscriptFile } from './transcripts';
import type { SessionSighting, UsageProvider } from './types';

/** One agent's roots: the folders it keeps its records in, as found for this machine. */
export interface AgentRoots {
    provider: UsageProvider;
    roots: readonly string[];
}

/**
 * Why a file was not read this pass. `newer`: a newer parser read it, in a
 * window running a newer LLM Tokenizer, and this one must not rewrite it.
 * `unsupported`: a compressed file, which this runtime cannot decode.
 */
export type SkipReason = 'missing' | 'unreadable' | 'busy' | 'crashed' | 'newer' | 'unsupported' | 'error';

export interface ImportSummary {
    roots: number;
    files: number;
    read: number;
    unchanged: number;
    restarted: number;
    /** Records written, before the store's upsert decided which to keep. */
    records: number;
    skipped: Partial<Record<SkipReason, number>>;
    malformed: Partial<Record<MalformedCategory, number>>;
    oversizeLines: number;
    synthetic: number;
    apiErrors: number;
    symlinkedFolders: number;
    unreadableFolders: number;
    journals: number;
    /** Projects folders missing under a root. */
    missingProjects: number;
    cancelled: boolean;
    /** Reads an earlier worker left unfinished, met by this pass: each a crash, when the window saw one. */
    interrupted: number;
    elapsedMs: number;
}

export interface ImportOptions {
    filesPerTransaction?: number;
    /** Files between yields, so the worker can take a cancel. */
    filesPerYield?: number;
    pause?: () => Promise<void>;
    isCancelled?: () => boolean;
    /** Reads of more new bytes than this are guarded (tests). */
    guardedReadBytes?: number;
    /** The wall clock, for when a crash was counted. */
    now?: () => number;
    /**
     * Whether a guarded read left unfinished counts as a crash: true only
     * when this window saw its worker crash. A worker its window stopped, or
     * a window reloaded mid-read, leaves the same trace, and two of those
     * must not keep one of the largest sessions out for a day.
     */
    countCrashes?: boolean;
    /** Called between files and within long reads: the worker tells its host it is still at work. */
    progress?: () => void;
}

/**
 * After this many crashes while reading the same large file, it is skipped
 * for CRASH_RETRY_MS, then read once more. Never for good: Claude Code deletes
 * its records after 30 days, and a file still skipped then would be lost.
 */
const MAX_FILE_CRASHES = 2;
const CRASH_RETRY_MS = 24 * 60 * 60 * 1000;

const yieldToEvents = () => new Promise<void>(resolve => setImmediate(resolve));

/** A pass over Claude Code's `roots` alone. */
export function importRoots(store: UsageStore, roots: string[], options: ImportOptions = {}): Promise<ImportSummary> {
    return importSources(store, [{ provider: 'claude-code', roots }], options);
}

/** A pass over every file of each agent's under its roots. */
export function importSources(store: UsageStore, sources: readonly AgentRoots[], options: ImportOptions = {}): Promise<ImportSummary> {
    return runImport(store, sources, options, async (importFiles, summary) => {
        for (const { reader, root } of rootsOf(sources)) {
            const walk = reader.walk(root);
            if (walk.folder === null) {
                summary.missingProjects++;
                continue;
            }
            summary.symlinkedFolders += walk.symlinkedFolders;
            summary.unreadableFolders += walk.unreadableFolders;
            summary.journals += walk.passedOver;
            if (!(await importFiles(reader, walk.files))) {
                return;
            }
        }
    });
}

/** `importSourcePaths` over Claude Code's `roots` alone. */
export function importPaths(store: UsageStore, roots: string[], paths: readonly string[], options: ImportOptions = {}): Promise<ImportSummary> {
    return importSourcePaths(store, [{ provider: 'claude-code', roots }], paths, options);
}

/**
 * A pass over only the files in `paths`: the files a watcher reported
 * changed, so a hint costs what changed rather than a stat of every file.
 * A path that is no agent's file under one of its roots is left out.
 */
export function importSourcePaths(store: UsageStore, sources: readonly AgentRoots[], paths: readonly string[], options: ImportOptions = {}): Promise<ImportSummary> {
    return runImport(store, sources, options, async importFiles => {
        for (const { reader, root } of rootsOf(sources)) {
            if (!(await importFiles(reader, reader.filesAt(root, paths)))) {
                return;
            }
        }
    });
}

/** Each root of each agent that has a reader, with that reader. */
function rootsOf(sources: readonly AgentRoots[]): { reader: AgentReader; root: string }[] {
    return sources.flatMap(({ provider, roots }) => {
        const reader = readerOf(provider);
        return reader ? roots.map(root => ({ reader, root })) : [];
    });
}

/**
 * The pass itself: `plan` hands it files, root by root, and it reads each
 * from its checkpoint into the store. `importFiles` resolves to false once
 * the pass is cancelled.
 */
async function runImport(
    store: UsageStore,
    sources: readonly AgentRoots[],
    options: ImportOptions,
    plan: (importFiles: (reader: AgentReader, files: readonly TranscriptFile[]) => Promise<boolean>, summary: ImportSummary) => Promise<void>,
): Promise<ImportSummary> {
    const started = performance.now();
    const filesPerTransaction = options.filesPerTransaction ?? 100;
    const filesPerYield = options.filesPerYield ?? 50;
    const pause = options.pause ?? yieldToEvents;
    const guardedReadBytes = options.guardedReadBytes ?? GUARDED_READ_BYTES;
    const countCrashes = options.countCrashes ?? true;
    const now = options.now ?? Date.now;
    const summary: ImportSummary = {
        roots: sources.reduce((n, s) => n + s.roots.length, 0),
        files: 0,
        read: 0,
        unchanged: 0,
        restarted: 0,
        records: 0,
        skipped: {},
        malformed: {},
        oversizeLines: 0,
        synthetic: 0,
        apiErrors: 0,
        symlinkedFolders: 0,
        unreadableFolders: 0,
        journals: 0,
        missingProjects: 0,
        cancelled: false,
        interrupted: 0,
        elapsedMs: 0,
    };

    // A Clear in another window, mid-pass, empties the store under this one:
    // rows read against the old checkpoints would then be written after the
    // rows before them were deleted, and the file checkpointed at its end, so
    // that the deleted rows never came back. Every write therefore checks,
    // under the write lock, that the store is still the one the pass began
    // with; once it is not, nothing more is written and the pass ends, so the
    // next one reads every file from its start.
    const generation = store.generation();
    let cleared = false;
    const writeIfCurrent = (work: () => void): boolean => {
        if (!cleared) {
            store.transaction(() => {
                if (store.generation() !== generation) {
                    cleared = true;
                    return;
                }
                work();
            });
        }
        return !cleared;
    };

    let batch: { reader: AgentReader; file: TranscriptFile; result: ReadResult; previous: FileCheckpoint | undefined; guarded: boolean }[] = [];
    const flush = () => {
        if (batch.length === 0) {
            return;
        }
        const pending = batch;
        batch = [];
        writeIfCurrent(() => {
            for (const { reader, file, result, previous, guarded } of pending) {
                write(store, reader, file, result, previous);
                if (guarded) {
                    store.deleteReadGuard(reader.provider, file.path);
                }
            }
        });
    };

    let sinceYield = 0;
    const importFiles = async (reader: AgentReader, unsorted: readonly TranscriptFile[]): Promise<boolean> => {
        // A fixed order, so that equal records always resolve the same way.
        const files = [...unsorted].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
        for (const file of files) {
            if (cleared || options.isCancelled?.()) {
                summary.cancelled = true;
                return false;
            }
            options.progress?.();
            summary.files++;
            const previous = store.getFile(reader.provider, file.path);
            if (previous && previous.parserVersion > PARSER_VERSION) {
                increment(summary.skipped, 'newer');
                continue;
            }
            // Left as an older parser left it, whose rows the next pass of
            // every file forgets with all of the agent's, and never stamped as
            // this one's, which would hide them from it.
            if (previous && reader.forgetsBefore !== undefined && previous.parserVersion < reader.forgetsBefore) {
                summary.unchanged++;
                continue;
            }

            let state: FileState;
            try {
                state = fileState(fs.statSync(file.path, { bigint: true }));
            } catch (error) {
                increment(summary.skipped, skipReason(error));
                continue;
            }
            if (isUnchanged(previous, state)) {
                summary.unchanged++;
                continue;
            }

            let guard: ReadGuard | undefined;
            if (unreadBytes(reader, file, previous, state) > guardedReadBytes) {
                flush();
                guard = guardRead(store, reader.provider, file.path, now(), writeIfCurrent, countCrashes, () => summary.interrupted++);
                if (!guard && cleared) {
                    // The guard was refused because another window cleared
                    // the history: the pass ends here, and nothing crashed.
                    summary.cancelled = true;
                    return false;
                }
                if (!guard) {
                    increment(summary.skipped, 'crashed');
                    continue;
                }
            }

            let result: ReadResult;
            try {
                // Where a file that records its sessions' owners was read to,
                // its owners then: the lines read on from there are under them.
                const inForce = previous && reader.recordsOwners(file) ? store.ownersInForce(reader.provider, file.path) : undefined;
                result = await reader.read(file, previous, options.progress, inForce);
            } catch (error) {
                if (guard) {
                    // A failure the reader caught is not a crash.
                    settleGuard(store, guard, writeIfCurrent);
                }
                increment(summary.skipped, skipReason(error));
                continue;
            }
            if (result.unchanged) {
                if (guard) {
                    settleGuard(store, guard, writeIfCurrent);
                }
                summary.unchanged++;
                continue;
            }

            summary.read++;
            if (result.restarted !== null && result.restarted !== 'new') {
                summary.restarted++;
            }
            summary.records += result.requests.length;
            summary.oversizeLines += result.oversize;
            summary.synthetic += result.synthetic;
            summary.apiErrors += result.apiErrors;
            for (const [category, n] of result.malformed) {
                summary.malformed[category] = (summary.malformed[category] ?? 0) + n;
            }

            batch.push({ reader, file, result, previous, guarded: guard !== undefined });
            // A guarded read is written at once, so that a crash in a later
            // file is never blamed on it.
            if (guard || batch.length >= filesPerTransaction) {
                flush();
            }
            if (++sinceYield >= filesPerYield) {
                sinceYield = 0;
                flush();
                await pause();
            }
        }
        return true;
    };

    await plan(importFiles, summary);
    flush();
    summary.cancelled ||= cleared;

    summary.elapsedMs = Math.round(performance.now() - started);
    return summary;
}

/**
 * One pass under the import lease: none at all while another window holds it,
 * and a stop at the next yield if it is lost, renewing it at every yield,
 * since a first import can outlast LEASE_TAKEOVER_MS.
 *
 * @returns null when another window holds the lease.
 */
export async function importUnderLease(
    store: UsageStore,
    sources: readonly AgentRoots[],
    holder: string,
    options: ImportOptions = {},
    paths?: readonly string[],
): Promise<ImportSummary | null> {
    if (!store.acquireLease('import', holder, PARSER_VERSION)) {
        return null;
    }
    const pause = options.pause ?? yieldToEvents;
    let lost = false;
    const leased: ImportOptions = {
        ...options,
        pause: async () => {
            await pause();
            lost ||= !store.acquireLease('import', holder, PARSER_VERSION);
        },
        isCancelled: () => lost || (options.isCancelled?.() ?? false),
    };
    try {
        // What a window of a build made before 2.4.0's release wrote, its pass
        // under way as this history was brought to this parser, is undone
        // first; and before a pass of every file, what parsers older than an
        // agent's reader keeps were read of its files is forgotten, where
        // the pass reads that agent, for it to read them again whole. With
        // its reading off, the agent's rows stay as they are.
        store.transaction(() => {
            store.undoPrereleasePasses();
            if (!paths) {
                for (const source of sources) {
                    const forgetsBefore = readerOf(source.provider)?.forgetsBefore;
                    if (forgetsBefore !== undefined && source.roots.length > 0) {
                        store.forgetReadsBefore(source.provider, forgetsBefore);
                    }
                }
            }
        });
        return await (paths ? importSourcePaths(store, sources, paths, leased) : importSources(store, sources, leased));
    } finally {
        // Held only for the pass: another window's hint should not wait out
        // a heartbeat to import its own changes.
        store.releaseLease('import', holder);
    }
}

/**
 * Before a large file is read: its guard, committed so that a crash during
 * the read is counted by the next pass, or undefined to skip the file.
 */
function guardRead(
    store: UsageStore,
    provider: UsageProvider,
    filePath: string,
    now: number,
    writeIfCurrent: (work: () => void) => boolean,
    countCrashes: boolean,
    onInterrupted: () => void,
): ReadGuard | undefined {
    const previous = store.getReadGuard(provider, filePath);
    if (previous?.inProgress) {
        onInterrupted();
    }
    // A read that never finished counts as a crash of this file, when the
    // window saw a crash; otherwise it was only interrupted.
    const crashed = previous?.inProgress === true && countCrashes;
    const guard: ReadGuard = {
        provider,
        path: filePath,
        inProgress: true,
        crashCount: (previous?.crashCount ?? 0) + (crashed ? 1 : 0),
        lastCrash: crashed ? now : (previous?.lastCrash ?? null),
    };
    if (guard.crashCount >= MAX_FILE_CRASHES && guard.lastCrash !== null && now - guard.lastCrash < CRASH_RETRY_MS) {
        if (crashed) {
            settleGuard(store, guard, writeIfCurrent);
        }
        return undefined;
    }
    return writeIfCurrent(() => store.putReadGuard(guard)) ? guard : undefined;
}

/**
 * How many bytes reading `state` will take: from the checkpoint, or the whole
 * file where it is new, replaced, truncated, or read whole by its reader, as
 * one due to be read again by a newer parser, or searched for owners before
 * its checkpoint. A rewrite in place is only found by reading, so it is not
 * foreseen here.
 */
function unreadBytes(reader: AgentReader, file: TranscriptFile, previous: FileCheckpoint | undefined, state: FileState): number {
    const whole =
        !previous ||
        reader.readsWhole(file, previous) ||
        state.size < previous.offset ||
        (previous.ino !== null && state.ino !== null && (state.ino !== previous.ino || state.dev !== previous.dev));
    return whole ? state.size : state.size - previous.offset;
}

/** Record that a guarded read ended without crashing, keeping its count. */
function settleGuard(store: UsageStore, guard: ReadGuard, writeIfCurrent: (work: () => void) => boolean): void {
    writeIfCurrent(() =>
        guard.crashCount === 0
            ? store.deleteReadGuard(guard.provider, guard.path)
            : store.putReadGuard({ ...guard, inProgress: false }),
    );
}

/** One file's rows, sightings and checkpoint. Runs inside the batch's transaction. */
function write(store: UsageStore, reader: AgentReader, file: TranscriptFile, result: ReadResult, previous: FileCheckpoint | undefined): void {
    const provider = reader.provider;
    // A newer parser re-reads the file whole: its old rows go first, so a
    // change of key cannot leave doubles behind. Only when the file still
    // holds every line they came from, which is when the reader says
    // `parser`: the rows of lines Claude Code has since removed are kept,
    // each replaced only where the newer parser reads its request again.
    if (result.restarted === 'parser') {
        store.deleteRequestsFromFile(provider, file.path);
    }
    // Each request and limit hit with the owner its own file records:
    // Claude Code's, the one its main transcript records before it, where it
    // does; a subagent's records none, and its session's owner at its time
    // is a report's to take, from every main transcript of the session,
    // whatever order they are read in. Codex's, the account its thread was
    // created with, which its first line names.
    const requests = [...dedupe(result.requests).values()];
    store.upsertRequests(requests);
    store.insertCompactions(result.compactions);
    store.insertLimitHits(result.limitHits);
    store.deleteLimitHits(provider, result.withdrawnLimitHits ?? []);
    if (result.plan) {
        store.notePlan(provider, result.plan.owner, result.plan.plan, result.plan.ts);
    }
    if (reader.recordsOwners(file)) {
        store.putOwnerChanges(provider, file.path, file.projectDir, result.ownerChanges, result.firstRequestTs, result.restarted !== null);
        if (result.restarted === null && previous && previous.offset > 0 && reader.searchesOwners(file, previous)) {
            // The rows an older parser read from the bytes just searched.
            store.giveOwners(provider, file.path, result.ownerChanges);
        }
    }

    // Every session the file's records name is sighted, not only the file's
    // own: a resumed or forked transcript can hold records copied from an
    // earlier session, and each request, limit and change of owner needs its
    // session's row, which the report's sessions and accounts are read from.
    const sessionId = file.sessionId ?? result.sessionId;
    // Where the file's path does not say what it is, its records do.
    const kind = result.kind ?? file.kind;
    const spans = new Map<string, { firstTs: number | null; lastTs: number | null }>();
    for (const id of [sessionId, ...result.limitHits.map(h => h.sessionId), ...result.ownerChanges.map(c => c.sessionId)]) {
        if (id && !spans.has(id)) {
            spans.set(id, { firstTs: null, lastTs: null });
        }
    }
    for (const r of requests) {
        const span = spans.get(r.sessionId) ?? { firstTs: null, lastTs: null };
        spans.set(r.sessionId, {
            firstTs: span.firstTs === null ? r.timestamp : Math.min(span.firstTs, r.timestamp),
            lastTs: span.lastTs === null ? r.timestamp : Math.max(span.lastTs, r.timestamp),
        });
    }
    for (const [id, span] of spans) {
        // The cwd is the file's own session's, and only a main transcript
        // says where a session started.
        const own = id === sessionId && kind === 'main';
        const sighting: SessionSighting = {
            sessionId: id,
            root: file.root,
            cwd: own ? result.firstCwd : null,
            cwdTs: own ? result.firstCwdTs : null,
            projectDir: file.projectDir,
            ...span,
        };
        store.upsertSession(provider, sighting);
    }

    // Restarted reads count their lines afresh; a continued read adds to them.
    const carried = result.restarted === null && previous ? previous : undefined;
    let malformed = 0;
    for (const [category, n] of result.malformed) {
        if (category !== 'oversize') {
            malformed += n;
        }
    }
    store.putFile({
        provider,
        path: file.path,
        root: file.root,
        kind,
        sessionId,
        runId: file.runId,
        agentId: file.agentId,
        projectDir: file.projectDir,
        dev: result.checkpoint.dev,
        ino: result.checkpoint.ino,
        size: result.checkpoint.size,
        mtimeMs: result.checkpoint.mtimeMs,
        offset: result.checkpoint.offset,
        tailHash: result.checkpoint.tailHash,
        parserVersion: PARSER_VERSION,
        oversizeLines: (carried?.oversizeLines ?? 0) + result.oversize,
        malformedLines: (carried?.malformedLines ?? 0) + malformed,
        newestVersion: result.newestVersion ?? carried?.newestVersion ?? null,
        readerState: result.checkpoint.readerState ?? null,
    });
}

function skipReason(error: unknown): SkipReason {
    switch ((error as NodeJS.ErrnoException | null)?.code) {
        case 'ENOENT':
            return 'missing';
        case 'EACCES':
        case 'EPERM':
            return 'unreadable';
        case 'EBUSY':
            return 'busy';
        // Not a regular file: refused by the reader, never opened blocking.
        case 'ENOTREG':
            return 'unreadable';
        case 'ZSTD_UNSUPPORTED':
            return 'unsupported';
        default:
            return 'error';
    }
}

function increment<K extends string>(counts: Partial<Record<K, number>>, key: K): void {
    counts[key] = (counts[key] ?? 0) + 1;
}
