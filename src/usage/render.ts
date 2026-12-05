/**
 * The Agent Usage page: one shell, rendered once, and fragments the host
 * renders and posts whenever the report changes. It shows Claude Code's
 * usage and Codex's, each read once turned on, apart or together.
 *
 * Every fragment is rendered here, in typed code, and every string from a
 * transcript (a cwd, a model id, a session id) goes through `escapeHtml`: a
 * record is attacker-controlled text. The page only swaps fragments in,
 * keeps each table's sort and the focus, and builds Copy and CSV from rows
 * posted with them, through the shared, tested `PAGE_TEXT_HELPERS`.
 *
 * Form follows the data's job, as on the summary page: the total is a hero
 * figure; categories, models, kinds and effort are ranked bars on a common
 * baseline; days are a column per day; projects and sessions are tables.
 * "Processed", never "used", and a total that is only a lower bound carries
 * `≥`: every total, while the history is still being read.
 */

import { createHash } from 'crypto';

import { RANKED_BARS_CSS, THEME_TOKENS_CSS, rankedBars, type RankedValue } from '../charts';
import { PAGE_TEXT_HELPERS, embed, escapeHtml } from '../html';
import { INFO_TIP_CSS, INFO_TIP_SCRIPT, infoButton, infoTip, type InfoKey } from '../infoTip';
import { formatNumber } from '../utils';
import { ALL_ACCOUNTS, CODEX_NOT_RECORDED, NOT_RECORDED, accountKey, accountLabels, isNotRecorded, keyAgent, planName, shortUser, type AccountLabel } from './accounts';
import type { UsageTotals } from './aggregate';
import { UNRECORDED_MODEL } from './modelIds';
import { totalPrefix } from './provenance';
import { ACTIVE_PAUSE_MS, AGENT_ORDER, type AccountRow, type ModelRow, type ProjectRow, type RangeKey, type SessionRow, type UsageReport } from './report';
import type { ProjectRef } from './projects';
import type { UsageProvider } from './types';
import type { Reading, UsageStatus } from './usageService';

/** Each agent as the page names it. */
export const AGENT_LABELS: Record<UsageProvider, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

/** What the panel shows besides the report: status, scope, and diagnostics. */
export interface PanelView {
    status: UsageStatus;
    /** The history being read, this window's pass or another's, while the page should say so. */
    reading: Reading | undefined;
    range: RangeKey;
    scope: 'all' | 'workspace';
    /** The account filter: ALL_ACCOUNTS, or one account's key. */
    account: string;
    /** The agent filter: every agent's sessions, or one's. */
    agent: UsageProvider | 'all';
    /** Which agents' reading is turned on. */
    agentsOn: Record<UsageProvider, boolean>;
    /** The names you gave Claude Code's accounts, by account id, from their setting. */
    givenNames: Readonly<Record<string, string>>;
    /** The names you gave Codex's accounts, by ChatGPT user id, from theirs. */
    codexNames: Readonly<Record<string, string>>;
    zone: string;
    /** "on <host>" in a remote window, empty locally. */
    where: string;
    remote: boolean;
    report: UsageReport | undefined;
    /** A model id's label, from the registry by exact id; the id itself when unknown. */
    modelLabel(id: string): string;
    /** Each root of Claude Code's considered, as shown: `~`-relative, with what chose it in words. */
    roots: { path: string; source: string; exists: boolean; notAbsolute?: true }[];
    /** Each Codex home considered, likewise. */
    codexRoots: { path: string; source: string; exists: boolean; notAbsolute?: true }[];
    /** Claude Code's configuration files the account names are read from, as shown: `~`-relative. */
    accountFiles: string[];
    historyDisabled: boolean;
    lastImport: LastImport | undefined;
    sqliteRuntime: { node: string; electron: string | null } | undefined;
    /** The file a corrupt history was moved to, when this window moved one. */
    recoveredFrom: string | undefined;
    extensionVersion: string;
    /** When the panel last refreshed, epoch ms. */
    refreshedAt: number | undefined;
    /** Formats epoch ms as a local date and time, in the page's zone. */
    formatTime(epochMs: number): string;
    /** Formats epoch ms as a local date, in the page's zone. */
    formatDate(epochMs: number): string;
    /** The rows whose details the page has open, by id (see `detailId`): the page's to say. */
    open: readonly string[];
}

export interface LastImport {
    files: number;
    read: number;
    skipped: Record<string, number>;
    malformed: Record<string, number>;
    oversizeLines: number;
    synthetic: number;
    apiErrors: number;
    symlinkedFolders: number;
    unreadableFolders: number;
    elapsedMs: number;
}

/**
 * The range, scope and account as chosen, and what the account filter
 * offers: what the page brings its controls up to date from, in place.
 */
export interface Choices {
    range: RangeKey;
    scope: 'all' | 'workspace';
    /** The text of the button for everything held: `Since` and the day the history starts. */
    since: string;
    /** The account filter, where the page shows one; each agent's accounts under its name, where it holds two agents'. */
    account: { value: string; options: { value: string; label: string; disabled?: true; group?: string }[] } | null;
    /** The agent filter, where the page shows one: once the history holds more than one agent's. */
    agent: { value: UsageProvider | 'all'; options: { value: UsageProvider | 'all'; label: string }[] } | null;
}

/** What one post carries: the fragments, and the rows the page's exports are built from. */
export interface PanelFragments {
    /**
     * The range, scope and account, as the page first shows them; after
     * that, `choices` brings them up to date in place, so that a control in
     * use is never rebuilt under it. Rebuilt from this only when the account
     * filter comes or goes.
     */
    controls: string;
    choices: Choices | null;
    /** Refresh and when the page was refreshed: changed whenever a pass reads or ends. */
    status: string;
    body: string;
    diagnostics: string;
    /** Every input of a hand-made cost calculation, by day and model; never a price. */
    csv: { header: string[]; rows: string[][]; notes: string[] };
    /** The sessions table as shown, for Copy. */
    copy: { header: string[]; rows: string[][]; notes: string[] };
    /** Each open row's details, by id, as markup: those this post's report holds (see `renderDetails`). */
    details: Record<string, string>;
    /** What each (i) of the page says, as markup: one tip a term, however many (i)s it has (see `tipsOf`). */
    tips: string;
}

const RANGE_LABELS: Record<RangeKey, string> = { today: 'Today', '7d': '7 days', '30d': '30 days', coverage: 'Since' };

const KIND_LABELS: Record<string, string> = {
    main: 'Main conversation',
    task: 'Task subagents',
    workflow: 'Workflow agents',
    subagent: 'Subagents',
    other: 'Other transcripts',
};

/** The empty states, each saying why, and what would change it. */
function emptyState(view: PanelView): string | undefined {
    switch (view.status) {
        case 'off':
            // The page the editor title's T opens for anyone with an agent's
            // extension: what turning each agent on reads and keeps, listed
            // as the README lists it, and nothing read until a Turn On. What
            // each reads, shows and never keeps stays in view; the whole of
            // what it reads and keeps is a disclosure away, never a tip: it
            // is what turning it on is decided by.
            return `
            <section class="empty-state">
                <h2>Agent usage is off</h2>
                <p>LLM Tokenizer can show how many tokens your coding agents processed, read from their own session records ${view.where ? escapeHtml(view.where) : 'on this machine'}. Each agent is turned on apart, and nothing is read until one is.</p>
                <h3>Claude Code</h3>
                <p>Turned on, LLM Tokenizer reads Claude Code's own session records,
                in the projects folder of its configuration folder (<code>~/.claude</code> by default), and shows how many tokens Claude Code processed: by day, account, project, session and model.</p>
                <p>Never kept: prompts, responses, thinking, tool inputs or results. Nothing is sent anywhere. The history outlives Claude Code's own records, which it deletes after 30 days by default; Clear Agent Usage History removes it.</p>
                <details class="reads">
                <summary>Everything it reads and keeps</summary>
                <p>From Claude Code's configuration file (<code>~/.claude.json</code> by default, or <code>.claude.json</code> in its configuration folder, or <code>.config.json</code> there, the name older versions gave it) it reads only the Claude accounts it names,
                and from its settings files (<code>settings.json</code> in <code>~/.claude</code> and in its configuration folder, and the organization's managed settings) it keeps three <code>env</code> entries alone: where its records are, and two switches.</p>
                <p>Kept, in a database in this extension's own storage:</p>
                <ul>
                    <li>each request's token counts, model, effort, speed, where it ran, time and Claude Code version, and its ids: message, request, session, and the subagent or workflow run it came from;</li>
                    <li>the folder each session started in;</li>
                    <li>the Claude account and organization each request was made with, by id, and where each session's changed in its transcript; for each account its number in the history, and the email and organization name Claude Code last gave it, with when;</li>
                    <li>each transcript's path, size, file id and how far it was read, with a hash of the last 64 bytes read, to tell what changed;</li>
                    <li>compactions' sizes, and the usage limits reached, with when they reset and the account that reached each, by id;</li>
                    <li>the window's process id and this machine's name, which each import writes so that two windows never import at once.</li>
                </ul>
                </details>
                <p class="actions"><button type="button" class="primary" data-action="turnOn" data-agent="claude-code">Turn On Claude Code</button></p>
                <h3>Codex</h3>
                <p>Turned on, LLM Tokenizer reads Codex's own session records, its command line's, its editor extension's and its desktop app's alike,
                in the sessions and archived_sessions folders of its home (<code>~/.codex</code> by default), and shows how many tokens Codex processed: by day, account, project, session and model.
                Codex's credentials, configuration, prompt history and databases are never opened.</p>
                <p>Never kept: prompts, responses, reasoning, tool inputs or output. Nothing is sent anywhere. The history outlives Codex's own records, compressed or deleted; Clear Agent Usage History removes it.</p>
                <details class="reads">
                <summary>Everything it reads and keeps</summary>
                <p>Of those records it reads only the lines that count a response's tokens or name its model and effort, where a turn or a review begins and ends, where a history is compacted, the folder a session started in, the account a thread was created with and the plan Codex reported, and the usage limits reached; a response's content, a tool's output and a compacted history are never decoded.</p>
                <p>Kept, in the same database:</p>
                <ul>
                    <li>each response's token counts, model, effort, time and Codex version, and its ids: response, session, and the subagent thread it came from;</li>
                    <li>the folder each session started in;</li>
                    <li>the ChatGPT user and workspace each thread was created with, by id, as its record names them; for each its number in the history, and the plan Codex reported as its newest thread began;</li>
                    <li>each session record's path, size, file id and how far it was read, with a hash of the last 64 bytes read and its running totals there, to read on from them;</li>
                    <li>when each compaction happened, and the usage limits reached, with when they reset and the account that reached each, by id;</li>
                    <li>the window's process id and this machine's name, which each import writes so that two windows never import at once.</li>
                </ul>
                </details>
                <p class="actions"><button type="button" class="primary" data-action="turnOn" data-agent="codex">Turn On Codex</button><button type="button" data-action="openSettings">Open Settings</button>${
                    view.remote ? '<span class="muted">The settings are in Remote settings, for this host, and Turn On sets them there.</span>' : ''
                }</p>
            </section>`;
        case 'no-roots':
            // With a history kept, the history is shown, under a banner.
            // Whichever agent is chosen: one that has none yet is no history gone.
            if (view.report && view.report.history.requests > 0) {
                return undefined;
            }
            return `
            <section class="empty-state">
                <h2>No data folder found</h2>
                ${rootsOfAgents(view, true)}
            </section>`;
        case 'no-sqlite':
            return `
            <section class="empty-state">
                <h2>This editor cannot keep a usage history</h2>
                <p>Its runtime has no <code>node:sqlite</code>${
                    view.sqliteRuntime
                        ? ` (Node ${escapeHtml(view.sqliteRuntime.node)}${view.sqliteRuntime.electron ? `, Electron ${escapeHtml(view.sqliteRuntime.electron)}` : ''})`
                        : ''
                }. It needs Node 22.13 or later, which VS Code has from 1.105.</p>
            </section>`;
        default:
            return undefined;
    }
}

/** Where each agent turned on is looked for, with a Choose Folder… of its own where `choose`. */
function rootsOfAgents(view: PanelView, choose: boolean): string {
    const of = (agent: UsageProvider, roots: PanelView['roots']) =>
        `<h3>${escapeHtml(AGENT_LABELS[agent])}</h3>${roots.length > 0 ? `<p>None of these exist:</p>${rootList(roots)}` : ''}${
            choose ? `<p><button type="button" data-action="chooseFolder" data-agent="${agent}">Choose Folder…</button></p>` : ''
        }`;
    return [view.agentsOn['claude-code'] ? of('claude-code', view.roots) : '', view.agentsOn.codex ? of('codex', view.codexRoots) : ''].join('');
}

function rootList(roots: PanelView['roots']): string {
    return `<ul class="plain-list">${roots
        .map(
            r =>
                `<li><span class="path">${escapeHtml(r.path)}</span><span class="reason">${escapeHtml(r.source)}${r.notAbsolute ? ', not an absolute path' : r.exists ? '' : ', not found'}</span></li>`,
        )
        .join('')}</ul>`;
}

function banner(view: PanelView): string {
    const lines: string[] = [];
    if (view.recoveredFrom) {
        lines.push(
            `The history could not be read, so it was set aside as ${escapeHtml(view.recoveredFrom)}, and a new one started from what the agents still keep.`,
        );
    }
    if (view.status === 'no-roots') {
        const choose = AGENT_ORDER.filter(agent => view.agentsOn[agent])
            .map(agent => `<button type="button" data-action="chooseFolder" data-agent="${agent}">Choose ${escapeHtml(AGENT_LABELS[agent])} Folder…</button>`)
            .join(' ');
        lines.push(`No data folder of an agent turned on is found now, so this is the history kept so far. ${choose}`);
    }
    if (view.status === 'read-only') {
        // Another window runs the newer version, or ran it: installed, it
        // only waits for this window to reload.
        lines.push(
            'This history was written by a newer version of LLM Tokenizer, so this window shows it without updating it. Reload the window to run that version here, or update LLM Tokenizer if it is not installed. <button type="button" data-action="reloadWindow">Reload Window</button>',
        );
    }
    if (view.status === 'failing') {
        lines.push('The history could not be read or updated just now; what is shown may be out of date. <button type="button" data-action="showLog">Show Log</button>');
    }
    if (view.historyDisabled) {
        // Free to wrap after its underscores, which no browser wraps at by itself.
        lines.push('CLAUDE_<wbr>CODE_<wbr>SKIP_<wbr>PROMPT_<wbr>HISTORY is set, so Claude Code keeps no transcripts, and nothing new can be read.');
    }
    // Not a warning: what is shown is right, only not complete yet.
    const reading = view.reading ? `<p class="banner reading">${escapeHtml(readingLine(view.reading))}</p>` : '';
    return reading + lines.map(line => `<p class="banner">${line}</p>`).join('');
}

/** What the page says while the history is read, with how far this window's pass has gone where the worker said. */
function readingLine(reading: Reading): string {
    if (reading.by === 'another window') {
        return "Another window is reading the agents' records; these totals grow as it goes.";
    }
    const count = (n: number) => n.toLocaleString('en-US');
    const sofar =
        reading.files === undefined
            ? ''
            : reading.of === undefined
              ? `: ${count(reading.files)} files so far`
              : `: ${count(reading.files)} of ${count(reading.of)} files`;
    return `Still reading the agents' records${sofar}. These totals grow until it is done.`;
}

/** A total's mark: `≥` while the history is still being read, or when some request did not report every counter. */
function mark(view: PanelView, provenance: UsageTotals['provenance']): '' | '≥' {
    return view.reading ? '≥' : totalPrefix(provenance);
}

/** The range and scope chosen, the account, and what the filter offers. */
function choicesOf(view: PanelView): Choices {
    const report = view.report;
    return {
        range: view.range,
        scope: view.scope,
        since: `${RANGE_LABELS.coverage}${report?.coverage.start != null ? ` ${view.formatDate(report.coverage.start)}` : ''}`,
        account: accountFilter(view),
        agent: agentFilter(view),
    };
}

/**
 * The agent filter, once the history holds more than one agent's sessions:
 * all of them, or one. One chosen that the history no longer holds is still
 * offered while it is.
 */
function agentFilter(view: PanelView): Choices['agent'] {
    const seen = view.report?.agentsSeen ?? [];
    const offered = AGENT_ORDER.filter(agent => seen.includes(agent) || agent === view.agent);
    if (offered.length < 2) {
        return null;
    }
    return { value: view.agent, options: [{ value: 'all', label: 'All agents' }, ...offered.map(agent => ({ value: agent, label: AGENT_LABELS[agent] }))] };
}

/** The range, agent and scope buttons, and the account filter. */
function controls(choices: Choices): string {
    const range = (key: RangeKey) =>
        `<button type="button" data-range="${key}" aria-pressed="${choices.range === key}">${escapeHtml(key === 'coverage' ? choices.since : RANGE_LABELS[key])}</button>`;
    const scope = (key: 'all' | 'workspace', label: string) =>
        `<button type="button" data-scope="${key}" aria-pressed="${choices.scope === key}">${label}</button>`;
    const option = (o: NonNullable<Choices['account']>['options'][number]) =>
        `<option value="${escapeHtml(o.value)}"${o.value === choices.account?.value && !o.disabled ? ' selected' : ''}${o.disabled ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`;
    // Its (i) says why, while an agent's sessions that record none are chosen: no table on the page does then.
    const filter = choices.account
        ? `<select class="account-filter" data-account-filter aria-label="Account">${grouped(choices.account.options, option)}</select><span class="select-info"${
              isNotRecorded(choices.account.value) ? '' : ' hidden'
          }>${infoButton('not-recorded', 'Not recorded')}</span>`
        : '';
    const agents = choices.agent
        ? `<div class="segmented" role="group" aria-label="Agent">${choices.agent.options
              .map(o => `<button type="button" data-agent-filter="${o.value}" aria-pressed="${choices.agent?.value === o.value}">${escapeHtml(o.label)}</button>`)
              .join('')}</div>`
        : '';
    return `
        <div class="segmented" role="group" aria-label="Range">${(['today', '7d', '30d', 'coverage'] as const).map(range).join('')}</div>
        ${agents}
        <div class="segmented" role="group" aria-label="Scope">${scope('all', 'All projects')}${scope('workspace', 'This workspace')}</div>
        ${filter}`;
}

