/**
 * The worker's side of a report: what the store holds for the range, each
 * session's project resolved on this machine, folded by `report.ts`.
 *
 * Real paths are resolved here, where the file system is: a session root and
 * a workspace folder are compared after `realpath`, when the path still
 * exists, so `/var` and `/private/var`, or a symlinked checkout, are one
 * folder. A UNC path is compared as written, never resolved: on Windows that
 * would connect to the server it names, and a cwd comes from a record. So is
 * one under /net or /Network, which the automounter would mount from the host
 * it names, and wait on while that host does not answer.
 */

import * as fs from 'fs';
import * as path from 'path';

import { accountKey } from './accounts';
import type { AccountNumber } from './accounts';
import type { ConfiguredAccounts } from './claudeAccounts';
import { comparablePath, isWithin, projectOf, sessionRoot } from './projects';
import { buildReport, rangeSince, rangeUntil, type RangeKey, type ReportSession, type UsageReport } from './report';
import type { AccountName, StoredSession, UsageStore } from './store';
import type { UsageProvider } from './types';

export interface ReportQuery {
    range: RangeKey;
    zone: string;
    /** The open workspace's folders, for its scope; null for every project. */
    workspaceFolders: string[] | null;
    now: number;
    platform: NodeJS.Platform;
    /** One account's requests only, by key; every request when absent. */
    account?: string;
    /** One agent's sessions only; every agent's when absent. */
    agent?: UsageProvider;
    /** What Claude Code's configuration says now of its accounts. */
    configured?: ConfiguredAccounts;
    /** Resolves symlinks; the path itself when it no longer exists (tests). */
    realpath?: (p: string) => string;
}

export function queryReport(store: UsageStore, query: ReportQuery): UsageReport {
    const since = rangeSince(query.range, query.zone, query.now);
    const until = rangeUntil(query.now);
    // One snapshot: read statement by statement, another window's commit
    // could land between the sums and the sessions they belong to.
    const input = store.read(() => ({
        sums: store.bucketSums(since, until),
        sessions: store.sessions(until),
        compactions: store.compactions(since, until),
        limitHits: store.limitHits(since, until),
        coverage: store.coverage(until, query.agent),
        // What was read, whichever agent is shown.
        history: query.agent === undefined ? undefined : store.coverage(until),
        accountNames: store.accountNames('claude-code'),
        // Each agent's numbers, Codex's by its own keys (see `accountKey`).
        accountNumbers: new Map<string, AccountNumber>([...store.accountNumbers('claude-code'), ...codexKeyed(store.accountNumbers('codex'))]),
        // Not for a report of Claude Code's alone, as the status item asks for every minute.
        codexAccounts: query.agent === 'claude-code' ? [] : store.accountUses('codex', until),
        accountPlans: new Map(codexKeyed(store.accountPlans('codex'))),
    }));
    const configured = query.configured ?? { names: [], current: [] };
    return buildReport(
        {
            ...input,
            sessions: reportSessions(input.sessions, query),
            accountNames: mergeNames(configured.names, input.accountNames),
            currentAccounts: configured.current.map(owner => accountKey(owner)),
        },
        {
            range: query.range,
            zone: query.zone,
            now: query.now,
            scope: query.workspaceFolders ? 'workspace' : 'all',
            account: query.account,
            agent: query.agent,
        },
    );
}

/** Codex's entries of `byKey`, keyed as the store keys every agent's, `<user>/<workspace>`, by Codex's own keys (see `accountKey`). */
function codexKeyed<T>(byKey: ReadonlyMap<string, T>): [string, T][] {
    return [...byKey].map(([key, value]) => {
        const slash = key.indexOf('/');
        return [accountKey({ accountUuid: key.slice(0, slash), organizationUuid: key.slice(slash + 1) || null }, 'codex'), value];
    });
}

/**
 * The names Claude Code's configuration gives now, over those the history
 * kept: a name it gives now is the newer one, and one it no longer gives is
 * kept as it was.
 */
function mergeNames(now: AccountName[], kept: AccountName[]): AccountName[] {
    const merged = new Map(kept.map(n => [accountKey(n), n]));
    for (const n of now) {
        const before = merged.get(accountKey(n));
        merged.set(accountKey(n), {
            ...n,
            email: n.email ?? before?.email ?? null,
            organizationName: n.organizationName ?? before?.organizationName ?? null,
        });
    }
    return [...merged.values()];
}

/**
 * Each stored session with its project, its grouping key and whether it is
 * in the workspace. Sessions of two agents in one folder are one project; one
 * with no cwd is grouped by its project folder, which only Claude Code's
 * layout names, and another agent's apart from it.
 */
export function reportSessions(
    sessions: StoredSession[],
    query: Pick<ReportQuery, 'workspaceFolders' | 'platform' | 'realpath'>,
): ReportSession[] {
    const realpath = query.realpath ?? realOrSelf;
    const resolved = new Map<string, string>();
    const resolve = (p: string) => {
        let real = resolved.get(p);
        if (real === undefined) {
            real = realpath(p);
            resolved.set(p, real);
        }
        return real;
    };
    const folders = (query.workspaceFolders ?? []).map(resolve);

    return sessions.map(s => {
        const root = s.cwd === null ? null : sessionRoot(s.cwd);
        const real = root === null ? null : resolve(root);
        // Claude Code's key as it always was; another agent's opens with its
        // name, as none of Claude Code's does, whatever a folder is named.
        const folder = s.provider === 'claude-code' ? `dir:${s.projectDir}` : `${s.provider}:dir:${s.projectDir}`;
        return {
            provider: s.provider,
            sessionId: s.sessionId,
            project: projectOf(root, s.projectDir),
            projectKey: real === null ? folder : `root:${comparablePath(real, query.platform)}`,
            inWorkspace: real !== null && folders.some(folder => isWithin(real, folder, query.platform)),
            firstTs: s.firstTs,
            lastTs: s.lastTs,
            owners: s.owners,
            unownedHitTs: s.unownedHitTs,
            limitSpans: s.limitSpans,
            uses: s.uses,
        };
    });
}

/** Whether a session that started in `cwd` counts for one of `folders`, as "This workspace" counts it. */
export function inFolders(
    cwd: string,
    folders: readonly string[],
    platform: NodeJS.Platform,
    realpath: (p: string) => string = realOrSelf,
): boolean {
    const root = realpath(sessionRoot(cwd));
    return folders.some(folder => isWithin(root, realpath(folder), platform));
}

function realOrSelf(p: string): string {
    if (!path.isAbsolute(p) || /^[\\/]{2}/.test(p) || /^\/(net|Network)(\/|$)/.test(p)) {
        return p;
    }
    try {
        return fs.realpathSync(p);
    } catch {
        return p;
    }
}
