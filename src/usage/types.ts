/**
 * The domain of coding agents' usage: what one request is, as read from an
 * agent's own session records (Claude Code's transcripts, Codex's
 * rollouts), and what an aggregate of them reports.
 *
 * No file system and no `vscode` here or in the other core modules
 * (provenance, model ids, accounting, rollups), so they can be tested, and
 * their rules read, on their own.
 *
 * Counters are `null` when a record did not report them, never 0: a real zero
 * and an unknown are different facts, and a total that includes an unknown is
 * only a lower bound (see `provenance.ts`).
 */

/**
 * The coding agent a record was read from. Every key carries it, in the
 * history and in a report: two agents' sessions or requests with one id,
 * by chance or by a hostile record, are two.
 */
export type UsageProvider = 'claude-code' | 'codex';

/**
 * Which kind of transcript a request was read from. Main, task and workflow
 * partition a session's total: a subagent's requests are written only to its
 * own file, never also to its parent's.
 *
 * - `main`: `<project>/<session>.jsonl`, and its documented set-aside copies;
 * - `task`: `<project>/<session>/subagents/agent-<id>.jsonl`;
 * - `workflow`: `…/subagents/workflows/wf_<run>/agent-<id>.jsonl`;
 * - `other`: a `.jsonl` at a path not recognised, that still holds usage;
 * - `subagent`: a Codex thread a session spawned, or delegated a review or
 *   a compaction to, in a rollout of its own; its session is its root's.
 */
export type TranscriptKind = 'main' | 'task' | 'workflow' | 'other' | 'subagent';

/**
 * The four categories a request's tokens fall into. `input` excludes the
 * cache, as in the API and in Claude Code's OpenTelemetry metric, so the four
 * add up to what was processed.
 */
export interface TokenCounts {
    input: number | null;
    cacheCreation: number | null;
    cacheRead: number | null;
    output: number | null;
}

/**
 * One request: the record chosen to represent one model response, Claude
 * Code's `message.id`, or Codex's response or running total.
 */
export interface UsageRequest extends TokenCounts {
    provider: UsageProvider;
    /** The request's key within its agent, across files and roots: the agent's own id for it, or one its line's content makes. */
    messageId: string;
    /** An attribute only: Claude Code's request id, which OpenTelemetry joins on; Codex's response id. */
    requestId: string | null;
    sessionId: string;
    kind: TranscriptKind;
    /** The main chain, as opposed to a sidechain copy of it. */
    isMain: boolean;
    /** UTC epoch milliseconds. */
    timestamp: number;
    /** The model as the record names it (`message.model`, a turn's context), verbatim; never mapped through the tokenizer registry. */
    model: string;
    /** A routing suffix such as `1m`, from `requestedModel`'s brackets. */
    variant: string | null;
    /**
     * `usage.speed`: `standard`, or `fast`, which is billed higher; null where
     * the record names none, as older ones do not.
     */
    speed: string | null;
    /**
     * `usage.inference_geo`: where the request ran, `global`, `us`, which is
     * billed higher, or `not_available`; null where the record names none.
     */
    inferenceGeo: string | null;
    /** Cache writes split by time to live; together they are `cacheCreation`. */
    cacheWrite5m: number | null;
    cacheWrite1h: number | null;
    /** Part of `output`, never in addition to it. */
    thinking: number | null;
    effort: string | null;
    webSearchRequests: number | null;
    webFetchRequests: number | null;
    /** The agent's version that wrote it: Claude Code's, or Codex's `cli_version`. */
    claudeCodeVersion: string | null;
    agentId: string | null;
    runId: string | null;
    /** Where the record was read: the comparator's last tie-break. */
    file: string;
    byteOffset: number;
    /** The parser that produced the row; a newer one always wins. */
    parserVersion: number;
    /**
     * The account it was made with, where its own file says. Claude Code's:
     * the owner its main transcript records before it, null or absent where
     * none does, as for a subagent's, and a report then takes its session's
     * owner at its time, and its first owner before any (see `OwnerChange`).
     * Codex's: the account its thread was created with, never its
     * session's; null where the thread names none.
     */
    owner?: SessionOwner | null;
}

/** A context compaction: how many tokens a session held before and after it. */
export interface Compaction {
    provider: UsageProvider;
    uuid: string;
    sessionId: string;
    /** The transcript it was in: a subagent compacts its own context. */
    kind: TranscriptKind;
    timestamp: number;
    trigger: string | null;
    preTokens: number | null;
    postTokens: number | null;
}