/** Options as markup, each run of one group's in an optgroup of its name. */
function grouped<T extends { group?: string }>(options: readonly T[], option: (o: T) => string): string {
    let markup = '';
    let open: string | undefined;
    for (const o of options) {
        if (o.group !== open) {
            markup += `${open !== undefined ? '</optgroup>' : ''}${o.group !== undefined ? `<optgroup label="${escapeHtml(o.group)}">` : ''}`;
            open = o.group;
        }
        markup += option(o);
    }
    return markup + (open !== undefined ? '</optgroup>' : '');
}

/** Refresh and Export CSV…, and the line that says when the page was refreshed and how new its newest record is. */
function status(view: PanelView): string {
    const report = view.report;
    const newest = report?.history.newest != null ? `newest record ${timeOf(view, report.history.newest)}` : '';
    const refreshed = view.refreshedAt !== undefined ? `refreshed ${timeOf(view, view.refreshedAt)}` : '';
    // Busy while a pass reads, rather than a click that seems to do nothing:
    // Refresh would only wait for it. Still focusable, so focus stays put.
    const refresh = view.reading
        ? '<button type="button" data-action="refresh" aria-disabled="true">Reading…</button>'
        : '<button type="button" data-action="refresh">Refresh</button>';
    // A file of what the range holds, saved where the reader chooses.
    return `
        ${refresh}
        <button type="button" data-action="export">Export CSV…</button>
        <span class="muted">${[refreshed, newest].filter(Boolean).join(' · ')}${view.where ? ` · ${escapeHtml(view.where)}` : ''}</span>`;
}

/** Whether the history has seen any account: until it has, nothing on the page speaks of them. */
function hasAccounts(report: UsageReport | undefined): report is UsageReport {
    return report !== undefined && report.accountsSeen.some(a => a.owner !== null);
}

/** Every account's label, by key: see accounts.ts. */
function labelsOf(view: PanelView): Map<string, AccountLabel> {
    return view.report ? accountLabels(view.report.accountsSeen, view.report.accountNames, view.givenNames, view.codexNames) : new Map<string, AccountLabel>();
}

/** A key's label; one past the lists' caps, or no longer in the history, by the first characters of its account's id. */
function labelOf(labels: Map<string, AccountLabel>, key: string): string {
    const label = labels.get(key)?.label;
    if (label !== undefined) {
        return label;
    }
    if (isNotRecorded(key)) {
        return 'Not recorded';
    }
    return keyAgent(key) === 'codex' ? `Account ${shortUser(key.slice(key.indexOf(':') + 1, key.indexOf('/')))}` : `Account ${key.slice(0, 8)}`;
}

/**
 * The account filter, once the history has seen two: every account by its
 * number, and each agent's sessions that record none; both agents' under
 * their names, where the page holds both. One chosen that the history no
 * longer holds, after a Clear, is still offered while it is.
 */
function accountFilter(view: PanelView): Choices['account'] {
    const report = view.report;
    if (!hasAccounts(report) || (report.accountsSeen.length < 2 && view.account === ALL_ACCOUNTS)) {
        return null;
    }
    const labels = labelsOf(view);
    const keys = report.accountsSeen.map(a => a.key);
    if (view.account !== ALL_ACCOUNTS && !keys.includes(view.account)) {
        keys.push(view.account);
    }
    const more = report.omitted.accountsSeen;
    const groups = new Set(keys.map(keyAgent)).size > 1;
    // The closed select shows its option alone: a label that reads as one
    // of the other agent's, as each one's Not recorded does, says whose.
    const agentsOf = new Map<string, Set<UsageProvider>>();
    for (const key of keys) {
        const read = labelOf(labels, key).toLowerCase();
        agentsOf.set(read, (agentsOf.get(read) ?? new Set<UsageProvider>()).add(keyAgent(key)));
    }
    const shown = (key: string) => {
        const label = labelOf(labels, key);
        return (agentsOf.get(label.toLowerCase())?.size ?? 0) > 1 ? `${label} · ${AGENT_LABELS[keyAgent(key)]}` : label;
    };
    return {
        value: view.account,
        options: [
            { value: ALL_ACCOUNTS, label: 'All accounts' },
            ...keys.map(key => ({ value: key, label: shown(key), ...(groups ? { group: AGENT_LABELS[keyAgent(key)] } : {}) })),
            ...(more > 0 ? [{ value: '', label: `…and ${more.toLocaleString('en-US')} more, with fewer sessions`, disabled: true as const }] : []),
        ],
    };
}

/**
 * `share` as a percent with `decimals` places, cut, never rounded up, as
 * every share on this page is written: 99.6% is not all of it, and the
 * total's line once said 95% of the cache reads its bar beside it called 96%.
 * The nudge keeps a share a float puts a hair under its figure, as 0.29 is,
 * on that figure.
 */
function cut(share: number, decimals: number): string {
    const scale = 10 ** decimals;
    return `${(Math.floor(share * 100 * scale + 1e-9) / scale).toFixed(decimals)}%`;
}

/** A share on a bar, or in a line of text: whole percent from 10%, one decimal below. */
export function cutPercent(share: number): string {
    return cut(share, share >= 0.1 ? 0 : 1);
}

function categoryBars(t: UsageTotals): string {
    const rows: [string, number][] = [
        ['Cache read', t.cacheRead],
        ['Cache write', t.cacheCreation],
        ['Input', t.input],
        ['Output', t.output],
    ];
    return rankedBars(ranked(rows, t.processed), cutPercent);
}

function ranked(rows: [string, number][], total: number): RankedValue[] {
    return rows.map(([label, tokens]) => ({ label, tokens, share: total > 0 ? tokens / total : 0 }));
}

/** The most days drawn as columns: past it, the newest are drawn, and the note says so. */
const MAX_DAY_COLUMNS = 400;

/** One column per day of the range, empty days included, so a gap reads as a gap. */
function dayColumns(report: UsageReport, view: PanelView): string {
    const days = report.days;
    if (days.length === 0) {
        return '';
    }
    const from = report.from ?? days[0].date;
    // Up to the range's last day, today, whatever a record dated later says.
    const last = report.to;
    const byDate = new Map(days.map(d => [d.date, d.totals]));
    // The newest days, counted back from the last one, not on from the first.
    const all: string[] = [];
    for (let d = last; d >= from && all.length < MAX_DAY_COLUMNS; d = previousDay(d)) {
        all.unshift(d);
    }
    if (all.length === 0) {
        return '';
    }
    const hidden = days.filter(d => d.date < all[0]).length;
    const later = days.filter(d => d.date > last).length;
    let tallest = 0;
    for (const date of all) {
        tallest = Math.max(tallest, byDate.get(date)?.processed ?? 0);
    }
    return `
    <div class="columns" role="list">${all
        .map(date => {
            const t = byDate.get(date);
            const value = t?.processed ?? 0;
            const height = tallest > 0 ? (value / tallest) * 100 : 0;
            const label = `${date}: ${mark(view, t?.provenance ?? 'reported')}${value.toLocaleString('en-US')} processed`;
            return `<div class="column" role="listitem" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><div class="column-bar" style="height: ${height.toFixed(2)}%"></div></div>`;
        })
        .join('')}</div>
    <div class="columns-axis"><span>${escapeHtml(all[0])}</span><span>${escapeHtml(all[all.length - 1])}</span></div>
    <p class="note">Days in ${zoneName(view.zone)}.${
        hidden > 0 ? ` The newest ${MAX_DAY_COLUMNS} are drawn; ${hidden.toLocaleString('en-US')} earlier days with requests are in the totals.` : ''
    }${
        later === 1
            ? ' A later day, from a clock ahead of this one, is in the totals.'
            : later > 1
              ? ` ${later.toLocaleString('en-US')} later days, from a clock ahead of this one, are in the totals.`
              : ''
    }</p>`;
}

function previousDay(date: string): string {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function modelName(view: PanelView, model: string, variant: string | null): string {
    return `${model === UNRECORDED_MODEL ? 'Model not recorded' : view.modelLabel(model)}${variant ? ` (${variant})` : ''}`;
}

/**
 * How much of the total is cache reads, beside it: the conversation each
 * request sends again, which is why one prompt making dozens of calls on a
 * large context processes tens of millions. As the Cache read bar below it
 * writes it (see cutPercent).
 */
function cacheReadPart(t: UsageTotals): string {
    if (t.processed <= 0 || t.cacheRead <= 0) {
        return '';
    }
    const share = t.cacheRead / t.processed;
    // What they are is the (i)'s to say.
    return ` · ${share < 0.01 ? 'under 1%' : cutPercent(share)} cache reads`;
}

function overview(report: UsageReport, view: PanelView): string {
    const t = report.totals;
    const prefix = mark(view, t.provenance);
    const sessions = report.sessions.length + report.omitted.sessions;
    // The cache reads' share is the total's line's: a second one here, of
    // input alone, read as the same figure, rounded otherwise.
    const notes = [
        t.output > 0 && t.thinking > 0 ? `${cutPercent(t.thinking / t.output)} of output was thinking` : '',
        t.cacheWrite5m + t.cacheWrite1h > 0 ? `cache writes ${formatNumber(t.cacheWrite5m)} for 5 minutes, ${formatNumber(t.cacheWrite1h)} for 1 hour` : '',
    ].filter(Boolean);
    return `
    <header>
        <div class="hero-value">${prefix}${formatNumber(t.processed)}</div>
        <div class="hero-meta">tokens processed${infoButton('processed', 'tokens processed')}${cacheReadPart(t)} · ${t.coverage.requests.toLocaleString('en-US')} requests · ${sessions.toLocaleString('en-US')} sessions</div>
        ${
            t.provenance === 'partial'
                ? `<p class="note">≥: ${t.coverage.incompleteRequests.toLocaleString('en-US')} requests did not report every counter, so this is a lower bound.</p>`
                : ''
        }
    </header>
    <section class="panel" data-anchor="processed">
        <h2>What was processed</h2>
        ${categoryBars(t)}
        ${notes.length > 0 ? `<p class="note">${notes.join(' · ')}</p>` : ''}
    </section>
    <section class="panel" data-anchor="days"><h2>By day</h2>${dayColumns(report, view)}</section>
    ${
        view.agent === 'all' && report.agents.length > 1
            ? `<section class="panel" data-anchor="agents"><h2>By agent</h2>${rankedBars(
                  report.agents.map(a => ({ label: AGENT_LABELS[a.provider], tokens: a.totals.processed, share: share0(a.totals, t) })),
                  cutPercent,
              )}</section>`
            : ''
    }
    <section class="panel" data-anchor="models">
        <h2>By model</h2>
        ${rankedBars(report.models.map(m => ({ label: modelName(view, m.model, m.variant), tokens: m.totals.processed, share: share0(m.totals, t) })), cutPercent)}
        ${capNote(report.omitted.models, 'models')}
    </section>
    <section class="panel" data-anchor="kinds">
        <h2>Delegated work</h2>
        ${rankedBars(report.kinds.map(k => ({ label: KIND_LABELS[k.kind] ?? k.kind, tokens: k.totals.processed, share: share0(k.totals, t) })), cutPercent)}
    </section>
    ${
        report.efforts.length > 1 || report.efforts[0]?.effort
            ? `<section class="panel" data-anchor="efforts"><h2>By effort</h2>${rankedBars(
                  report.efforts.map(e => ({ label: e.effort ?? 'not recorded', tokens: e.totals.processed, share: share0(e.totals, t) })),
                  cutPercent,
              )}${capNote(report.omitted.efforts, 'effort levels')}</section>`
            : ''
    }
    ${limitWindows(report, view)}`;
}

function share0(part: UsageTotals, whole: UsageTotals): number {
    return whole.processed > 0 ? part.processed / whole.processed : 0;
}

/**
 * Rows a page of a list holds. A longer list pages sideways: its pages side
 * by side in a strip that scrolls a page at a time, by a swipe or by its
 * pager's buttons, so that 200 sessions take the room of ten.
 */
export const PAGE_ROWS = 10;

/** `items` dealt out `PAGE_ROWS` at a time; one empty page for none. */
function pagesOf<T>(items: T[]): T[][] {
    const pages: T[][] = [];
    for (let i = 0; i < items.length; i += PAGE_ROWS) {
        pages.push(items.slice(i, i + PAGE_ROWS));
    }
    return pages.length > 0 ? pages : [[]];
}

/**
 * A section's heading, with its pager when its list runs to more than one
 * page. The page's script keeps the pager's line and buttons with the page in
 * view; as rendered, the first is.
 */
function sectionHead(title: string, id: string, rows: number, options: { collapse?: boolean; info?: InfoKey } = {}): string {
    // Its range as wide on every page as on its last, the widest, which it holds unseen: a page turned moves neither its buttons nor the list.
    const last = Math.ceil(rows / PAGE_ROWS) * PAGE_ROWS - PAGE_ROWS + 1;
    const pager =
        rows > PAGE_ROWS
            ? `<nav class="pager" data-pages="${id}" aria-label="${escapeHtml(title)}, by page">` +
              '<button type="button" data-page="previous" aria-label="Previous page" title="Previous page" aria-disabled="true">‹</button>' +
              `<span class="range"><output aria-live="polite">${pageRange(1, PAGE_ROWS, rows)}</output><span class="widest" aria-hidden="true">${pageRange(last, rows, rows)}</span></span>` +
              '<button type="button" data-page="next" aria-label="Next page" title="Next page">›</button></nav>'
            : '';
    // Shown by the page's script while two or more of the list's rows are open.
    const collapse = options.collapse ? `<button type="button" class="collapse-all" data-collapse="${id}" hidden>Collapse All</button>` : '';
    // A term's (i) beside its heading, never inside it, which a reader jumps between.
    const heading = options.info ? `<div class="head-title"><h2>${escapeHtml(title)}</h2>${infoButton(options.info, title)}</div>` : `<h2>${escapeHtml(title)}</h2>`;
    return `<div class="section-head">${heading}${collapse ? `<div class="head-tools">${collapse}${pager}</div>` : pager}</div>`;
}

/** A page's rows in a pager, in HTML: `11–20 of 25`, its first and last whole, and of what count: a line free to end only between them. */
function pageRange(first: number, last: number, rows: number): string {
    return `<span class="unbroken">${first.toLocaleString('en-US')}–${last.toLocaleString('en-US')}</span> <span class="unbroken">of ${rows.toLocaleString('en-US')}</span>`;
}

/**
 * The strip a list's pages sit in. Every one of them is in the document, so
 * a sort orders every row, not one page's; only the page in view can be
 * reached, the others are inert until the strip comes to rest on one.
 */
function strip(id: string, title: string, rows: number, pages: string[], attributes = '', name = title): string {
    return `<div class="pages" id="${id}" role="region" aria-label="${escapeHtml(name)}" data-title="${escapeHtml(title)}" data-rows="${rows}" data-page-rows="${PAGE_ROWS}"${attributes}>${pages.join(
        '',
    )}</div>`;
}

function limitWindows(report: UsageReport, view: PanelView): string {
    if (report.limitWindows.length === 0) {
        return '';
    }
    // Newest first: the page in view on opening is the latest limits.
    const windows = [...report.limitWindows].reverse();
    // A limit is an account's: where the page holds more than one account's
    // sessions, each says whose, though one account alone hit any. Another
    // agent's, whose accounts are not told apart, names none.
    const labels = labelsOf(view);
    const whose = limitsWhose(report, view);
    // And which agent's, where the page holds more than one agent's sessions.
    const which = view.agent === 'all' && report.agentsSeen.length > 1;
    const prefix = (w: (typeof windows)[number]) => {
        const parts = [which ? AGENT_LABELS[w.provider] : '', whose && w.account !== null ? labelOf(labels, w.account) : ''].filter(Boolean);
        return parts.length > 0 ? `${escapeHtml(parts.join(', '))}: ` : '';
    };
    const pages = pagesOf(windows).map(
        (page, i) =>
            `<ul class="page plain-list"${i > 0 ? ' inert' : ''}>${page
                .map(
                    w =>
                        `<li><span>${prefix(w)}${escapeHtml(w.limitType.replace(/_/g, ' '))} limit, ${w.hits.toLocaleString('en-US')} ${
                            w.hits === 1 ? 'request' : 'requests'
                        } refused from ${timeOf(view, w.firstTs)}</span><span class="reason">${
                            w.resetsAt !== null ? `reset ${timeOf(view, w.resetsAt * 1000)}` : ''
                        }</span></li>`,
                )
                .join('')}</ul>`,
    );
    return `
    <section class="panel" data-anchor="limits">
        ${sectionHead('Usage limits reached', 'limits', windows.length, { info: 'limits' })}
        ${strip('limits', 'Usage limits reached', windows.length, pages)}
        ${report.omitted.limitWindows > 0 ? `<p class="truncation">…and ${report.omitted.limitWindows.toLocaleString('en-US')} earlier ones, not listed.</p>` : ''}
    </section>`;
}

/**
 * Whether each limit says whose it is: where the page holds more than one
 * account's sessions, though one account alone hit any. Another agent's,
 * whose accounts are not told apart, names none.
 */
function limitsWhose(report: UsageReport, view: PanelView): boolean {
    const hitBy = new Set(report.limitWindows.flatMap(w => (w.account === null ? [] : [w.account])));
    return hitBy.size > 1 || (hitBy.size > 0 && view.account === ALL_ACCOUNTS && report.accountsSeen.length > 1);
}

interface Column {
    key: string;
    label: string;
    numeric?: boolean;
    /**
     * Its width, in em of the page's text, alike on every page, so that a
     * column does not move as the pages go by: what its header and its
     * widest value take, measured. The label column has none, and takes
     * what the others leave.
     */
    width?: number;
    /**
     * Where the list is too narrow for every column, the order it gives way
     * in, the lowest first, its values in each row's details. A column with
     * none stays longest: it gives way only where it and the opener at its
     * narrowest no longer fit, and the opener never does.
     */
    keep?: number;
    /**
     * Its width once the list keeps only the columns that stay, its text
     * wrapping at its spaces: a session's start, its time under its day.
     * Once the label has given way too, it takes what the others leave, and
     * wraps only where that is too little.
     */
    wraps?: number;
    /**
     * Where a row's details open from: its cell made the button that opens
     * them, a row header (`wrap`), or a cell that holds that button itself
     * among others (`inside`).
     */
    opener?: 'wrap' | 'inside';
    /** Its (i), after its sort button, on every page's header: one tip for them all. */
    info?: InfoKey;
}

interface TableRow {
    keys: Record<string, string | number>;
    cells: string[];
    /**
     * Its details' id (see `detailId`), and its button's name where its text
     * alone does not tell it apart to a screen reader: that text first, as
     * the reader sees it, then what does.
     */
    detail?: { id: string; name?: string };
}

/** A list's columns, and how narrow its label column gets, in em, before a column gives way. */
interface ListLayout {
    columns: Column[];
    labelMin: number;
}

/** Sessions: when, whose, which project, how long, how many requests, what was processed, and its compactions. */
function sessionLayout(agents: boolean): ListLayout {
    return {
        labelMin: 8,
        columns: [
            // The widest start, 2026-04-04 04:44 in the system font of macOS, whose
            // digits are not all as wide, needs 11.5em with its paddings, its
            // date alone 8.4em: half an em more, for a font wider still.
            { key: 'started', label: 'Started', width: 12, wraps: 9, opener: 'wrap' },
            ...(agents ? [{ key: 'agent', label: 'Agent', width: 7.5, keep: 3 }] : []),
            // Last of all: it is not what opens the row, and its details name it.
            { key: 'label', label: 'Project', keep: 5 },
            // 167 h 59 min, a long-lived session's in a long range, takes 7.45em with its paddings.
            { key: 'active', label: 'Active', numeric: true, width: 7.5, keep: 4, info: 'active' },
            { key: 'requests', label: 'Requests', numeric: true, width: 6.5, keep: 2 },
            { key: 'processed', label: 'Processed', numeric: true, width: 10 },
            { key: 'compactions', label: 'Compactions', numeric: true, width: 8.5, keep: 1 },
        ],
    };
}

/** Projects: which, in how many sessions, what was processed, and its share. */
function projectLayout(): ListLayout {
    return {
        labelMin: 8,
        columns: [
            { key: 'label', label: 'Project', opener: 'wrap' },
            { key: 'sessions', label: 'Sessions', numeric: true, width: 6, keep: 2 },
            { key: 'processed', label: 'Processed', numeric: true, width: 10 },
            { key: 'share', label: 'Share', numeric: true, width: 6, keep: 1 },
        ],
    };
}

/**
 * Accounts: which, whose, in how many sessions, what was processed, and its
 * share. Its agent goes last: two agents' Not recorded read alike. Its
 * label is wider, a name, a badge and Name… wrapping beneath it.
 */
function accountLayout(both: boolean): ListLayout {
    return {
        labelMin: 12,
        columns: [
            { key: 'label', label: 'Account', opener: 'inside' },
            ...(both ? [{ key: 'agent', label: 'Agent', width: 7.5, keep: 3 }] : []),
            { key: 'sessions', label: 'Sessions', numeric: true, width: 6, keep: 2 },
            { key: 'processed', label: 'Processed', numeric: true, width: 10 },
            { key: 'share', label: 'Share', numeric: true, width: 6, keep: 1 },
        ],
    };
}

/** The narrowest a label column gets beside the last column to give way, in em: a name's first letters, its title whole. */
const LABEL_FLOOR = 8;

/**
 * Where a list's columns give way, in em of its width: each below what it
 * takes with the columns that stay longer, beside the label at its
 * narrowest; and below what the columns that stay longest take, the one
 * that wraps wraps. A label that may give way goes next, below what those
 * take wrapped beside it at its narrowest; and last, below what they take
 * beside the opener at its narrowest, they give way too, the opener alone
 * left, its rows' details the rest.
 */
function narrowing(layout: ListLayout): { gone: Map<string, number>; wraps: number } {
    const round = (em: number) => Math.round(em * 10) / 10;
    const always = layout.columns.filter(c => c.keep === undefined);
    const stays = always.reduce((sum, c) => sum + (c.width ?? 0), layout.labelMin);
    const gone = new Map<string, number>();
    let needs = stays;
    for (const c of layout.columns.filter(c => c.keep !== undefined && c.key !== 'label').sort((a, b) => (b.keep ?? 0) - (a.keep ?? 0))) {
        needs += c.width ?? 0;
        gone.set(c.key, round(needs));
    }
    if (layout.columns.some(c => c.key === 'label' && c.keep !== undefined)) {
        gone.set('label', round(always.reduce((sum, c) => sum + (c.wraps ?? c.width ?? 0), layout.labelMin)));
    }
    const opener = always.find(c => c.opener !== undefined);
    const rest = always.filter(c => c !== opener);
    const floor = rest.reduce((sum, c) => sum + (c.width ?? 0), opener?.wraps ?? opener?.width ?? LABEL_FLOOR);
    rest.forEach(c => gone.set(c.key, round(floor)));
    return { gone, wraps: round(stays) };
}

/**
 * The container rules for every width at which a column of a list the page
 * can show gives way, or wraps; and, below the one at which the label gives
 * way, the column that wraps takes what the others leave: the table would
 * otherwise share it out among them all.
 */
function narrowCss(): string {
    const gone = new Set<number>();
    const wraps = new Set<number>();
    const widens = new Set<string>();
    for (const layout of [sessionLayout(true), sessionLayout(false), projectLayout(), accountLayout(true), accountLayout(false)]) {
        const narrow = narrowing(layout);
        narrow.gone.forEach(em => gone.add(em));
        if (layout.columns.some(c => c.wraps !== undefined)) {
            wraps.add(narrow.wraps);
            const label = narrow.gone.get('label');
            if (label !== undefined) {
                widens.add(`@container list (width < ${label}em) { table.page col[data-wraps="${narrow.wraps}"] { width: auto !important; } }`);
            }
        }
    }
    return [
        ...[...gone].sort((a, b) => b - a).map(em => `@container list (width < ${em}em) { table.page [data-gone="${em}"] { display: none; } }`),
        ...[...wraps].map(
            em =>
                `@container list (width < ${em}em) { table.page col[data-wraps="${em}"] { width: var(--wrapped) !important; } table.page [data-wraps="${em}"] button.twist { white-space: normal; } }`,
        ),
        // After the rules above, which they win against where both hold.
        ...widens,
    ].join('\n');
}

/**
 * A sortable table, a page of it per `PAGE_ROWS` rows. Each row carries its
 * sort keys, so the page can keep the sort across updates, and each page its
 * own header, which sorts them all. A row with details opens to them, in a
 * band beneath it, from its opener column.
 */
function table(id: string, title: string, layout: ListLayout, rows: TableRow[], initial: string, options: { info?: InfoKey } = {}): string {
    const columns = layout.columns;
    const opens = rows.some(r => r.detail !== undefined);
    const narrow = narrowing(layout);
    // Where it gives way, or wraps, on its column, its header and its cells alike.
    const fit = (c: Column | undefined) =>
        c === undefined ? '' : narrow.gone.has(c.key) ? ` data-gone="${narrow.gone.get(c.key)}"` : c.wraps !== undefined ? ` data-wraps="${narrow.wraps}"` : '';
    const cell = (r: TableRow, c: number, html: string) => {
        const column = columns[c];
        const label = column?.key === 'label' ? ' label' : '';
        if (column?.opener && r.detail) {
            if (column.opener === 'inside') {
                return `<td class="opener${label}"${fit(column)}>${html}</td>`;
            }
            // Named whole, not by a hidden part: a screen reader's name puts a space before one, and a braille display shows it.
            const name = r.detail.name !== undefined ? ` aria-label="${escapeHtml(r.detail.name)}"` : '';
            return `<th scope="row" class="opener${label}"${fit(column)}><button type="button" class="twist" data-detail="${r.detail.id}"${name} aria-expanded="false">${html}</button></th>`;
        }
        return `<td${column?.numeric ? ' class="num"' : label ? ' class="label"' : ''}${fit(column)}>${html}</td>`;
    };
    const head = `<colgroup>${columns
        .map(c => (c.width ? `<col${fit(c)} style="width: ${c.width}em${c.wraps !== undefined ? `; --wrapped: ${c.wraps}em` : ''}">` : `<col${fit(c)}>`))
        .join('')}</colgroup>
        <thead><tr>${columns
            .map(
                c =>
                    // The sort button first: the page reads a header's sort from its first button.
                    `<th${c.numeric ? ' class="num"' : ''}${fit(c)}${c.info ? ` aria-label="${escapeHtml(c.label)}"` : ''} aria-sort="${c.key === initial ? 'descending' : 'none'}">${
                        c.info
                            ? `<span class="th-in"><button type="button" data-sort-key="${c.key}">${escapeHtml(c.label)}</button>${infoButton(c.info, c.label)}</span>`
                            : `<button type="button" data-sort-key="${c.key}">${escapeHtml(c.label)}</button>`
                    }</th>`,
            )
            .join('')}</tr></thead>`;
    const pages = pagesOf(rows).map(
        (page, i) => `<table class="page${opens ? ' opens' : ''}"${i > 0 ? ' inert' : ''}>${head}
        <tbody>${page
            .map(
                r =>
                    `<tr ${Object.entries(r.keys)
                        .map(([k, v]) => `data-k-${k}="${escapeHtml(String(v))}"`)
                        .join(' ')}>${r.cells.map((html, c) => cell(r, c, html)).join('')}</tr>`,
            )
            .join('')}</tbody></table>`,
    );
    // Its sort in its name, as the page says it once it sorts: a narrow panel may hide the column.
    const by = columns.find(c => c.key === initial)?.label ?? initial;
    return `${sectionHead(title, id, rows.length, { collapse: opens, info: options.info })}
        ${strip(id, title, rows.length, pages, ` data-sort="${initial}" data-ascending="false"`, `${title}, sorted by ${by}, descending`)}`;
}

/**
 * A row's details' id: its kind (`s`ession, `a`ccount, `p`roject) and its
 * key, hashed, so that no path, id or label goes into an attribute or a
 * selector, and one pattern checks every id the page sends back. Two
 * agents' sessions of one id are two.
 */
export function detailId(kind: 's' | 'a' | 'p', key: string): string {
    return `d${kind}${createHash('sha256').update(`${kind}\u0000${key}`).digest('hex').slice(0, 12)}`;
}

/** What `detailId` makes, and nothing else: what the panel takes back from the page. */
export const DETAIL_ID = /^d[sap][0-9a-f]{12}$/;

/** The most rows the page keeps open: opening one more closes the one opened first. */
export const MAX_OPEN_DETAILS = 30;

/** The most a Copy in a row's details sends: a path is the longest it copies. */
export const MAX_COPY_CHARS = 4_096;

/**
 * What a band's Copy may send, and the panel copies: one line, no control
 * character, which a terminal it is pasted into could take as Enter. A value
 * that is not gets no Copy, rather than one that says Copied and copies
 * nothing.
 */
export function copyable(text: string): boolean {
    return text.length > 0 && text.length <= MAX_COPY_CHARS && !/\p{Cc}/u.test(text);
}

const sessionDetail = (s: SessionRow) => detailId('s', `${s.provider}\u0000${s.sessionId}`);

/**
 * Why an agent's sessions record no account, as the Accounts table and the
 * account filter say. Claude Code's from what its transcripts hold,
 * measured on 2.1.330 and 2.1.331 for its sessions run from the Claude app,
 * whose transcripts hold no account record; Codex's from its source.
 */
const NOT_RECORDED_REASONS: Record<UsageProvider, string> = {
    'claude-code':
        'sessions whose transcripts record no account, as those Claude Code wrote before it recorded accounts, from version 2.1.318 or so, in November 2026, those run from the Claude app, whose Claude Code records none (as of version 2.1.331), those signed in with an API key or through a cloud provider, and those Claude Code had deleted before this version first read them.',
    codex: 'threads that record no account, as those Codex created before version 0.157, in September 2026, those signed in with an API key or to another model provider, and those it imported from another agent.',
};
export const NOT_RECORDED_WHY: Record<UsageProvider, string> = {
    'claude-code': `Not recorded, of Claude Code: ${NOT_RECORDED_REASONS['claude-code']}`,
    codex: `Not recorded, of Codex: ${NOT_RECORDED_REASONS.codex}`,
};

/**
 * The accounts the range's tokens went through, with what tells each apart:
 * its name, when it was used, and in which projects. Shown once the history
 * has seen an account, and while every account is: one chosen is the whole
 * page.
 */
function accounts(report: UsageReport, view: PanelView): string {
    if (view.account !== ALL_ACCOUNTS || !report.accounts.some(a => a.owner !== null)) {
        return '';
    }
    // Every request counted is in an account's row, or its agent's Not recorded.
    const total = report.totals.processed;
    const agents = new Set(report.accounts.map(a => a.provider));
    const both = agents.size > 1;
    const labels = labelsOf(view);
    const seen = new Map(report.accountsSeen.map(a => [a.key, a]));
    const current = new Set(report.currentAccounts);
    return `
    <section class="panel" data-anchor="accounts">
        ${table(
            'accounts',
            'Accounts',
            accountLayout(both),
            report.accounts.map(a => {
                const label = labels.get(a.key);
                const used = seen.get(a.key);
                const id = detailId('a', a.key);
                return {
                    detail: { id },
                    keys: {
                        label: labelOf(labels, a.key),
                        ...(both ? { agent: AGENT_LABELS[a.provider] } : {}),
                        sessions: a.sessions,
                        processed: a.totals.processed,
                        share: a.totals.processed,
                    },
                    cells: [
                        accountCell(view, id, a, label, used ?? null, current.has(a.key)),
                        ...(both ? [escapeHtml(AGENT_LABELS[a.provider])] : []),
                        a.sessions.toLocaleString('en-US'),
                        processedCell(view, a.totals),
                        total > 0 ? cut(a.totals.processed / total, 1) : '—',
                    ],
                };
            }),
            'processed',
            { info: 'accounts' },
        )}
        ${capNote(report.omitted.accounts, 'accounts')}
    </section>`;
}

/** What an account is, of each agent whose accounts the table holds, and why its sessions that record none do: the Accounts (i)'s words. */
function accountsTip(report: UsageReport): string {
    const agents = new Set(report.accounts.map(a => a.provider));
    const unrecorded = AGENT_ORDER.filter(agent => report.accounts.some(a => a.provider === agent && a.owner === null));
    return [
        agents.has('claude-code') ? CLAUDE_ACCOUNT : '',
        agents.has('codex') ? CODEX_ACCOUNT : '',
        ...unrecorded.map(agent => NOT_RECORDED_WHY[agent]),
    ]
        .filter(Boolean)
        .map(text => `<p>${escapeHtml(text)}</p>`)
        .join('');
}

const CLAUDE_ACCOUNT =
    "A Claude Code account is the Claude account and organization a request was made with, as its session's transcript records it, its subagents' included: a session resumed under another account counts under each for its own requests, and one from before Claude Code recorded accounts under the first it records. Its name is the one Claude Code gave it while this history was kept, or the one you give it.";
const CODEX_ACCOUNT =
    "A Codex account is the ChatGPT user and workspace a thread was created with, as its record says, by id: a subagent's and a fork's are those they were started with. Codex records no other: a thread resumed under another account counts under the one that created it. It records no name either, which only its credentials hold, never opened here: an account is Account 1, 2… by first use, with the plan Codex reported as its newest thread began, until you name it.";

/**
 * An account's cell: its label, the button that opens its details, whether
 * Claude Code is signed in to it now, a button to name it, and, below, a
 * Codex account's plan, when it was used and in which projects, which tell
 * apart an account with no name. Its ids are in its details.
 */
function accountCell(
    view: PanelView,
    id: string,
    row: AccountRow,
    label: AccountLabel | undefined,
    seen: { firstTs: number | null; lastTs: number | null } | null,
    current: boolean,
): string {
    const firstTs = seen?.firstTs ?? null;
    const lastTs = seen?.lastTs ?? null;
    const name = label?.label ?? labelOf(new Map(), row.key);
    const span = firstTs !== null && lastTs !== null ? `${view.formatDate(firstTs)} – ${view.formatDate(lastTs)}` : '';
    // A Codex account's plan is in its label's brackets, and its details.
    const hint = [span, row.projects.join(', ')].filter(Boolean).join(' · ');
    // Its account's id names it in its agent's setting; its key finds the
    // button again after an update, as one account's organizations share
    // the id.
    const verb = label?.named ? 'Rename' : 'Name';
    const button = row.owner
        ? `<button type="button" class="name" data-action="nameAccount" data-agent="${row.provider}" data-account="${escapeHtml(row.owner.accountUuid)}" data-key="${escapeHtml(
              row.key,
          )}" aria-label="${escapeHtml(`${verb} ${name}`)}" title="${verb} this account in this panel">${verb}…</button>`
        : '';
    // Its title the whole name, which a narrow column cuts.
    return `<div class="account-line"><button type="button" class="twist account-name" data-detail="${id}" aria-expanded="false" title="${escapeHtml(name)}">${escapeHtml(name)}</button>${
        current ? '<span class="badge">signed in now</span>' : ''
    }${button}</div><div class="account-hint">${escapeHtml(hint)}</div>`;
}

function projects(report: UsageReport, view: PanelView): string {
    const total = report.totals.processed;
    return `
    <section class="panel" data-anchor="projects">
        ${table(
            'projects',
            'Projects',
            projectLayout(),
            report.projects.map(p => ({
                detail: { id: detailId('p', p.projectKey) },
                keys: { label: p.label, sessions: p.sessions, processed: p.totals.processed, share: p.totals.processed },
                cells: [
                    `<span title="${escapeHtml(p.project.kind === 'root' ? p.project.path : p.project.projectDir)}">${escapeHtml(p.label)}</span>`,
                    p.sessions.toLocaleString('en-US'),
                    processedCell(view, p.totals),
                    total > 0 ? cut(p.totals.processed / total, 1) : '—',
                ],
            })),
            'processed',
        )}
        ${capNote(report.omitted.projects, 'projects')}
    </section>`;
}

function sessions(report: UsageReport, view: PanelView): string {
    // Which agent's each is, once the history holds more than one agent's.
    const agents = view.agent === 'all' && report.agentsSeen.length > 1;
    return `
    <section class="panel" data-anchor="sessions">
        ${table(
            'sessions',
            'Sessions',
            sessionLayout(agents),
            report.sessions.map(s => {
                return {
                    // Its button reads its start; which project it is, to a screen reader tabbing through the list.
                    detail: { id: sessionDetail(s), name: `${s.firstTs !== null ? view.formatTime(s.firstTs) : '—'}, ${s.label}` },
                    keys: {
                        started: s.firstTs ?? 0,
                        ...(agents ? { agent: AGENT_LABELS[s.provider] } : {}),
                        label: s.label,
                        active: s.activeMs,
                        requests: s.totals.coverage.requests,
                        processed: s.totals.processed,
                        compactions: s.compactions.length,
                    },
                    // Its id, accounts, span, models and compactions are in its details.
                    cells: [
                        s.firstTs !== null ? timeOf(view, s.firstTs) : '—',
                        ...(agents ? [escapeHtml(AGENT_LABELS[s.provider])] : []),
                        `<span title="${escapeHtml(s.label)}">${escapeHtml(s.label)}</span>`,
                        formatActive(s.activeMs),
                        s.totals.coverage.requests.toLocaleString('en-US'),
                        processedCell(view, s.totals),
                        String(s.compactions.length),
                    ],
                };
            }),
            'processed',
        )}
        ${capNote(report.omitted.sessions, 'sessions')}
    </section>`;
}

/**
 * Text that may wrap only at its spaces, in HTML: a session's start wraps
 * its time under its day, never within either, where a hyphen before a
 * digit would otherwise end a line.
 */
function unbroken(text: string): string {
    return text
        .split(' ')
        .map(word => `<span class="unbroken">${escapeHtml(word)}</span>`)
        .join(' ');
}

/** A time zone's name, in HTML: it may wrap after each slash, America/ over Los_Angeles, where no browser wraps it by itself. */
function zoneName(zone: string): string {
    return zone.split('/').map(escapeHtml).join('/<wbr>');
}

/** A time as the page writes it, in HTML: its day and its time each whole. */
function timeOf(view: PanelView, epochMs: number): string {
    return unbroken(view.formatTime(epochMs));
}

/** A row's tokens processed, a lower bound marked as the page marks one: its models are in its details. */
function processedCell(view: PanelView, totals: UsageTotals): string {
    return `${mark(view, totals.provenance)}${totals.processed.toLocaleString('en-US')}`;
}

/** An active time as its cell shows it, in HTML: minutes, and hours past 60; under a minute is said so, not rounded to none. */
export function formatActive(ms: number): string {
    if (ms < 60_000) {
        return '&lt; 1 min';
    }
    const minutes = Math.round(ms / 60_000);
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function capNote(omitted: number, what: string): string {
    return omitted > 0
        ? `<p class="truncation">…and ${omitted.toLocaleString('en-US')} smaller ${what}, counted in the totals but not listed.</p>`
        : '';
}

function diagnostics(view: PanelView): string {
    const report = view.report;
    const imported = view.lastImport;
    const counts = (record: Record<string, number>) =>
        Object.entries(record)
            .filter(([, n]) => n > 0)
            .map(([k, n]) => `${escapeHtml(k)} ${n.toLocaleString('en-US')}`)
            .join(', ') || 'none';
    const rows: [string, string][] = [];
    if (report) {
        rows.push([
            'History',
            `${report.history.requests.toLocaleString('en-US')} requests from ${report.history.files.toLocaleString('en-US')} files${
                report.history.start !== null ? `, since ${timeOf(view, report.history.start)}` : ''
            }`,
        ]);
        if (report.history.ahead > 0) {
            const n = report.history.ahead;
            rows.push([
                'Dated ahead',
                `${n.toLocaleString('en-US')} ${n === 1 ? 'request' : 'requests'} dated more than a day after this machine's clock, kept and counted once it reaches ${n === 1 ? 'it' : 'them'}`,
            ]);
        }
        if (report.history.oversizeLines + report.history.malformedLines > 0) {
            rows.push([
                'Lines not read',
                `${report.history.malformedLines.toLocaleString('en-US')} malformed, ${report.history.oversizeLines.toLocaleString('en-US')} too long to read`,
            ]);
        }
    }
    if (imported) {
        rows.push([
            'Last import',
            `${imported.read.toLocaleString('en-US')} of ${imported.files.toLocaleString('en-US')} files read, in ${imported.elapsedMs.toLocaleString('en-US')} ms`,
        ]);
        rows.push(['Skipped files', counts(imported.skipped)]);
        rows.push(['Malformed lines', counts(imported.malformed)]);
        rows.push([
            'Not counted',
            `${imported.synthetic.toLocaleString('en-US')} refused-request placeholders, ${imported.apiErrors.toLocaleString('en-US')} API errors`,
        ]);
        if (imported.symlinkedFolders + imported.unreadableFolders > 0) {
            rows.push([
                'Folders not entered',
                `${imported.symlinkedFolders.toLocaleString('en-US')} symlinked, ${imported.unreadableFolders.toLocaleString('en-US')} unreadable`,
            ]);
        }
    }
    if (view.recoveredFrom) {
        rows.push(['Set aside', escapeHtml(view.recoveredFrom)]);
    }
    // Each agent, read or not: one turned off is turned on from here.
    rows.push([
        'Agents',
        AGENT_ORDER.map(agent =>
            view.agentsOn[agent]
                ? `${escapeHtml(AGENT_LABELS[agent])} read`
                : `${escapeHtml(AGENT_LABELS[agent])} off <button type="button" data-action="turnOn" data-agent="${agent}">Turn On</button>`,
        ).join(' · '),
    ]);
    if (view.agentsOn['claude-code']) {
        rows.push([
            'Account names',
            view.accountFiles.length > 0
                ? `from ${view.accountFiles.map(f => `<span class="path">${escapeHtml(f)}</span>`).join(', ')}`
                : 'no Claude Code configuration file found',
        ]);
    }
    rows.push(['Time zone', zoneName(view.zone)]);
    const claude = view.agentsOn['claude-code']
        ? `<h3>Where Claude Code's records are read from</h3>
        ${rootList(view.roots)}
        <p class="note">Claude Code deletes its records after <code>cleanupPeriodDays</code> (30 by default), so an import catches up only on what is still on disk. Their format is internal to Claude Code, and may change with it.</p>`
        : '';
    const codex = view.agentsOn.codex
        ? `<h3>Where Codex's records are read from</h3>
        ${rootList(view.codexRoots)}
        <p class="note">Codex compresses a session record idle for a week, which is read whole once, and deletes one you delete; an import catches up only on what is still on disk. Their format is internal to Codex, and may change with it.</p>`
        : '';
    return `
    <details class="panel" id="diagnostics">
        <summary><h2>Diagnostics</h2></summary>
        <dl class="facts">${rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v}</dd>`).join('')}</dl>
        ${claude}${codex}
        <p class="actions">
            <button type="button" data-action="copy">Copy Sessions</button>
            <button type="button" data-action="clear">Clear History…</button>
            <button type="button" data-action="showLog">Show Log</button>
        </p>
    </details>`;
}

/**
 * A range with no request in it, saying why: nothing read yet, nothing read
 * of the range yet, or none made in it, by the account chosen or in this
 * workspace. Refused requests are no requests, but a limit reached in the
 * range is listed all the same, and said to be.
 */
function emptyRange(report: UsageReport, view: PanelView): string {
    const limits = report.limitWindows.length > 0;
    const heading = !limits ? 'Nothing in this range' : view.reading ? 'No request read in this range yet' : 'No request in this range';
    const why =
        view.reading && limits
            ? // A range the reading has not reached is not one without requests.
              'No request has been read in this range yet; the usage limits read in it so far are below.'
            : report.coverage.requests === 0
              ? `No ${view.agent === 'all' ? '' : `${AGENT_LABELS[view.agent]} `}requests have been read yet.`
              : view.reading
                ? 'Nothing has been read in this range yet.'
                : view.agent !== 'all' && view.account === ALL_ACCOUNTS
                  ? `No ${AGENT_LABELS[view.agent]} request falls in this range${view.scope === 'workspace' ? ' in a folder of this workspace' : ''}.`
                  : view.account !== ALL_ACCOUNTS
                  ? `${
                        view.account === NOT_RECORDED
                            ? 'No request of a session that records no account'
                            : view.account === CODEX_NOT_RECORDED
                              ? 'No request of a Codex thread that records no account'
                              : `No request made with ${escapeHtml(labelOf(labelsOf(view), view.account))}`
                    } falls in this range${view.scope === 'workspace' ? ' in a folder of this workspace' : ''}.`
                  : view.scope === 'workspace'
                    ? 'No session in this range started in a folder of this workspace.'
                    : 'No requests fall in this range.';
    const reached = limits && !view.reading ? ' Usage limits were reached in it: they are below.' : '';
    return `${banner(view)}<section class="empty-state"><h2>${heading}</h2><p>${why}${reached}</p></section>${limitWindows(report, view)}`;
}

/** What a range is called in a sentence: `today`, `in 7 days`, `since 2026-10-17`. */
function rangePhrase(view: PanelView, report: UsageReport): string {
    return view.range === 'today' ? 'today' : view.range === 'coverage' ? `since ${report.from ?? '—'}` : `in ${RANGE_LABELS[view.range]}`;
}

/**
 * A band's Copy: what it copies goes to the host as the page sent it. Each
 * of a band's copies says what it copies, which also finds it again after
 * an update.
 */
function copyButton(id: string, action: string, what: string, value: string): string {
    if (!copyable(value)) {
        return '';
    }
    return `<button type="button" class="copy" data-band="${id}" data-detail-action="${action}" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(`Copy ${what}`)}">Copy</button>`;
}