/**
 * A request an agent was refused because a usage limit was reached. A log
 * of hits, not a gauge of how much of an allowance is used.
 */
export interface LimitHit {
    provider: UsageProvider;
    uuid: string;
    sessionId: string;
    timestamp: number;
    limitType: string;
    resetsAt: number | null;
    /** The account that hit it, as a request's (see `UsageRequest.owner`); one read before keeps none, having no place in its file. */
    owner?: SessionOwner | null;
}

/**
 * An account requests were made with, by ids only, never a name. Claude
 * Code's is the Claude account and organization a session was signed in to,
 * as its main transcript records it: a session signed in with an API key,
 * or through a cloud provider, records none, and so did Claude Code before
 * version 2.1.318 or so, in November 2026, and its sessions run from the
 * Claude app. Codex's is the ChatGPT user and workspace a thread was created
 * with: `accountUuid` holds the user's id and `organizationUuid` the
 * workspace's, opaque ids as Codex writes them, not UUIDs.
 */
export interface SessionOwner {
    accountUuid: string;
    /** Null where the record names no organization, or workspace. */
    organizationUuid: string | null;
}

/**
 * A session's owner changing, in one main transcript: a `session-owner`
 * record naming another account than the one before it there. Claude Code
 * writes one when a session starts, again with the rest of its metadata,
 * and when it is resumed under another account; the records after it are
 * that account's, and those before a session's first are its first owner's.
 */
export interface OwnerChange {
    sessionId: string;
    /** The record's byte offset in its transcript. */
    offset: number;
    owner: SessionOwner;
    /**
     * The time of the session's first request after it in that transcript:
     * where it begins for the requests that record no owner, a subagent's
     * among them. Null until one has been read, and for good where another
     * change came first: then no request was made under it.
     */
    sinceTs: number | null;
}

/**
 * A session's owner from a time on, as a report takes it: its owner changes
 * in time order, the first its first owner, which the requests before any
 * owner record also count under.
 */
export interface OwnerSpan {
    owner: SessionOwner;
    /** When its requests began; null where none has followed it yet. */
    sinceTs: number | null;
}

/** What one import learnt about a session, merged into what is stored. */
export interface SessionSighting {
    sessionId: string;
    root: string;
    /**
     * The first cwd this import read in one of its main transcripts, and the
     * time of the record that carried it. The earliest one seen is kept,
     * whatever order the files are read in: `/cd` and EnterWorktree move a
     * session's main transcript to another project folder.
     */
    cwd: string | null;
    cwdTs: number | null;
    projectDir: string;
    firstTs: number | null;
    lastTs: number | null;
}

/** One group of the store's bucket sums: counters summed, a missing one adding nothing. */
/**
 * A request's prompt, its input, cache writes and cache reads together, by
 * the sizes at which prices that depend on it change: Claude Haiku 5.5's are
 * higher for a request over 100,000 tokens, request by request.
 */
export type PromptSize = 'up-to-100k' | '100k-to-200k' | 'over-200k';

export interface BucketSums {
    /** `floor(ts / BUCKET_MS)`. */
    bucket: number;
    provider: UsageProvider;
    sessionId: string;
    model: string;
    variant: string | null;
    kind: TranscriptKind;
    effort: string | null;
    speed: string | null;
    inferenceGeo: string | null;
    /** Null where a request missed one of the three counters. */
    promptSize: PromptSize | null;
    /**
     * The account the requests were made with, as `UsageRequest.owner` says:
     * for Claude Code's, null where their own transcript records none, and a
     * report takes their session's owner at their time.
     */
    owner: SessionOwner | null;
    requests: number;
    /** Requests that reported all four counters. */
    completeRequests: number;
    firstTs: number;
    lastTs: number;
    input: number;
    cacheCreation: number;
    cacheRead: number;
    output: number;
    cacheWrite5m: number;
    cacheWrite1h: number;
    thinking: number;
    webSearchRequests: number;
    webFetchRequests: number;
}

export interface StoreCoverage {
    /** The oldest and newest record held, a request or a limit reached, of any range, but those dated ahead. */
    start: number | null;
    newest: number | null;
    requests: number;
    /** Requests dated more than a day after this clock: kept, and counted once it reaches them. */
    ahead: number;
    files: number;
    oversizeLines: number;
    malformedLines: number;
}