/** An id, in the editor's font, with its Copy. */
function idFact(id: string, action: string, what: string, value: string): string {
    return `<span class="id">${escapeHtml(value)}</span>${copyButton(id, action, what, value)}`;
}

/** Where a session or a project began, whole, with its Copy; or why no folder is named. */
function folderFact(id: string, project: ProjectRef): string {
    if (project.kind === 'root') {
        return `<span class="path">${escapeHtml(project.path)}</span>${copyButton(id, 'copy-path', 'folder path', project.path)}`;
    }
    return project.projectDir
        ? `No folder recorded: grouped by Claude Code's project folder <span class="path">${escapeHtml(project.projectDir)}</span>`
        : 'No folder recorded';
}

/** A range's requests: how many, its first and last in the range. */
function requestsFact(view: PanelView, report: UsageReport, t: UsageTotals): string {
    const span = t.coverage.start !== null && t.coverage.newest !== null ? `, ${timeOf(view, t.coverage.start)} to ${timeOf(view, t.coverage.newest)}` : '';
    return `${mark(view, t.provenance)}${t.coverage.requests.toLocaleString('en-US')} ${unbroken(rangePhrase(view, report))}${span}`;
}

/** A row's sessions in the range, counted. */
function sessionsCount(n: number): string {
    return `${n.toLocaleString('en-US')} ${n === 1 ? 'session' : 'sessions'}`;
}

/** A row's tokens processed in the range, as its list's Processed column writes them, which the narrowest panel gives up too. */
function processedFact(view: PanelView, report: UsageReport, t: UsageTotals): [string, string] {
    return ['Processed', `${processedCell(view, t)} ${unbroken(rangePhrase(view, report))}`];
}

/** A row's share of the total, as its list's Share column writes it; none of a total of nothing, as the column writes none. */
function shareFact(view: PanelView, report: UsageReport, t: UsageTotals): [string, string][] {
    const total = report.totals.processed;
    return total > 0 ? [['Share', `${cut(t.processed / total, 1)} of the total processed ${unbroken(rangePhrase(view, report))}`]] : [];
}

/** What a row processed in the range, as the page's own section of it shows the whole: four bars, and what they hold besides. */
function processedSection(t: UsageTotals): string {
    const notes = [
        t.output > 0 && t.thinking > 0 ? `${cutPercent(t.thinking / t.output)} of output was thinking` : '',
        t.cacheWrite5m + t.cacheWrite1h > 0 ? `cache writes ${formatNumber(t.cacheWrite5m)} for 5 minutes, ${formatNumber(t.cacheWrite1h)} for 1 hour` : '',
        t.webSearchRequests > 0 ? `${t.webSearchRequests.toLocaleString('en-US')} web ${t.webSearchRequests === 1 ? 'search' : 'searches'}` : '',
        t.webFetchRequests > 0 ? `${t.webFetchRequests.toLocaleString('en-US')} web ${t.webFetchRequests === 1 ? 'fetch' : 'fetches'}` : '',
        t.provenance === 'partial' ? `≥: ${t.coverage.incompleteRequests.toLocaleString('en-US')} requests did not report every counter` : '',
    ].filter(Boolean);
    return `${categoryBars(t)}${notes.length > 0 ? `<p class="note">${notes.join(' · ')}</p>` : ''}`;
}

/** A row's models, every one of them, as bars of its tokens. */
function modelsSection(view: PanelView, t: UsageTotals, models: readonly ModelRow[]): string {
    return rankedBars(
        models.map(m => ({ label: modelName(view, m.model, m.variant), tokens: m.totals.processed, share: share0(m.totals, t) })),
        cutPercent,
    );
}

/** The most compactions a session's details list; the rest are counted. */
const MAX_BAND_COMPACTIONS = 10;
/** The most of a project's sessions its details list, the largest; the rest are counted. */
const MAX_BAND_SESSIONS = 5;

/** A band: facts, as Diagnostics lists them, then sections side by side as the width allows, each heading's words whole, then its actions. */
function band(name: string, facts: [string, string][], sections: [string, string][], actions = ''): string {
    return `<div class="band" role="group" aria-label="${escapeHtml(`${name}: details`)}"><dl class="facts">${facts
        .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v}</dd>`)
        .join('')}</dl>${
        sections.length > 0 ? `<div class="band-sections">${sections.map(([heading, html]) => `<section><h3>${unbroken(heading)}</h3>${html}</section>`).join('')}</div>` : ''
    }${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
}

/** A session's details: its id, folder, requests, tokens processed, accounts, what it processed, its models and its compactions. */
function sessionBand(report: UsageReport, view: PanelView, s: SessionRow, labels: Map<string, AccountLabel>): string {
    const id = sessionDetail(s);
    const t = s.totals;
    const started = s.firstTs !== null && t.coverage.start !== null && s.firstTs < t.coverage.start ? `, started ${timeOf(view, s.firstTs)}` : '';
    const facts: [string, string][] = [
        ['Session', `${escapeHtml(AGENT_LABELS[s.provider])} · ${idFact(id, 'copy-session', 'session ID', s.sessionId)}`],
        ['Folder', folderFact(id, s.project)],
        // Its active time whole, as its list's cell is: a number never ends a line its unit begins.
        ['Requests', `${requestsFact(view, report, t)}${started} · active <span class="unbroken">${formatActive(s.activeMs)}</span>${infoButton('active', 'Active', id)}`],
        processedFact(view, report, t),
    ];
    if (hasAccounts(report) && s.accounts.length > 0) {
        const used = s.accounts.map((key, i) => `${escapeHtml(labelOf(labels, key))} from ${timeOf(view, s.accountsSince[i] ?? 0)}`).join(', then ');
        facts.push([s.accounts.length + s.moreAccounts > 1 ? 'Accounts' : 'Account', `${used}${s.moreAccounts > 0 ? `, and ${s.moreAccounts.toLocaleString('en-US')} more` : ''}`]);
    }
    const sections: [string, string][] = [
        [`Processed ${rangePhrase(view, report)}`, processedSection(t)],
        ['Models', modelsSection(view, t, s.models)],
    ];
    if (s.compactions.length > 0) {
        const shown = s.compactions.slice(0, MAX_BAND_COMPACTIONS);
        const more = s.compactions.length - shown.length;
        // The sizes the records give, and what started each: Codex's give neither.
        const items = shown.map(c => {
            const size = c.preTokens !== null || c.postTokens !== null ? `${c.preTokens?.toLocaleString('en-US') ?? '?'} → ${c.postTokens?.toLocaleString('en-US') ?? '?'}` : 'no size recorded';
            return `<li><span>${timeOf(view, c.timestamp)}${c.trigger ? ` · ${escapeHtml(c.trigger)}` : ''}</span><span class="reason">${size}</span></li>`;
        });
        sections.push([
            `Compactions ${rangePhrase(view, report)}`,
            `<ul class="plain-list">${items.join('')}</ul>${more > 0 ? `<p class="truncation">…and ${more.toLocaleString('en-US')} more.</p>` : ''}`,
        ]);
    }
    return band(`Session ${s.firstTs !== null ? view.formatTime(s.firstTs) : '—'}, ${s.label}`, facts, sections);
}

/**
 * An account's details: its agent, where its list names agents, its ids,
 * number and names, when it was used, its other organizations or
 * workspaces, its requests, sessions, tokens processed and share in the
 * range, what it processed, its models, projects and usage limits; and, where the page
 * offers the account filter, the button that shows it alone. The sessions
 * that record none say why instead. Every column of its row is here, as a
 * narrow panel gives some up.
 */
function accountBand(report: UsageReport, view: PanelView, a: AccountRow, labels: Map<string, AccountLabel>): string {
    const id = detailId('a', a.key);
    const seen = report.accountsSeen.find(x => x.key === a.key);
    const label = labels.get(a.key);
    const name = labelOf(labels, a.key);
    const codex = a.provider === 'codex';
    // Whose it is, where its list says so: two agents' accounts listed.
    const facts: [string, string][] = new Set(report.accounts.map(x => x.provider)).size > 1 ? [['Agent', escapeHtml(AGENT_LABELS[a.provider])]] : [];
    if (!a.owner) {
        const why = NOT_RECORDED_REASONS[a.provider];
        facts.push(['Why no account', escapeHtml(`${why.charAt(0).toUpperCase()}${why.slice(1)}`)]);
    } else {
        const of = codex ? 'workspace' : 'organization';
        const number =
            seen?.ordinal != null
                ? `Account ${seen.ordinal}${seen.organizations > 1 && seen.organizationOrdinal !== null ? `, ${of} ${seen.organizationOrdinal} of ${seen.organizations}` : ''}`
                : 'Not numbered yet: once the history is read whole';
        if (codex) {
            facts.push(['ChatGPT user', idFact(id, 'copy-account', 'user ID', a.owner.accountUuid)]);
            facts.push(['Workspace', a.owner.organizationUuid ? idFact(id, 'copy-organization', 'workspace ID', a.owner.organizationUuid) : 'None named']);
            if (seen?.plan) {
                facts.push(['Plan', `${escapeHtml(planName(seen.plan))}, as Codex reported it as its newest thread began`]);
            }
        } else {
            const organization = report.accountNames.find(n => accountKey(n) === a.key)?.organizationName ?? null;
            facts.push(['Account', idFact(id, 'copy-account', 'account ID', a.owner.accountUuid)]);
            facts.push([
                'Organization',
                a.owner.organizationUuid
                    ? `${organization !== null ? `${escapeHtml(organization)} · ` : ''}${idFact(id, 'copy-organization', 'organization ID', a.owner.organizationUuid)}`
                    : 'No organization',
            ]);
            if (label?.named && label.claudeName) {
                facts.push(['Claude Code calls it', escapeHtml(label.claudeName)]);
            }
            if (report.currentAccounts.includes(a.key)) {
                facts.push(['Signed in', 'Claude Code is signed in to it now']);
            }
        }
        facts.push(['Number', number]);
        const others = report.accountsSeen.filter(x => x.key !== a.key && keyAgent(x.key) === keyAgent(a.key) && x.owner?.accountUuid === a.owner?.accountUuid);
        if (others.length > 0) {
            facts.push([codex ? 'Other workspaces' : 'Other organizations', others.map(o => escapeHtml(labelOf(labels, o.key))).join(', ')]);
        }
    }
    if (seen?.firstTs != null && seen.lastTs != null) {
        facts.push(['Used', `${timeOf(view, seen.firstTs)} to ${timeOf(view, seen.lastTs)}, over the whole history`]);
    }
    facts.push(['Requests', `${requestsFact(view, report, a.totals)} · ${sessionsCount(a.sessions)}`], processedFact(view, report, a.totals), ...shareFact(view, report, a.totals));
    const sections: [string, string][] = [
        [`Processed ${rangePhrase(view, report)}`, processedSection(a.totals)],
        ['Models', modelsSection(view, a.totals, a.models)],
    ];
    if (a.projectTotals.length > 0) {
        sections.push(['Projects', rankedBars(a.projectTotals.map(p => ({ label: p.label, tokens: p.processed, share: a.totals.processed > 0 ? p.processed / a.totals.processed : 0 })), cutPercent)]);
    }
    const limits = report.limitWindows.filter(w => w.account === a.key);
    if (limits.length > 0) {
        sections.push([
            `Usage limits reached ${rangePhrase(view, report)}`,
            `<ul class="plain-list">${[...limits]
                .reverse()
                .map(
                    w =>
                        `<li><span>${escapeHtml(w.limitType.replace(/_/g, ' '))} limit, ${w.hits.toLocaleString('en-US')} ${w.hits === 1 ? 'request' : 'requests'} refused from ${timeOf(
                            view,
                            w.firstTs,
                        )}</span><span class="reason">${w.resetsAt !== null ? `reset ${timeOf(view, w.resetsAt * 1000)}` : ''}</span></li>`,
                )
                .join('')}</ul>`,
        ]);
    }
    // Only where the page offers the account filter, whose choice it makes.
    const showOnly =
        accountFilter(view) !== null
            ? `<button type="button" class="show-only" data-band="${id}" data-detail-action="show-only" data-key="${escapeHtml(a.key)}">${
                  a.owner ? 'Show Only This Account' : 'Show Only These Sessions'
              }</button>`
            : '';
    return band(a.owner ? `Account ${name}` : `Not recorded, ${AGENT_LABELS[a.provider]}`, facts, sections, showOnly);
}

/** A project's details: its folder, requests, sessions, tokens processed and share, agents and accounts, what it processed, its models and its largest sessions listed. */
function projectBand(report: UsageReport, view: PanelView, p: ProjectRow, labels: Map<string, AccountLabel>): string {
    const id = detailId('p', p.projectKey);
    const t = p.totals;
    const facts: [string, string][] = [
        ['Folder', folderFact(id, p.project)],
        ['Requests', `${requestsFact(view, report, t)} · ${sessionsCount(p.sessions)}`],
        processedFact(view, report, t),
        ...shareFact(view, report, t),
    ];
    if (p.agents.length > 1) {
        facts.push(['Agents', p.agents.map(g => `${escapeHtml(AGENT_LABELS[g.provider])} ${formatNumber(g.processed)} ${cutPercent(t.processed > 0 ? g.processed / t.processed : 0)}`).join(' · ')]);
    }
    if (hasAccounts(report) && p.accounts.length > 0) {
        facts.push([
            p.accounts.length + p.moreAccounts > 1 ? 'Accounts' : 'Account',
            `${p.accounts.map(a => `${escapeHtml(labelOf(labels, a.key))} ${formatNumber(a.processed)}`).join(' · ')}${
                p.moreAccounts > 0 ? `, and ${p.moreAccounts.toLocaleString('en-US')} more` : ''
            }`,
        ]);
    }
    const agents = view.agent === 'all' && report.agentsSeen.length > 1;
    const own = report.sessions.filter(s => s.projectKey === p.projectKey);
    const largest = own.slice(0, MAX_BAND_SESSIONS);
    const more = p.sessions - largest.length;
    const sections: [string, string][] = [
        [`Processed ${rangePhrase(view, report)}`, processedSection(t)],
        ['Models', modelsSection(view, t, p.models)],
        [
            'Largest sessions',
            `<ul class="plain-list">${largest
                .map(
                    s =>
                        `<li><span>${s.firstTs !== null ? timeOf(view, s.firstTs) : '—'}${agents ? ` · ${escapeHtml(AGENT_LABELS[s.provider])}` : ''}</span><span class="reason">${processedCell(view, s.totals)}</span></li>`,
                )
                .join('')}</ul>${
                more > 0
                    ? `<p class="truncation">…and ${more.toLocaleString('en-US')} more${own.length < p.sessions && report.omitted.sessions > 0 ? ', not all of them listed in Sessions' : ' in Sessions'}.</p>`
                    : ''
            }`,
        ],
    ];
    return band(`Project ${p.label}`, facts, sections);
}

/**
 * The details of the rows `ids` names, by id: those the report holds,
 * rendered here as every fragment is. An id no row has is passed over, as
 * one a sort or a range left behind.
 */
export function renderDetails(view: PanelView, ids: readonly string[] = view.open): Record<string, string> {
    const report = view.report;
    const details: Record<string, string> = {};
    if (!report || ids.length === 0) {
        return details;
    }
    const wanted = new Set(ids);
    const labels = labelsOf(view);
    for (const s of report.sessions) {
        const id = sessionDetail(s);
        if (wanted.has(id)) {
            details[id] = sessionBand(report, view, s, labels);
        }
    }
    for (const p of report.projects) {
        const id = detailId('p', p.projectKey);
        if (wanted.has(id)) {
            details[id] = projectBand(report, view, p, labels);
        }
    }
    for (const a of report.accounts) {
        const id = detailId('a', a.key);
        if (wanted.has(id)) {
            details[id] = accountBand(report, view, a, labels);
        }
    }
    return details;
}

/**
 * What each (i) says: one tip a term, in #tips-slot, outside every region
 * an update writes, so that a tip open stays open through updates. Text
 * only: a tip never holds a control.
 */
export function tipsOf(view: PanelView): string {
    const report = view.report;
    const limits = report && limitsWhose(report, view) ? 'Each for its whole account' : 'For the whole account';
    // The account filter's Not recorded, of the agent whose it is.
    const chosen: UsageProvider = keyAgent(view.account);
    return [
        infoTip(
            'processed',
            "<p><b>Processed</b> is everything a request sent or received: input, cache writes, cache reads and output.</p><p>Cache reads are the conversation each request sends again, which the cache serves: most of the total, as one prompt that makes dozens of model calls on a large context processes tens of millions.</p><p>A total marked ≥ is a lower bound: a request did not report every counter, or the records are still being read.</p>",
        ),
        infoTip('limits', `<p>${limits}, whichever project hit them, newest first.</p>`),
        infoTip('accounts', report ? accountsTip(report) : ''),
        infoTip(
            'active',
            `<p><b>Active</b> is a session's time between requests in this range, its subagents' included, leaving out every pause of over ${
                ACTIVE_PAUSE_MS / 60_000
            } minutes: the agent and its tools at work, and your replies within that.</p>`,
        ),
        infoTip('not-recorded', `<p>${escapeHtml(NOT_RECORDED_WHY[chosen])}</p>`),
    ].join('');
}

/** The fragments for one post. */
export function renderFragments(view: PanelView): PanelFragments {
    const empty = emptyState(view);
    const report = view.report;
    const body =
        empty ??
        (report
            ? report.totals.coverage.requests === 0
                ? emptyRange(report, view)
                : `${banner(view)}${overview(report, view)}${accounts(report, view)}${projects(report, view)}${sessions(report, view)}`
            : `${banner(view)}<p class="muted">Reading the agents' records…</p>`);
    const choices = empty ? null : choicesOf(view);
    return {
        controls: choices ? controls(choices) : '',
        choices,
        status: empty ? '' : status(view),
        body,
        diagnostics: empty && view.status === 'off' ? '' : diagnostics(view),
        csv: csvRows(view),
        copy: copyRows(view),
        details: empty ? {} : renderDetails(view),
        tips: empty ? '' : tipsOf(view),
    };
}

function csvRows(view: PanelView): PanelFragments['csv'] {
    const report = view.report;
    const header = [
        'agent',
        'date',
        'model',
        'variant',
        'speed',
        'inference_geo',
        'prompt_size',
        'requests',
        'input_tokens',
        'cache_creation_input_tokens',
        'cache_creation_5m',
        'cache_creation_1h',
        'cache_read_input_tokens',
        'output_tokens',
        'thinking_tokens',
        'web_search_requests',
        'web_fetch_requests',
        'complete',
    ];
    const rows = (report?.dayModels ?? []).map(r => [
        r.provider,
        r.date,
        r.model === UNRECORDED_MODEL ? '' : r.model,
        r.variant ?? '',
        r.speed ?? '',
        r.inferenceGeo ?? '',
        r.promptSize ?? '',
        String(r.totals.coverage.requests),
        String(r.totals.input),
        String(r.totals.cacheCreation),
        String(r.totals.cacheWrite5m),
        String(r.totals.cacheWrite1h),
        String(r.totals.cacheRead),
        String(r.totals.output),
        String(r.totals.thinking),
        String(r.totals.webSearchRequests),
        String(r.totals.webFetchRequests),
        r.totals.provenance === 'partial' ? 'no' : 'yes',
    ]);
    const notes = [
        ...exportNotes(view),
        // What a hand-made cost calculation needs to know of the columns.
        'speed and inference_geo are as each request recorded them, empty where it named none: fast, and us, are billed higher',
        "model is empty where a response's records named none, as Codex's before 0.35 did not",
        "prompt_size is each request's input, cache writes and cache reads together, over 100,000 or 200,000 tokens or not: Claude Haiku 5.5 prices a request over 100,000 higher",
        'thinking_tokens are part of output_tokens; cache_creation_5m and cache_creation_1h split cache_creation_input_tokens where the requests recorded the split',
        "agent is claude-code or codex; Codex's input_tokens are what is left of its input once its cached and cache-written tokens are taken out, as the API's are, and its reasoning tokens are thinking_tokens",
    ];
    if (report && report.omitted.dayModels > 0) {
        notes.push(`${report.omitted.dayModels} older day-and-model rows are counted in the totals but not listed`);
    }
    return { header, rows, notes };
}

function copyRows(view: PanelView): PanelFragments['copy'] {
    const report = view.report;
    const labels = labelsOf(view);
    const rows = (report?.sessions ?? []).map(s => [
        s.provider,
        s.firstTs !== null ? view.formatTime(s.firstTs) : '',
        s.label,
        s.sessionId,
        String(s.totals.coverage.requests),
        String(s.totals.processed),
        String(Math.round(s.activeMs / 60_000)),
        [...s.accounts.map(key => labelOf(labels, key)), ...(s.moreAccounts > 0 ? [`and ${s.moreAccounts.toLocaleString('en-US')} more`] : [])].join('; '),
    ]);
    const notes = exportNotes(view);
    notes.push(`active_minutes is the time between a session's requests in the range, pauses of over ${ACTIVE_PAUSE_MS / 60_000} minutes left out`);
    if (report && report.omitted.sessions > 0) {
        notes.push(`${report.omitted.sessions} smaller sessions are counted in the totals but not listed`);
    }
    notes.push(
        "account is the account a session's requests were made with, as the panel names it, those of several separated by semicolons, the first used first: a Claude Code session resumed under another account, or a Codex session whose threads were created with two; Not recorded where its records name none",
    );
    return { header: ['agent', 'started', 'project', 'session', 'requests', 'processed', 'active_minutes', 'account'], rows, notes };
}

/** The `# key: value` lines every export opens with. */
function exportNotes(view: PanelView): string[] {
    const report = view.report;
    return [
        `extension: LLM Tokenizer ${view.extensionVersion}`,
        `time zone: ${view.zone}`,
        `range: ${report?.from ?? ''} to ${report?.to ?? ''}${view.scope === 'workspace' ? ', this workspace' : ''}${view.agent === 'all' ? '' : `, ${AGENT_LABELS[view.agent]} only`}${accountNote(view)}`,
        "each request is one model response: Claude Code's record with the largest output per message.id, and Codex's by its response id, or by the running total it moved",
        `history since: ${report?.coverage.start !== null && report?.coverage.start !== undefined ? new Date(report.coverage.start).toISOString() : ''}`,
    ];
}

/**
 * The account an export holds, when one is chosen, for its range note. A
 * label is another program's text, an organization's name its admin's. In
 * the CSV, a note line stays one comment, never quoted, so that a reader
 * that skips lines starting with `#` still does: a comma or a semicolon in
 * the label, which a spreadsheet splits cells at, as it is set to, would
 * start a cell, a formula perhaps, so each is written as a space. What
 * follows a fixed comma of the note then starts with a word of it.
 */
function accountNote(view: PanelView): string {
    if (view.account === ALL_ACCOUNTS) {
        return '';
    }
    // With every agent's on the page, whose too, as the file's name says:
    // each agent numbers its own; with one, the range's note says it.
    const every = view.agent === 'all';
    if (view.account === NOT_RECORDED) {
        return `, the ${every ? 'Claude Code sessions' : 'sessions'} that record no account`;
    }
    if (view.account === CODEX_NOT_RECORDED) {
        return `, the ${every ? 'Codex threads' : 'threads'} that record no account`;
    }
    const agent = every ? `${AGENT_LABELS[keyAgent(view.account)]} ` : '';
    return `, ${agent}account ${labelOf(labelsOf(view), view.account)
        .replace(/[,;]/g, ' ')
        .replace(/\s+/g, ' ')}`;
}

/** How long the account filter's value must stay put before it is sent. */
export const ACCOUNT_SETTLE_MS = 250;

/** The page: rendered once; everything in it after that arrives as fragments. */
export function renderUsagePage(nonce: string, csp: string, first: PanelFragments): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Agent Usage</title>
<style>
${THEME_TOKENS_CSS}
* { box-sizing: border-box; }
/* The window's scrollbar, where it takes room, keeps its room as the page grows or shrinks past the window: the lists' width, which a band's height changes, never moves with it. */
html { scrollbar-gutter: stable; }
body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--ink);
    background: var(--surface);
    margin: 0;
    padding: 20px 28px 48px;
    line-height: 1.5;
}
.wrap { max-width: 960px; margin: 0 auto; }
#controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 18px; }
/* Two regions, updated apart, laid out as one row. */
#choices, #status { display: contents; }
/* Wrapped in a narrow panel, each line of a group starts at its edge, a line apart from the next. */
.segmented { display: inline-flex; flex-wrap: wrap; row-gap: 4px; max-width: 100%; padding-left: 1px; }
button {
    padding: 3px 10px;
    color: var(--vscode-button-secondaryForeground, var(--ink));
    background: var(--vscode-button-secondaryBackground, transparent);
    border: 1px solid var(--hairline);
    border-radius: 3px;
    cursor: pointer;
    font: inherit;
}
.segmented button { border-radius: 0; margin-left: -1px; white-space: nowrap; }
/* A group's ends rounded, and, wrapped in a narrow panel, each line's ends, which the page's script marks: no selector finds them. */
.segmented button:first-child, .segmented button.line-start { border-top-left-radius: 3px; border-bottom-left-radius: 3px; }
.segmented button:last-child, .segmented button.line-end { border-top-right-radius: 3px; border-bottom-right-radius: 3px; }
button[aria-pressed="true"], button.primary {
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
}
button[aria-disabled="true"] { opacity: 0.6; cursor: default; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
/* A group's focused button rings itself over its neighbours, the page's own colour between: on a pressed one, filled with the ring's colour, that is what shows. */
.segmented button:focus-visible { z-index: 1; box-shadow: 0 0 0 2px var(--surface); }
.muted, .note, .reason { color: var(--ink-muted); }
.note { font-size: 0.9em; margin: 10px 0 0; }
.hero-value { font-size: 48px; font-weight: 600; line-height: 1.05; letter-spacing: -0.02em; }
.hero-meta { color: var(--ink-muted); margin-top: 4px; }
.banner {
    margin: 0 0 14px;
    padding: 8px 12px;
    border-radius: 4px;
    border-left: 3px solid var(--warning);
    background: color-mix(in srgb, var(--warning) 12%, transparent);
}
.banner.reading {
    border-left-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.panel { margin-top: 26px; padding-top: 18px; border-top: 1px solid var(--hairline); }
.panel h2, .empty-state h2 {
    font-size: 0.8em;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: var(--ink-muted);
    margin: 0 0 12px;
}
details.panel > summary { cursor: pointer; }
details.panel > summary h2 { display: inline; }
.panel h3 { font-size: 0.9em; margin: 16px 0 6px; }
${RANKED_BARS_CSS}
.columns { display: flex; align-items: flex-end; gap: 2px; height: 110px; }
.column { flex: 1; height: 100%; display: flex; align-items: flex-end; }
.column-bar { width: 100%; background: var(--accent); border-radius: 2px 2px 0 0; min-height: 1px; }
.columns-axis { display: flex; justify-content: space-between; color: var(--ink-muted); font-size: 0.85em; }
table { width: 100%; border-collapse: collapse; }
thead th {
    text-align: left;
    font-weight: 600;
    font-size: 0.8em;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-muted);
    padding: 4px 8px;
    border-bottom: 1px solid var(--hairline);
}
thead th.num, td.num { text-align: right; }
thead th button { font: inherit; color: inherit; text-transform: inherit; letter-spacing: inherit; background: none; border: 0; padding: 0; }
tbody td { padding: 3px 8px; font-variant-numeric: tabular-nums; }
tbody tr:hover { background: var(--vscode-list-hoverBackground); }
/* Columns are as wide on every page, each as its header and its widest
   value, the label taking the rest. No word or figure is broken across
   lines: in a narrow panel a name is cut, its title whole, and the columns
   a list can do without give way, the least needed first, their values in
   each row's details. */
table.page th button, table.page td.num, .unbroken { white-space: nowrap; }
table.page th button { max-width: 100%; }
table.page :is(td, th).label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${narrowCss()}
/* A list's pager and Collapse All beside its heading, or beneath it at the right where the panel is too narrow, each whole. */
.section-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px 12px; margin: 0 0 12px; }
.section-head > .pager, .head-tools { margin-left: auto; }
.collapse-all { white-space: nowrap; }
/* The pager's range in one cell with its widest, unseen, which sizes it. */
.pager .range { display: inline-grid; }
.pager .range > * { grid-area: 1 / 1; align-self: center; text-align: center; }
.pager .range .widest { visibility: hidden; }
select.account-filter {
    min-width: 0;
    max-width: min(22em, 100%);
    text-overflow: ellipsis;
    padding: 2px 6px;
    font: inherit;
    color: var(--vscode-dropdown-foreground, var(--ink));
    background: var(--vscode-dropdown-background, var(--surface));
    border: 1px solid var(--vscode-dropdown-border, var(--hairline));
    border-radius: 3px;
}
select.account-filter:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
/* An account's name, and what tells it apart below it: each line cut, its title whole. */
.account-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; }
.account-name { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.account-line .badge { flex: none; color: var(--ink-muted); font-size: 0.85em; }
.account-line button.name { flex: none; margin-left: auto; padding: 0 6px; font-size: 0.85em; }
.account-hint { overflow: hidden; text-overflow: ellipsis; color: var(--ink-muted); font-size: 0.85em; }
.section-head h2 { margin: 0; }
.pager { display: inline-flex; align-items: center; gap: 8px; color: var(--ink-muted); font-size: 0.9em; font-variant-numeric: tabular-nums; }
.pager button { padding: 0 9px; }
/* Pages snap: a swipe comes to rest on a page's edge, the next one, or past
   it if long or fast, and the pager follows wherever it rests. */
.pages {
    container: list / inline-size;
    display: flex;
    align-items: flex-start;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
}
.pages::-webkit-scrollbar { display: none; }
.pages > .page { flex: 0 0 100%; min-width: 0; scroll-snap-align: start; scroll-snap-stop: always; }
table.page { table-layout: fixed; }
.truncation { color: var(--ink-muted); font-size: 0.9em; font-style: italic; margin: 10px 0 0; }
.plain-list { list-style: none; padding: 0; margin: 8px 0 0; }
.plain-list li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 16px; padding: 2px 0; }
.plain-list li > :last-child { margin-left: auto; }
.path { overflow-wrap: anywhere; }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 8px 0 0; }
.facts dt { color: var(--ink-muted); }
.facts dd { margin: 0; }
/* A word wider than its line, an address, a file's name or a host's, breaks where it must; a date or a time, in its spans, never does. */
.band .facts dd, #diagnostics .facts dd, .plain-list li > :first-child, .banner, .empty-state p, #status .muted { min-width: 0; overflow-wrap: anywhere; }
/* Diagnostics' facts each beneath its name where the panel is narrow, as a band's are. */
#diagnostics { container-type: inline-size; }
@container (max-width: 460px) {
    #diagnostics .facts { grid-template-columns: minmax(0, 1fr); }
    #diagnostics .facts dd { margin-bottom: 4px; }
}
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
.empty-state ul { padding-left: 18px; }
details.reads { margin: 8px 0 0; }
details.reads > summary { cursor: pointer; color: var(--vscode-textLink-foreground, var(--accent)); }
details.reads > summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
${INFO_TIP_CSS}
/* Where the page puts its (i)s: beside a heading, after a header's sort button, beside the account filter. */
.head-title { display: inline-flex; align-items: center; gap: 2px; min-width: 0; }
/* Wrapped under its sort button in a narrow column, the (i) keeps 4 px from it too: a 24 px circle on it clears that target (WCAG 2.5.8). */
.th-in { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; max-width: 100%; }
thead th.num .th-in { justify-content: flex-end; }
.hero-meta .info { margin: -3px 0 -3px 2px; }
.select-info[hidden] { display: none; }
/* A row that opens: its first cell the button, a triangle drawn here, as
   Diagnostics' marker is; the whole row clicks; the open row marked as
   VS Code marks a list's selection, its band beneath it as a peek view is. */
tbody th { font-weight: 400; text-align: left; padding: 3px 8px; }
button.twist {
    position: relative;
    max-width: 100%;
    padding: 0 0 0 16px;
    font: inherit;
    color: inherit;
    text-align: left;
    background: none;
    border: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
button.twist::before {
    content: '';
    position: absolute;
    left: 3px;
    top: 50%;
    margin-top: -4px;
    border-style: solid;
    border-width: 4px 0 4px 6px;
    border-color: transparent transparent transparent var(--vscode-icon-foreground, var(--ink-muted));
}
button.twist[aria-expanded="true"]::before { transform: rotate(90deg); }
button.twist:focus-visible { outline: none; }
.account-line button.twist { flex: 0 1 auto; min-width: 0; }
table.opens thead th:first-child { padding-left: 24px; }
table.opens tbody tr:not(.detail) { cursor: pointer; }
tr.open > * { background: var(--vscode-list-inactiveSelectionBackground); }
tr.open > :first-child { box-shadow: inset 2px 0 0 var(--vscode-peekView-border, var(--accent)); }
/* The focused row's ring, on the row: its last cell may be one a narrow panel hides. */
table.opens tr:has(button.twist:focus-visible) { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
tbody tr.detail:hover { background: none; }
tr.detail > td { padding: 0 0 10px; cursor: auto; white-space: normal; }
/* Rows on a page not in view keep their bands, unshown: the strip is as tall as the page in view. */
table.page[inert] tr.detail { display: none; }
.band {
    padding: 12px 16px 14px 20px;
    background: color-mix(in srgb, var(--vscode-list-inactiveSelectionBackground) 42%, var(--surface));
    box-shadow: inset 2px 0 0 var(--vscode-peekView-border, var(--accent));
    container-type: inline-size;
    overflow-wrap: normal;
}
.band h3 { font-size: 0.75em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.07em; color: var(--ink-muted); margin: 0 0 6px; }
.band .facts { margin: 0; }
.band-sections { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 28px; margin-top: 12px; }
.band .chart .row { grid-template-columns: minmax(0, 9em) minmax(24px, 1fr) auto auto; gap: 8px; min-height: 20px; }
.band .row-bar { height: 8px; }
.band .id, .band .path { font-family: var(--vscode-editor-font-family); overflow-wrap: anywhere; }
.band .id { padding: 0 4px; border-radius: 3px; background: var(--vscode-textCodeBlock-background); }
.band button.copy, .collapse-all { padding: 0 6px; font-size: 0.85em; }
.band button.copy { margin-left: 6px; }
.band .actions { margin-top: 12px; }
.head-tools { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px 10px; }
@container (max-width: 700px) {
    .band-sections { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 460px) {
    .band { padding: 10px 10px 12px 12px; }
    .band-sections, .band .facts { grid-template-columns: minmax(0, 1fr); }
    .band .facts dd { margin-bottom: 4px; }
}
/* High Contrast, dark and light: outlines, no fills. A pressed button
   showed no other mark there. */
body.vscode-high-contrast tr.open > *, body.vscode-high-contrast .band { background: none; box-shadow: none; }
/* An open row dotted, as VS Code's lists mark a selection there: the focus ring, solid, stays its own. */
body.vscode-high-contrast tr.open { outline: 1px dotted var(--vscode-contrastActiveBorder); outline-offset: -1px; }
/* Hovered, dashed, but never over a focused row's ring, which forced colours draw as an outline too. */
body.vscode-high-contrast table.opens tbody tr:not(.detail):not(.open):not(:has(button.twist:focus-visible)):hover { outline: 1px dashed var(--vscode-contrastActiveBorder); outline-offset: -1px; }
body.vscode-high-contrast .band { border: 1px solid var(--vscode-contrastBorder); }
body.vscode-high-contrast button[aria-pressed="true"] { outline: 1px solid var(--vscode-contrastActiveBorder); outline-offset: -1px; }
/* Drawn above the button after it, whose border it shares: its outline whole. */
body.vscode-high-contrast .segmented button[aria-pressed="true"] { position: relative; }
/* Focused, ringed as any button is, its pressed mark kept inside the ring. */
body.vscode-high-contrast button[aria-pressed="true"]:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 2px;
    box-shadow: 0 0 0 2px var(--surface), inset 0 0 0 1px var(--vscode-contrastActiveBorder);
}
/* Forced colours drop the shadows that mark a focused row, and fill a border's clear sides: a ring of their own, and the triangle drawn with the text's colour. */
@media (forced-colors: active) {
    tr.open { outline: 1px dotted Highlight; outline-offset: -1px; }
    table.opens tr:has(button.twist:focus-visible) { outline: 2px solid Highlight; outline-offset: -2px; }
    button.twist::before { forced-color-adjust: none; border-color: transparent transparent transparent ButtonText; }
    .band { border: 1px solid CanvasText; }
    /* The range, agent or scope chosen, which forced colours paint as any other button: underlined. */
    button[aria-pressed="true"] { text-decoration: underline 2px; text-underline-offset: 3px; }
}
</style>
</head>
<body>
<div class="wrap">
<div id="controls"><div id="choices">${first.controls}</div><div id="status">${first.status}</div></div>
<main id="body">${first.body}</main>
<div id="diagnostics-slot">${first.diagnostics}</div>
<div id="live" class="sr-only" aria-live="polite"></div>
</div>
<div id="floor"></div>
<div id="tips-slot">${first.tips}</div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const ACCOUNT_SETTLE_MS = ${ACCOUNT_SETTLE_MS};
    let exports = ${embed({ csv: first.csv, copy: first.copy })};
    // What the page was at when it was hidden: the panel is not kept alive
    // meanwhile, and comes back from its HTML, but the editor keeps this.
    const saved = (function () {
        const state = vscode.getState();
        return state && typeof state === 'object' ? state : {};
    })();
    const plain = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    const sorts = plain(saved.sorts);
    // The page each list's strip is at, by its id: kept across updates, as sorts are.
    const at = plain(saved.at);
    // The rows whose details are open, by id, the one opened first first, as
    // sorts are kept; and what each holds, as the host last rendered it.
    const ID = /^d[sap][0-9a-f]{12}$/;
    const MAX_OPEN = ${MAX_OPEN_DETAILS};
    let opened = Array.isArray(saved.opened) ? Array.from(new Set(saved.opened.filter(id => typeof id === 'string' && ID.test(id)))).slice(-MAX_OPEN) : [];
    const contents = Object.assign(Object.create(null), ${embed(first.details)});
    // What each band's cell was last given: written again only when it changes.
    const written = new WeakMap();
    const PLACEHOLDER = '<div class="band" aria-busy="true"><p class="muted">…</p></div>';
    let keeping = 0;
    /** Keep where the page is, once a frame: the scroll and what it is at, every list's sort and page, an open Diagnostics, the rows open. */
    function keep() {
        if (keeping) { return; }
        keeping = requestAnimationFrame(() => {
            keeping = 0;
            const diagnostics = document.getElementById('diagnostics');
            vscode.setState({ scrollY: window.scrollY, anchor: anchorNow(), sorts, at, diagnostics: !!(diagnostics && diagnostics.open), opened });
        });
    }
    // Scrolled: the page's floor lowered, and where the page is kept.
    window.addEventListener('scroll', () => {
        lowerFloor();
        keep();
    }, { passive: true });
    // Diagnostics, a disclosure or a tip opened or closed: the page's floor lowered, and whether Diagnostics is open kept.
    document.addEventListener('toggle', () => {
        lowerFloor();
        keep();
    }, true);
${PAGE_TEXT_HELPERS}
${INFO_TIP_SCRIPT}
    const controls = document.getElementById('choices');
    const statusLine = document.getElementById('status');
    const body = document.getElementById('body');
    const slot = document.getElementById('diagnostics-slot');
    const tipsSlot = document.getElementById('tips-slot');
    // An agent's sessions that record none: the account filter's (i) says why while one is chosen.
    const UNRECORDED = ${embed([NOT_RECORDED, CODEX_NOT_RECORDED])};

    /**
     * The (i) a tip belongs to, found again after an update or a page turned:
     * a header's on its list's page in view; else itself while it can be
     * reached; a band's in its band, written anew, or none; else the first of
     * its key that can.
     */
    function findTip(button, key) {
        // Drawn: not in a column a narrowed panel gave up.
        const drawn = b => b.isConnected && b.getClientRects().length > 0;
        const strip = button.closest && button.closest('thead') ? button.closest('.pages[id]') : null;
        const current = strip ? document.getElementById(strip.id) : null;
        if (current) {
            const page = pagesIn(current)[at[current.id] || 0];
            const again = page ? page.querySelector('button.info[data-info="' + key + '"]') : null;
            if (again && drawn(again)) { return again; }
        }
        const reachable = b => drawn(b) && !(b.closest && (b.closest('[inert]') || b.closest('[hidden]')));
        if (reachable(button)) { return button; }
        const band = button.getAttribute && button.getAttribute('data-band');
        if (band) {
            const own = document.querySelector('button.info[data-info="' + key + '"][data-band="' + band + '"]');
            return own && reachable(own) ? own : null;
        }
        return Array.from(document.querySelectorAll('button.info[data-info="' + key + '"]')).find(reachable) || null;
    }
    const tips = infoTips({ findAgain: findTip, live: () => document.getElementById('live') });

    /**
     * Where the reader is: the first section's heading, row's button or
     * Diagnostics' heading still in view at the window's top or below it,
     * else the last above it, and how far from the top. An update that
     * changes what is above it keeps it there; a page brought back goes back
     * to it. At the page's top there is none, as the browser keeps none
     * there: what comes in above, as the first data, is then what is read.
     */
    function anchorNow() {
        if (window.scrollY <= 0) { return null; }
        const candidates = document.querySelectorAll('#body [data-anchor] h2, #body .pages > .page:not([inert]) button.twist, #diagnostics > summary');
        let found = null;
        for (const element of Array.from(candidates)) {
            const box = element.getBoundingClientRect();
            found = { element, top: box.top };
            // A row the window's edge cuts is still where the reader is: one clicked there opens beneath itself.
            if (box.bottom > 0) { break; }
        }
        if (!found) { return null; }
        const element = found.element;
        const section = element.closest('[data-anchor]');
        const sel = element.matches('button.twist') ? 'button[data-detail="' + element.dataset.detail + '"]'
            : section && element.matches('h2') ? '[data-anchor="' + section.dataset.anchor + '"] h2'
            : '#diagnostics > summary';
        return { sel, top: found.top };
    }
    // What anchorNow names, and nothing else: a state kept by another version reads as none.
    const ANCHOR = /^(\\[data-anchor="[a-z]+"\\] h2|button\\[data-detail="d[sap][0-9a-f]{12}"\\]|#diagnostics > summary)$/;

    /** Run a change to the page, and keep the reader's place where it was: the browser's own anchoring loses it to a region written anew. */
    function holdAnchor(change) {
        const before = anchorNow();
        holdFloor(() => {
            change();
            const again = before && document.querySelector(before.sel);
            if (again) {
                const delta = again.getBoundingClientRect().top - before.top;
                if (Math.abs(delta) >= 1) { window.scrollBy(0, delta); }
            }
        });
    }

    // The page's end never comes up under the reader: what a page turned,
    // its rows' details hidden with it, a row closed or an update takes away
    // below the window's foot, a floor after the page makes up, and gives up
    // again as the reader scrolls back. Else the window, at the page's end,
    // is pulled up with it, and all it shows moves down from under the pointer.
    const floor = document.getElementById('floor');
    let holding = 0;
    function holdFloor(change) {
        // As high as the window's foot while the page changes, whatever it lays out meanwhile.
        if (holding === 0) { floor.style.height = Math.ceil(window.scrollY + window.innerHeight) + 'px'; }
        holding += 1;
        try { change(); } finally { holding -= 1; }
        if (holding === 0) { floor.style.height = floorNeeds() + 'px'; }
    }
    /**
     * What of the window's foot the page's own end leaves to the floor: none
     * at the page's top, where nothing pulls the window up. Measured from the
     * boxes, as the page is laid out to a part of a pixel, to within half a
     * device pixel, which the browser rounds away.
     */
    function floorNeeds() {
        if (!(window.scrollY > 0)) { return 0; }
        const foot = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        const own = document.body.getBoundingClientRect().bottom - floor.getBoundingClientRect().height;
        return Math.max(0, Math.ceil(foot - own - 0.5 / (window.devicePixelRatio || 1)));
    }
    /** The floor gives up what the window no longer reaches: scrolled back up, made shorter, or the page grown under it. */
    function lowerFloor() {
        if (holding > 0 || !(floor.offsetHeight > 0)) { return; }
        const height = floorNeeds();
        if (height < floor.offsetHeight) { floor.style.height = height + 'px'; }
    }
    window.addEventListener('resize', lowerFloor);

    /** Whether motion is to be reduced, in VS Code (a class on the body) or in the system. */
    function reduced() {
        return !!(document.body && document.body.classList && document.body.classList.contains('vscode-reduce-motion')) ||
            !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    /**
     * Each open row's band beneath it, with what the host last rendered for
     * it, written only where that changed; a closed row's taken out. Collapse
     * All shows where two or more of its list's rows are open.
     */
    function applyDetails() {
        const open = new Set(opened);
        document.querySelectorAll('#body button[data-detail]').forEach(button => {
            const id = button.dataset.detail;
            const row = button.closest('tr');
            if (!row) { return; }
            const next = row.nextElementSibling;
            let band = next && next.classList.contains('detail') ? next : null;
            if (!open.has(id)) {
                if (band) { band.remove(); }
                button.setAttribute('aria-expanded', 'false');
                button.removeAttribute('aria-controls');
                row.classList.remove('open');
                return;
            }
            if (!band) {
                band = document.createElement('tr');
                band.className = 'detail';
                band.id = 'band-' + id;
                band.insertCell();
                row.after(band);
            }
            fitBand(band);
            const cell = band.cells[0];
            const html = contents[id] || PLACEHOLDER;
            if (written.get(cell) !== html) {
                cell.innerHTML = html;
                written.set(cell, html);
            }
            button.setAttribute('aria-expanded', 'true');
            button.setAttribute('aria-controls', 'band-' + id);
            row.classList.add('open');
        });
        document.querySelectorAll('#body [data-collapse]').forEach(button => {
            const strip = document.getElementById(button.dataset.collapse);
            button.hidden = !strip || strip.querySelectorAll('tr.detail').length < 2;
        });
    }

    /**
     * A group of buttons a narrow panel wraps: each line's first and last
     * marked, for their corners to round as the group's own ends do.
     */
    function rounds() {
        controls.querySelectorAll('.segmented').forEach(group => {
            const buttons = Array.from(group.children);
            buttons.forEach((button, i) => {
                const starts = i > 0 && buttons[i - 1].offsetTop !== button.offsetTop;
                const ends = i < buttons.length - 1 && buttons[i + 1].offsetTop !== button.offsetTop;
                if (button.classList.contains('line-start') !== starts) { button.classList.toggle('line-start', starts); }
                if (button.classList.contains('line-end') !== ends) { button.classList.toggle('line-end', ends); }
            });
        });
    }

    /**
     * A band spans the columns its row shows: one spanning those a narrow
     * panel hides too would make columns of its own, beside them, which
     * squeeze the rest. Whether it changed.
     */
    function fitBand(band) {
        const row = band.previousElementSibling;
        const cell = band.cells[0];
        if (!row || !cell) { return false; }
        const span = Math.max(1, Array.prototype.filter.call(row.cells, c => getComputedStyle(c).display !== 'none').length);
        if (cell.colSpan === span) { return false; }
        cell.colSpan = span;
        return true;
    }
    // As the panel narrows or widens, columns give way or come back: each open
    // band spans those shown, and a tip open goes back to its (i), which that
    // moved after the tip was placed for the new width. Watched on the
    // controls, as wide as the lists: a band's own height, which it changes,
    // is not what this is for.
    if (typeof ResizeObserver === 'function') {
        new ResizeObserver(() => {
            rounds();
            let moved = false;
            document.querySelectorAll('#body tr.detail').forEach(band => { moved = fitBand(band) || moved; });
            if (moved) { tips.again(); }
        }).observe(document.getElementById('controls'));
    }

    /** Open a row's details, or close them; the host renders them, and the page keeps which are open. */
    function toggle(id) {
        const index = opened.indexOf(id);
        if (index >= 0) {
            opened.splice(index, 1);
        } else {
            opened.push(id);
            // Past the most kept open, the one opened first closes.
            if (opened.length > MAX_OPEN) { opened.shift(); }
        }
        holdAnchor(applyDetails);
        if (index < 0) { nudge(id); }
        keep();
        vscode.postMessage({ type: 'details', open: opened.slice() });
    }

    /**
     * Close every open row of one list, those the range or a filter hides
     * now too, by the kind its ids begin with, and leave focus on its first
     * row in view.
     */
    function collapse(id) {
        const strip = document.getElementById(id);
        if (!strip) { return; }
        const kinds = new Set(Array.from(strip.querySelectorAll('button[data-detail]')).map(button => button.dataset.detail.slice(0, 2)));
        opened = opened.filter(open => !kinds.has(open.slice(0, 2)));
        holdAnchor(applyDetails);
        keep();
        vscode.postMessage({ type: 'details', open: opened.slice() });
        const first = strip.querySelector('.page:not([inert]) button[data-detail]');
        if (first) { first.focus(); }
    }

    /** A band opened low in the window is brought up into it, at once where motion is to be reduced. */
    function nudge(id) {
        const band = document.getElementById('band-' + id);
        if (!band) { return; }
        const top = band.getBoundingClientRect().top;
        if (top > window.innerHeight - 120) {
            window.scrollBy({ top: top - (window.innerHeight - 160), behavior: reduced() ? 'auto' : 'smooth' });
        }
    }

    /** Say something to a screen reader, from a region no update writes over. */
    function announce(text) {
        const live = document.getElementById('live');
        if (live) { live.textContent = text; }
    }

    /** A band's Copy: what it copies goes to the host, and the button says so, as the live region does. */
    function copyValue(button) {
        vscode.postMessage({ type: 'copyValue', text: button.dataset.copy || '' });
        button.textContent = 'Copied';
        setTimeout(() => { button.textContent = 'Copy'; }, 1500);
        announce((button.getAttribute('aria-label') || 'Copy').replace(/^Copy /, '') + ' copied');
    }

    function pagesIn(strip) {
        return Array.prototype.filter.call(strip.children, el => el.classList.contains('page'));
    }

    // A table keeps the sort chosen for it across updates: every row, on
    // every page, is ordered, then dealt out a page's worth at a time.
    /**
     * The sort a table shows: the one chosen for it, while it has that
     * column; else its own. A sort chosen by a column the table no longer
     * has, as the Agent column once one agent is chosen, comes back with it.
     */
    function sortOf(strip) {
        const kept = sorts[strip.id];
        const has = key => Array.from(strip.querySelectorAll('thead th')).some(th => th.querySelector('button') && th.querySelector('button').dataset.sortKey === key);
        return kept && has(kept.key) ? kept : { key: strip.dataset.sort, ascending: false };
    }

    function applySort(strip) {
        const state = sortOf(strip);
        const bodies = pagesIn(strip).map(page => page.tBodies[0]);
        const rows = [];
        // A row's band goes with it, and counts for no row of a page.
        const bands = new Map();
        bodies.forEach(tbody => Array.from(tbody.rows).forEach(row => {
            if (row.classList.contains('detail')) { return; }
            rows.push(row);
            const next = row.nextElementSibling;
            if (next && next.classList.contains('detail')) { bands.set(row, next); }
        }));
        const value = row => {
            const raw = row.getAttribute('data-k-' + state.key) || '';
            const n = Number(raw);
            return raw !== '' && !Number.isNaN(n) ? n : raw.toLowerCase();
        };
        rows.sort((a, b) => {
            const x = value(a), y = value(b);
            const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
            return state.ascending ? d : -d;
        });
        const per = Number(strip.dataset.pageRows) || rows.length || 1;
        rows.forEach((row, i) => {
            const tbody = bodies[Math.min(bodies.length - 1, Math.floor(i / per))];
            tbody.appendChild(row);
            if (bands.has(row)) { tbody.appendChild(bands.get(row)); }
        });
        let by = '';
        strip.querySelectorAll('thead th').forEach(th => {
            const key = th.querySelector('button') && th.querySelector('button').dataset.sortKey;
            th.setAttribute('aria-sort', key !== state.key ? 'none' : state.ascending ? 'ascending' : 'descending');
            if (key === state.key) { by = th.querySelector('button').textContent; }
        });
        // In the list's name too: a narrow panel may hide the column it is sorted by, and the header with it.
        if (strip.dataset.title && by) {
            strip.setAttribute('aria-label', strip.dataset.title + ', sorted by ' + by + ', ' + (state.ascending ? 'ascending' : 'descending'));
        }
    }

    // The page a strip has come to rest on: the only one that can be reached,
    // and the one its pager tells of.
    function settle(strip) {
        holdFloor(() => settled(strip));
    }
    function settled(strip) {
        const pages = pagesIn(strip);
        const width = strip.clientWidth;
        const index = width > 0 ? Math.max(0, Math.min(pages.length - 1, Math.round(strip.scrollLeft / width))) : at[strip.id] || 0;
        at[strip.id] = index;
        // Back onto that page's edge: a glide cut short by focus, or outlived
        // by a resize of the panel, can stop between two pages, and scroll
        // snapping does not move it again.
        if (width > 0 && Math.abs(strip.scrollLeft - index * width) >= 1) {
            strip.scrollLeft = index * width;
        }
        pages.forEach((page, i) => {
            const away = i !== index;
            // Focus on a page about to go inert follows to the same button on the page in view.
            const focused = document.activeElement;
            if (away && focused && page.contains(focused)) {
                const key = focused.getAttribute && focused.getAttribute('data-sort-key');
                const info = focused.getAttribute && focused.getAttribute('data-info');
                const again = (key && pages[index].querySelector('button[data-sort-key="' + key + '"]')) || (info && pages[index].querySelector('button[data-info="' + info + '"]'));
                pages[index].inert = false;
                // The page's own move, not the reader's: a tip kept at the (i) goes with it, and closes for none of it.
                if (again) { tips.update(() => again.focus({ preventScroll: true })); }
            }
            page.inert = away;
        });
        const pager = document.querySelector('nav[data-pages="' + strip.id + '"]');
        if (pager) {
            const per = Number(strip.dataset.pageRows);
            const rows = Number(strip.dataset.rows);
            const count = n => n.toLocaleString('en-US');
            const span = count(index * per + 1) + '–' + count(Math.min(rows, (index + 1) * per));
            // Written only when it changes: it is a live region, which a
            // screen reader would read out again on every update. Its first
            // and last whole, and of what count, as the host writes them.
            const output = pager.querySelector('output');
            if (output.textContent !== span + ' of ' + count(rows)) {
                const whole = text => {
                    const part = document.createElement('span');
                    part.className = 'unbroken';
                    part.textContent = text;
                    return part;
                };
                output.replaceChildren(whole(span), ' ', whole('of ' + count(rows)));
            }
            pager.querySelector('[data-page="previous"]').setAttribute('aria-disabled', String(index === 0));
            pager.querySelector('[data-page="next"]').setAttribute('aria-disabled', String(index >= pages.length - 1));
        }
        // A tip on a header goes with its page.
        tips.again();
        keep();
    }

    // Turn a strip to a page: gliding there from a pager's button, unless
    // motion is to be reduced, in VS Code (a class on the body) or in the
    // system; at once after an update or a sort.
    function turn(strip, index, glide) {
        const pages = pagesIn(strip);
        const to = Math.max(0, Math.min(pages.length - 1, index));
        at[strip.id] = to;
        const left = to * strip.clientWidth;
        if (glide && !reduced() && Math.abs(strip.scrollLeft - left) >= 1) {
            // Only the page it glides to can be reached from the start: Tab
            // after the pager's button goes into it, never back into the page
            // it leaves, where focus would stop the glide halfway.
            holdFloor(() => pages.forEach((page, i) => { page.inert = i !== to; }));
            strip.scrollTo({ left, behavior: 'smooth' });
        } else {
            strip.scrollLeft = left;
            settle(strip);
        }
    }

    // A strip at rest, after a swipe or a glide. scrollend does not bubble:
    // it is caught on its way down.
    document.addEventListener('scrollend', e => {
        const strip = e.target;
        if (strip && strip.classList && strip.classList.contains('pages')) { settle(strip); }
    }, true);

    /**
     * A control Tab gave focus to, with its ring: the browser brings the
     * control into view, not its ring, three pixels outside it, nor an
     * opener's, its row's own; and it leaves one in view where it is. One out
     * of view it centres, ring and all.
     */
    function ringInView(target) {
        const own = target && target.getBoundingClientRect ? target.getBoundingClientRect() : null;
        if (!own || own.bottom <= 0 || own.top >= window.innerHeight) { return; }
        const row = target.matches('button.twist') ? target.closest('tr') : null;
        const ring = row ? row.getBoundingClientRect() : { top: own.top - 3, bottom: own.bottom + 3 };
        if (ring.bottom - ring.top > window.innerHeight) { return; }
        const by = ring.top < 0 ? Math.floor(ring.top) : ring.bottom > window.innerHeight ? Math.ceil(ring.bottom - window.innerHeight) : 0;
        if (by !== 0) { window.scrollBy(0, by); }
    }
    // Set by Tab, for the focus it moves, and by nothing else: focus an
    // update gives back, or a click or a key queued behind the Tab moves,
    // stays where the reader left the page. The first focus after it takes
    // it; any other key or a pointer ends it, and so does the browser done
    // moving focus, which may have left the page.
    let tabbing = false;
    document.addEventListener('pointerdown', () => { tabbing = false; });

    // Focus that lands on a page turns its strip there, if it is not there
    // already: one that cuts a glide short can leave no scrollend behind.
    // Focus Tab moves comes into view with its ring.
    document.addEventListener('focusin', e => {
        const page = e.target && e.target.closest && e.target.closest('.pages > .page');
        if (page) {
            const strip = page.parentElement;
            const index = pagesIn(strip).indexOf(page);
            if (index !== at[strip.id] || Math.abs(strip.scrollLeft - index * strip.clientWidth) >= 1) { turn(strip, index, false); }
        }
        if (tabbing) {
            tabbing = false;
            ringInView(e.target);
        }
    });

    function arrange() {
        document.querySelectorAll('.pages').forEach(strip => {
            if (strip.dataset.sort) { applySort(strip); }
            turn(strip, at[strip.id] || 0, false);
        });
    }

    function lines(table, separator, format) {
        const out = table.notes.map(n => '# ' + n.replace(/[\\t\\r\\n]+/g, ' '));
        // Stamped on the click: the notes were rendered when the data came.
        out.push('# exported: ' + new Date().toISOString());
        out.push(table.header.map(format).join(separator));
        table.rows.forEach(r => out.push(r.map(format).join(separator)));
        return out.join('\\n');
    }

    // The range and scope buttons, and the account filter, as the page shows
    // them: never rebuilt, so that one in use is not replaced under it, but
    // brought up to date in place, unless the account filter comes or goes.
    let choices = ${embed(first.choices)};
    function showChoices(fragments) {
        const next = fragments.choices;
        const select = controls.querySelector('select[data-account-filter]');
        // The controls are rebuilt as the account filter comes or goes.
        if (!next || !choices || !next.account !== !select) {
            if (JSON.stringify(next) !== JSON.stringify(choices)) {
                controls.innerHTML = fragments.controls;
                // What was waiting for the select it replaces is not the new one's.
                deferred = null;
            }
            // An account chosen and not yet sent is moot where no account filter is left, as for Codex's alone.
            if (!next || !next.account) {
                clearTimeout(choosing);
                choosing = undefined;
            }
            choices = next;
            return;
        }
        // The agent filter that comes, goes or offers another agent is put in
        // alone: the account filter, in use or not, and the buttons a click
        // may be on, are left where they are.
        const agents = choice => (choice.agent ? choice.agent.options.map(o => o.value).join(' ') : '');
        if (agents(next) !== agents(choices)) {
            showAgents(fragments.controls);
        }
        controls.querySelectorAll('button[data-range]').forEach(button => {
            press(button, button.dataset.range === next.range);
            if (button.dataset.range === 'coverage' && button.textContent !== next.since) { button.textContent = next.since; }
        });
        controls.querySelectorAll('button[data-scope]').forEach(button => press(button, button.dataset.scope === next.scope));
        controls.querySelectorAll('button[data-agent-filter]').forEach(button => press(button, !!next.agent && button.dataset.agentFilter === next.agent.value));
        if (select && next.account) { updateSelect(select, next.account); }
        const why = controls.querySelector('.select-info');
        if (why) { why.hidden = !(next.account && UNRECORDED.includes(next.account.value)); }
        choices = next;
    }

    /** The agent filter as the markup has it, where the one shown is, or where the controls put it: after the range. */
    function showAgents(markup) {
        const template = document.createElement('template');
        template.innerHTML = markup;
        const group = '.segmented[aria-label="Agent"]';
        const fresh = template.content.querySelector(group);
        const shown = controls.querySelector(group);
        if (shown && fresh) {
            shown.replaceWith(fresh);
        } else if (shown) {
            shown.remove();
        } else if (fresh) {
            const range = controls.querySelector('.segmented[aria-label="Range"]');
            if (range) { range.after(fresh); } else { controls.prepend(fresh); }
        }
    }

    function press(button, pressed) {
        if (button.getAttribute('aria-pressed') !== String(pressed)) { button.setAttribute('aria-pressed', String(pressed)); }
    }

    // An account chosen is sent once the choice has settled: moving through
    // the list by the arrow keys changes the value at each step, and each
    // would otherwise read the history again. Each choice sent is numbered,
    // and the select keeps it until an update says the host has applied it:
    // one that comes before, for an earlier choice or a pass, never moves the
    // select back under the next step.
    let choosing;
    let sent = 0;
    let applied = 0;
    // What the account filter offers now, waiting for it to lose focus.
    let deferred = null;
    // In use: focused, in a window that has focus. Left focused while the
    // editor is in the background, it takes updates as they come.
    const inUse = select => document.activeElement === select && document.hasFocus();
    function updateSelect(select, account) {
        // Not while it is in use: an open list would close under the
        // pointer, and the next arrow key start from somewhere else.
        if (inUse(select)) {
            deferred = account;
            return;
        }
        deferred = null;
        const options = Array.from(select.options);
        // An option's group: the agent whose account it is, where the filter holds two agents'.
        const groupOf = option => (option.parentElement && option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '');
        const same = options.length === account.options.length &&
            account.options.every((o, i) => options[i].value === o.value && options[i].textContent === o.label && options[i].disabled === !!o.disabled && groupOf(options[i]) === (o.group || ''));
        if (!same) {
            const value = select.value;
            const shownOption = select.options[select.selectedIndex];
            const children = [];
            let group = null;
            account.options.forEach(o => {
                const option = document.createElement('option');
                option.value = o.value;
                option.textContent = o.label;
                option.disabled = !!o.disabled;
                if (!o.group) {
                    group = null;
                    children.push(option);
                    return;
                }
                if (!group || group.label !== o.group) {
                    group = document.createElement('optgroup');
                    group.label = o.group;
                    children.push(group);
                }
                group.appendChild(option);
            });
            select.replaceChildren(...children);
            // A choice not yet applied keeps its option, though the update
            // no longer offers it: the filter never goes blank under it.
            if ((choosing !== undefined || applied < sent) && shownOption && !account.options.some(o => o.value === value)) {
                select.appendChild(shownOption);
            }
            select.value = value;
        }
        if (choosing === undefined && applied >= sent && select.value !== account.value) {
            select.value = account.value;
        }
    }

    /** The header's control a row draws nearest its column at index, the one before it first. */
    function nearestShown(row, index) {
        const cells = Array.from(row.cells);
        return cells.slice(0, index).reverse().concat(cells.slice(index))
            .map(th => th.querySelector('button'))
            .find(button => button && button.getClientRects().length > 0) || null;
    }

    /**
     * A header's control a narrowed panel hides, its column given way, hands
     * the keyboard's focus to the nearest one its row still shows, the one
     * before it first, rather than to nothing.
     */
    function refocus(e) {
        const gone = e.target;
        const cell = !e.relatedTarget && gone && gone.closest ? gone.closest('thead th') : null;
        if (!cell || gone.getClientRects().length > 0) { return; }
        const nearest = nearestShown(cell.parentElement, Array.from(cell.parentElement.cells).indexOf(cell));
        if (nearest) { nearest.focus({ preventScroll: true }); }
    }

    document.addEventListener('focusout', e => {
        const select = e.target;
        if (deferred && select && select.matches && select.matches('select[data-account-filter]')) {
            // Once focus has gone where it goes.
            setTimeout(() => {
                if (deferred && select.isConnected && !inUse(select)) { updateSelect(select, deferred); }
            }, 0);
        }
        refocus(e);
    });

    let shown = { status: null, body: null, diagnostics: null };
    // The tips as the page first had them, which an update writes again only where they changed.
    let shownTips = ${embed(first.tips)};
    function show(fragments) {
        // Focus is restored to the same control, found again by what it does,
        // and in which table: two share their sort keys.
        const focused = document.activeElement;
        // Whether the reader saw it: one in view stays in view, though the
        // update moved it, and one they scrolled away from is left there.
        const box = focused && focused !== document.body && focused.getBoundingClientRect ? focused.getBoundingClientRect() : null;
        const seen = !!box && box.bottom > 0 && box.top < window.innerHeight;
        let selector = () => null;
        // A header's control: its list, and its column's place in the header.
        let header = null;
        if (focused && focused.matches('button')) {
            const attribute = ['data-action', 'data-range', 'data-scope', 'data-agent-filter', 'data-sort-key', 'data-page', 'data-detail', 'data-collapse', 'data-detail-action', 'data-info'].find(a =>
                focused.getAttribute(a),
            );
            // A header's button is found again on its list's page in view, once
            // the update is arranged, and a pager's in its pager: two lists
            // share their sort keys, and every page has a header.
            const strip = (attribute === 'data-sort-key' || (attribute === 'data-info' && focused.closest('thead'))) && focused.closest('.pages[id]');
            const cell = strip ? focused.closest('th') : null;
            if (cell) { header = { id: strip.id, column: Array.prototype.indexOf.call(cell.parentElement.cells, cell) }; }
            const pager = attribute === 'data-page' && focused.closest('nav[data-pages]');
            // An account's Name… is found again by its row's key: every row
            // has one; an agent's Turn On or Choose Folder… by its agent.
            const key = focused.getAttribute('data-key');
            const agent = focused.getAttribute('data-agent');
            // A band's control by its band, as each band has its own Copy.
            const band = focused.getAttribute('data-band');
            const button = attribute
                ? 'button[' + attribute + '="' + focused.getAttribute(attribute) + '"]' + (key ? '[data-key="' + key + '"]' : '') + (agent ? '[data-agent="' + agent + '"]' : '') +
                  (band ? '[data-band="' + band + '"]' : '')
                : null;
            selector = () =>
                !button ? null
                : strip ? '#' + strip.id + ' > .page:nth-child(' + ((at[strip.id] || 0) + 1) + ') ' + button
                : pager ? 'nav[data-pages="' + pager.dataset.pages + '"] ' + button
                : button;
        } else if (focused && focused.matches('.pages[id]')) {
            // Usage limits reached holds nothing focusable, so its strip is
            // itself a stop on Tab, and the arrow keys turn its pages.
            const id = focused.id;
            selector = () => '#' + id;
        } else if (focused && focused.matches('#diagnostics > summary')) {
            selector = () => '#diagnostics > summary';
        } else if (focused && focused.matches('select[data-account-filter]')) {
            selector = () => 'select[data-account-filter]';
        }
        // A region whose page has not changed is left as it is, focus and all;
        // the open rows' bands go back before the page is drawn; the reader
        // stays where they were; and a tip open stays with its (i).
        tips.update(() => {
            holdAnchor(() => {
                showChoices(fragments);
                if (fragments.status !== shown.status) { statusLine.innerHTML = fragments.status; }
                if (fragments.body !== shown.body) { body.innerHTML = fragments.body; }
                if (fragments.diagnostics !== shown.diagnostics) {
                    const open = document.getElementById('diagnostics');
                    const wasOpen = !!(open && open.open);
                    slot.innerHTML = fragments.diagnostics;
                    const details = document.getElementById('diagnostics');
                    if (details && wasOpen) { details.open = true; }
                }
                shown = { status: fragments.status, body: fragments.body, diagnostics: fragments.diagnostics };
                exports = { csv: fragments.csv, copy: fragments.copy };
                // A post rendered before a row was opened has none of its details: those kept stand.
                Object.assign(contents, fragments.details || {});
                if (fragments.tips !== shownTips) {
                    tipsSlot.innerHTML = fragments.tips;
                    shownTips = fragments.tips;
                }
                applyDetails();
                arrange();
                // The choices' labels written again may wrap a group otherwise.
                rounds();
            });
            const restore = selector();
            let again = restore ? document.querySelector(restore) : null;
            // A header's control the update's layout does not draw, its column
            // given way or gone with an agent: the nearest its list's header
            // draws, as a panel narrowed under it hands focus on.
            if (header && !(again && again.getClientRects().length > 0)) {
                const row = document.querySelector('#' + header.id + ' > .page:nth-child(' + ((at[header.id] || 0) + 1) + ') thead tr');
                // From where its column is now, which an agent's column come before it moves; else, gone, from where it was.
                const own = again && again.closest ? again.closest('th') : null;
                const column = own && row && own.parentElement === row ? Array.prototype.indexOf.call(row.cells, own) : header.column;
                again = (row && nearestShown(row, column)) || again;
            }
            if (again && again !== document.activeElement) {
                // On a page of its list that is not in view, as a row an
                // update moved: that page first, where it can take focus.
                const page = again.closest && again.closest('.pages > .page');
                if (page && page.inert) { turn(page.parentElement, pagesIn(page.parentElement).indexOf(page), false); }
                // Without scrolling to it: the reader may have scrolled away from what they last pressed.
                again.focus({ preventScroll: true });
                // Seen before, it is brought back the least way: a row's own control with its whole row, which
                // its focus ring marks; a band's alone, as a band can be taller than the window.
                if (seen) {
                    const row = again.closest ? again.closest('tr') : null;
                    const target = row && !row.classList.contains('detail') ? row : again;
                    // One taller than the window, as a long list of limits in a short panel, stays where the reader left it.
                    const box = target.getBoundingClientRect ? target.getBoundingClientRect() : null;
                    if (!(box && box.bottom - box.top > window.innerHeight && box.bottom > 0 && box.top < window.innerHeight)) {
                        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                    }
                }
            }
        });
        keep();
    }

    document.addEventListener('click', e => {
        const button = e.target.closest('button');
        // Diagnostics opened or closed in view, held as a row is: closed at the page's end, the page does not come up under the pointer.
        const summary = button ? null : e.target.closest('#diagnostics > summary');
        if (summary) {
            const box = summary.getBoundingClientRect();
            if (box.bottom > 0 && box.top < window.innerHeight) {
                e.preventDefault();
                const details = summary.parentElement;
                holdAnchor(() => { details.open = !details.open; });
            }
            return;
        }
        if (!button) {
            // A click anywhere on a row that opens, but in its band, or one that ends a selection made in it.
            const row = e.target.closest('tbody tr');
            const twist = row && !row.classList.contains('detail') ? row.querySelector('button.twist') : null;
            const selection = window.getSelection ? window.getSelection() : null;
            const selecting = !!(selection && !selection.isCollapsed && row && row.contains(selection.anchorNode));
            if (twist && !selecting) { toggle(twist.dataset.detail); }
            return;
        }
        if (button.dataset.info) {
            tips.press(button, e);
        } else if (button.dataset.detail) {
            toggle(button.dataset.detail);
        } else if (button.dataset.collapse) {
            collapse(button.dataset.collapse);
        } else if (button.dataset.detailAction === 'show-only') {
            // The account filter's own choice, numbered as one made there, so that it never jumps back.
            clearTimeout(choosing);
            choosing = undefined;
            sent += 1;
            focusFilterAt = sent;
            vscode.postMessage({ type: 'setAccount', account: button.dataset.key, choice: sent });
        } else if (button.dataset.detailAction) {
            copyValue(button);
        } else if (button.dataset.action === 'nameAccount') {
            // Each agent names its accounts in a setting of its own.
            vscode.postMessage({ type: 'nameAccount', account: button.dataset.account, agent: button.dataset.agent });
        } else if (button.dataset.range) {
            vscode.postMessage({ type: 'setRange', range: button.dataset.range });
        } else if (button.dataset.scope) {
            vscode.postMessage({ type: 'setScope', scope: button.dataset.scope });
        } else if (button.dataset.agentFilter) {
            vscode.postMessage({ type: 'setAgent', agent: button.dataset.agentFilter });
        } else if (button.dataset.page) {
            // Past either end, turn() stays at that end.
            const pager = button.closest('nav[data-pages]');
            const strip = pager && document.getElementById(pager.dataset.pages);
            if (strip) {
                turn(strip, (at[strip.id] || 0) + (button.dataset.page === 'next' ? 1 : -1), true);
            }
        } else if (button.dataset.sortKey) {
            const strip = button.closest('.pages');
            // From the sort shown: a click on the column shown sorted turns it round.
            const current = sortOf(strip);
            const key = button.dataset.sortKey;
            sorts[strip.id] = { key, ascending: key === current.key ? !current.ascending : key === 'label' };
            applySort(strip);
            // A new order is shown from its first page.
            turn(strip, 0, false);
        } else if (button.dataset.action === 'copy') {
            vscode.postMessage({ type: 'copy', text: lines(exports.copy, '\\t', pasteCell) });
        } else if (button.dataset.action === 'export') {
            // With what the page showed as it made the text: the file is named for that.
            const choice = choices && {
                range: choices.range,
                scope: choices.scope,
                agent: choices.agent ? choices.agent.value : 'all',
                account: choices.account ? choices.account.value : ${embed(ALL_ACCOUNTS)},
            };
            vscode.postMessage({ type: 'export', text: lines(exports.csv, ',', csv), choice });
        } else if (button.dataset.action) {
            // Turn On and Choose Folder… are an agent's.
            vscode.postMessage(button.dataset.agent ? { type: button.dataset.action, agent: button.dataset.agent } : { type: button.dataset.action });
        }
    });

    document.addEventListener('change', e => {
        const select = e.target;
        if (select && select.matches && select.matches('select[data-account-filter]')) {
            clearTimeout(choosing);
            // The account chosen, as it was chosen: an update meanwhile can
            // change what the select offers, never what is sent.
            const value = select.value;
            choosing = setTimeout(() => {
                choosing = undefined;
                sent += 1;
                vscode.postMessage({ type: 'setAccount', account: value, choice: sent });
            }, ACCOUNT_SETTLE_MS);
        }
    });

    // Show Only's choice, once an update has applied it: the account filter takes focus.
    let focusFilterAt = 0;

    window.addEventListener('message', e => {
        // The editor's own messages come from this page's origin; another
        // frame in the window could post here too.
        if (e.origin !== window.origin) { return; }
        if (e.data && e.data.type === 'data') {
            if (typeof e.data.choice === 'number') { applied = e.data.choice; }
            show(e.data.fragments);
            if (focusFilterAt && applied >= focusFilterAt) {
                focusFilterAt = 0;
                const select = controls.querySelector('select[data-account-filter]');
                if (select) { select.focus(); }
            }
        } else if (e.data && e.data.type === 'details') {
            Object.assign(contents, e.data.details || {});
            holdAnchor(applyDetails);
        }
    });

    // Escape in a band closes it, back on its row's button. VS Code hears
    // every other key, and this one too where nothing here takes it. Tab
    // marks the focus it moves, until the browser has moved it.
    document.addEventListener('keydown', e => {
        tabbing = e.key === 'Tab';
        if (tabbing) {
            setTimeout(() => { tabbing = false; }, 0);
            return;
        }
        if (e.key !== 'Escape') { return; }
        // A tip open takes Escape first.
        if (tips.escape()) {
            e.stopPropagation();
            return;
        }
        const focused = document.activeElement;
        const band = focused && focused.closest ? focused.closest('tr.detail') : null;
        const row = band ? band.previousElementSibling : null;
        const twist = row ? row.querySelector('button.twist') : null;
        if (twist) {
            e.stopPropagation();
            toggle(twist.dataset.detail);
            twist.focus();
        }
    });

    applyDetails();
    arrange();
    rounds();
    // Back where it was when it was hidden, the page from the HTML laid out as
    // it was then: at what it was at, else at its scroll.
    const diagnostics = document.getElementById('diagnostics');
    if (saved.diagnostics === true && diagnostics) { diagnostics.open = true; }
    const anchor = plain(saved.anchor);
    const anchored = typeof anchor.sel === 'string' && ANCHOR.test(anchor.sel) && typeof anchor.top === 'number' ? document.querySelector(anchor.sel) : null;
    const back = anchored ? anchored.getBoundingClientRect().top - anchor.top : typeof saved.scrollY === 'number' && saved.scrollY > 0 ? saved.scrollY : 0;
    // Room to go back to, though the page's end is now above it: what a floor held there when the page was hidden, it holds again.
    if (back > 0) { floor.style.height = Math.ceil(window.scrollY + back + window.innerHeight) + 'px'; }
    if (anchored) {
        window.scrollBy(0, anchored.getBoundingClientRect().top - anchor.top);
    } else if (typeof saved.scrollY === 'number' && saved.scrollY > 0) {
        window.scrollTo(0, saved.scrollY);
    }
    floor.style.height = floorNeeds() + 'px';
    vscode.postMessage({ type: 'ready', zone: Intl.DateTimeFormat().resolvedOptions().timeZone, open: opened.slice() });
})();
</script>
</body>
</html>`;
}
