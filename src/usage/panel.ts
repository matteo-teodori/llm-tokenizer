/**
 * The Agent Usage panel: one, reused, and not kept alive while hidden.
 *
 * It holds the service while visible, so imports follow watcher hints, and
 * lets go when hidden. The page is rendered once; after that the panel posts
 * fragments only when they change, and a page brought back from hidden asks
 * for them again with `ready`. What the page may ask for is a fixed list, and
 * every field is checked before it is used.
 */

import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { saveCsv } from '../exportFile';
import { contentSecurityPolicy, createNonce } from '../html';
import { logoIcon } from '../logo';
import { modelById } from '../tokenizer/registry';
import {
    ALL_ACCOUNTS,
    MAX_GIVEN_NAME,
    accountLabels,
    codexGivenNames,
    codexNameReplaces,
    givenNames,
    isAccountFilter,
    isAccountId,
    isCodexAccountId,
    isNotRecorded,
    keyAgent,
    nameReplaces,
    shortUser,
    showable,
} from './accounts';
import { isTimeZone, localMinute } from './aggregate';
import { AGENT_LABELS, DETAIL_ID, MAX_OPEN_DETAILS, copyable, renderDetails, renderFragments, renderUsagePage, type PanelFragments, type PanelView } from './render';
import { AGENT_ORDER, RANGE_KEYS, type AccountSeen, type RangeKey, type UsageReport } from './report';
import { codexSourceLabel, sourceLabel, tildePath } from './roots';
import { CONFIG_SECTION } from './settings';
import type { UsageProvider } from './types';
import type { UsageService } from './usageService';

/** Remembered between sessions: the zone the page reported, the range, the scope, the agent and the account. */
const STATE_KEY = 'llm-tokenizer.claudeCodeUsage.panel';

/** The names you give accounts, by account id: an application setting, so no repository can rename one. */
export const GIVEN_NAMES_SETTING = 'claudeCodeAccountNames';

/** The names you give Codex's accounts, by ChatGPT user id: an application setting too. */
export const CODEX_NAMES_SETTING = 'codexAccountNames';

/** The names you gave Codex's accounts, as their setting holds them now: none where it cannot be read. */
function readCodexNames(): Record<string, string> {
    try {
        return codexGivenNames(vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(CODEX_NAMES_SETTING));
    } catch {
        return codexGivenNames(undefined);
    }
}

/** The names you gave accounts, as the setting holds them now: none where it cannot be read. */
function readGivenNames(): Record<string, string> {
    try {
        return givenNames(vscode.workspace.getConfiguration(CONFIG_SECTION).get<unknown>(GIVEN_NAMES_SETTING));
    } catch {
        // Only names: the page shows Claude Code's own instead.
        return {};
    }
}

/**
 * The zone the panel's page last reported: the reader's own, even in a
 * remote window, where the extension host's can be another machine's.
 */
export function savedZone(context: vscode.ExtensionContext): string | undefined {
    const zone = context.globalState.get<Partial<PanelState>>(STATE_KEY)?.zone;
    return zone && isTimeZone(zone) ? zone : undefined;
}

/** Copied or exported text is the page's own rendering of what it was sent; far more is not that. */
const MAX_EXPORT_CHARS = 16 << 20;

/**
 * This feature's settings, where they apply. They are machine settings, so
 * in a remote window only the remote ones count: User settings would be
 * ignored there. The query goes as an object, the one form the remote
 * command reads (VS Code 1.105 drops a string).
 */
export async function openUsageSettings(remoteName: string | undefined = vscode.env.remoteName): Promise<void> {
    const command = remoteName ? 'workbench.action.openRemoteSettings' : 'workbench.action.openSettings';
    // Every agent's switch and folder: this extension's settings.
    await vscode.commands.executeCommand(command, { query: '@ext:matteoteodori.llm-tokenizer' });
}

/** Each agent's own switch and data folder. */
const AGENT_SETTINGS: Record<UsageProvider, { enable: string; folder: string }> = {
    'claude-code': { enable: 'enableClaudeCodeUsage', folder: 'claudeCodeDataDirectory' },
    codex: { enable: 'enableCodexUsage', folder: 'codexDataDirectory' },
};

/**
 * Turn one agent's reading on, from a Turn On of the page: the person's own
 * click, so reading an agent's records stays something they chose. At the
 * user level, which VS Code turns into the remote host's settings in a
 * remote window, for a machine setting (`toEditableConfigurationTarget` in
 * its configurationService.ts, 1.105 and since): where the setting applies.
 */
export async function turnOnUsage(agent: UsageProvider): Promise<void> {
    try {
        await vscode.workspace.getConfiguration(CONFIG_SECTION).update(AGENT_SETTINGS[agent].enable, true, vscode.ConfigurationTarget.Global);
    } catch {
        // A settings file VS Code will not write, one with errors in it say:
        // its Settings editor says why, and turns it on there.
        if (await vscode.window.showErrorMessage(`LLM Tokenizer: ${AGENT_LABELS[agent]} usage could not be turned on here.`, 'Open Settings')) {
            await openUsageSettings();
        }
    }
}

/** Whether `value` is an agent this build reads. */
function isAgent(value: unknown): value is UsageProvider {
    return typeof value === 'string' && (AGENT_ORDER as readonly string[]).includes(value);
}

/** Whether `account`, a filter, can go with `agent`'s sessions: every account can, and one is its own agent's alone. */
function accountFits(agent: UsageProvider | 'all', account: string): boolean {
    return account === ALL_ACCOUNTS || agent === 'all' || keyAgent(account) === agent;
}

/** What the page may ask for. */
export type PanelMessage =
    /** `open`: the rows whose details the page has open, by id, as it kept them while hidden. */
    | { type: 'ready'; zone: string; open: string[] }
    /** The rows whose details are open now, after the reader opened or closed one. */
    | { type: 'details'; open: string[] }
    /** An id or a path a row's details show, to the clipboard. */
    | { type: 'copyValue'; text: string }
    | { type: 'refresh' }
    | { type: 'setRange'; range: RangeKey }
    | { type: 'setScope'; scope: 'all' | 'workspace' }
    | { type: 'setAgent'; agent: UsageProvider | 'all' }
    /** `choice`: the page's number for it, which the updates after it carry back. */
    | { type: 'setAccount'; account: string; choice: number }
    /** `account`: an account's id, as its agent's setting keys names. */
    | { type: 'nameAccount'; account: string; agent: UsageProvider }
    | { type: 'copy'; text: string }
    /** `choice`: what the page showed as it made the text, which the file's name says. */
    | { type: 'export'; text: string; choice?: ExportChoice }
    | { type: 'turnOn'; agent: UsageProvider }
    | { type: 'openSettings' }
    | { type: 'chooseFolder'; agent: UsageProvider }
    | { type: 'clear' }
    | { type: 'showLog' }
    | { type: 'reloadWindow' };

/** What an export holds: the range, scope, agent and account its page showed as it made the text. */
export interface ExportChoice {
    range: RangeKey;
    scope: 'all' | 'workspace';
    agent: UsageProvider | 'all';
    /** ALL_ACCOUNTS, or one account's key. */
    account: string;
}

/**
 * The name an export proposes: what it holds, as
 * `agent-usage-codex-30d-2026-11-30`. Every agent's names none, the whole
 * history is `all`, this workspace's says so, and an account chosen is named
 * by its number in the history, never by its label, which can be an email,
 * with its agent, whose alone its rows are: each agent numbers its own.
 * `day` is the page's, in its zone.
 */
export function exportName(choice: ExportChoice, accounts: readonly AccountSeen[], day: string): string {
    const agent = choice.account === ALL_ACCOUNTS ? choice.agent : keyAgent(choice.account);
    return [
        'agent-usage',
        ...(agent === 'all' ? [] : [agent]),
        ...(choice.account === ALL_ACCOUNTS ? [] : [accountPart(choice.account, accounts)]),
        choice.range === 'coverage' ? 'all' : choice.range,
        ...(choice.scope === 'workspace' ? ['workspace'] : []),
        day,
    ].join('-');
}

/**
 * An account in a file's name: `account-2`, its organization's number too
 * where it has two, a workspace's for Codex, `not-recorded` for an agent's
 * sessions that record none.
 */
function accountPart(key: string, accounts: readonly AccountSeen[]): string {
    if (isNotRecorded(key)) {
        return 'not-recorded';
    }
    const codex = keyAgent(key) === 'codex';
    const seen = accounts.find(a => a.key === key);
    if (!seen || seen.ordinal === null) {
        // Not numbered yet, as its label shows it meanwhile: by the first characters of its id, a ChatGPT user's after `user-`.
        return `account-${codex ? shortUser(key.slice(key.indexOf(':') + 1, key.indexOf('/'))) : key.slice(0, 8)}`;
    }
    return seen.organizations > 1 && seen.organizationOrdinal !== null
        ? `account-${seen.ordinal}-${codex ? 'workspace' : 'organization'}-${seen.organizationOrdinal}`
        : `account-${seen.ordinal}`;
}

/** An export's choice, checked field by field; undefined unless every field is one the page can show. */
function exportChoice(raw: unknown): ExportChoice | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined;
    }
    const c = raw as Record<string, unknown>;
    return RANGE_KEYS.includes(c.range as RangeKey) &&
        (c.scope === 'all' || c.scope === 'workspace') &&
        (c.agent === 'all' || isAgent(c.agent)) &&
        isAccountFilter(c.account)
        ? { range: c.range as RangeKey, scope: c.scope, agent: c.agent, account: c.account }
        : undefined;
}

/** Open rows' ids, checked: at most MAX_OPEN_DETAILS, each one `detailId` could have made, each once; undefined for anything else. */
function openIds(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_OPEN_DETAILS || !value.every(id => typeof id === 'string' && DETAIL_ID.test(id))) {
        return undefined;
    }
    return [...new Set(value as string[])];
}

/** The message, checked field by field, or undefined for anything else. */
export function parsePanelMessage(raw: unknown): PanelMessage | undefined {
    if (typeof raw !== 'object' || raw === null) {
        return undefined;
    }
    const m = raw as Record<string, unknown>;
    switch (m.type) {
        case 'ready':
            // Open rows it cannot read are none: the page still gets its data.
            return typeof m.zone === 'string' && m.zone.length <= 100 && isTimeZone(m.zone) ? { type: 'ready', zone: m.zone, open: openIds(m.open ?? []) ?? [] } : undefined;
        case 'details': {
            const open = openIds(m.open);
            return open ? { type: 'details', open } : undefined;
        }
        case 'copyValue':
            // An id or a path as a band shows it, which the page offers to copy only where it may.
            return typeof m.text === 'string' && copyable(m.text) ? { type: 'copyValue', text: m.text } : undefined;
        case 'setRange':
            return RANGE_KEYS.includes(m.range as RangeKey) ? { type: 'setRange', range: m.range as RangeKey } : undefined;
        case 'setScope':
            return m.scope === 'all' || m.scope === 'workspace' ? { type: 'setScope', scope: m.scope } : undefined;
        case 'setAgent':
            return m.agent === 'all' || isAgent(m.agent) ? { type: 'setAgent', agent: m.agent } : undefined;
        case 'turnOn':
        case 'chooseFolder':
            return isAgent(m.agent) ? { type: m.type, agent: m.agent } : undefined;
        case 'setAccount':
            return isAccountFilter(m.account)
                ? { type: 'setAccount', account: m.account, choice: Number.isSafeInteger(m.choice) && (m.choice as number) >= 0 ? (m.choice as number) : 0 }
                : undefined;
        case 'nameAccount':
            // Each agent's ids are its own: Claude's a UUID, Codex's a ChatGPT user's.
            if (m.agent === 'codex') {
                return isCodexAccountId(m.account) ? { type: 'nameAccount', account: m.account, agent: 'codex' } : undefined;
            }
            return (m.agent === undefined || m.agent === 'claude-code') && isAccountId(m.account) ? { type: 'nameAccount', account: m.account, agent: 'claude-code' } : undefined;
        case 'copy':
            return typeof m.text === 'string' && m.text.length <= MAX_EXPORT_CHARS ? { type: m.type, text: m.text } : undefined;
        case 'export': {
            if (typeof m.text !== 'string' || m.text.length > MAX_EXPORT_CHARS) {
                return undefined;
            }
            // A choice the page cannot have shown names nothing: the panel's own is used.
            const choice = exportChoice(m.choice);
            return choice ? { type: 'export', text: m.text, choice } : { type: 'export', text: m.text };
        }
        case 'refresh':
        case 'openSettings':
        case 'clear':
        case 'showLog':
        case 'reloadWindow':
            return { type: m.type };
        default:
            return undefined;
    }
}

interface PanelState {
    zone: string;
    range: RangeKey;
    scope: 'all' | 'workspace';
    /** Every agent's sessions, or one's. */
    agent: UsageProvider | 'all';
    /** ALL_ACCOUNTS, or one account's key. */
    account: string;
}

export class UsagePanel implements vscode.Disposable {
    private static current: UsagePanel | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private hold: vscode.Disposable | undefined;
    private state: PanelState;
    private lastPosted = '';
    private lastFragments: PanelFragments | undefined;
    /** The report last shown: what Name… says an account is called now. */
    private lastReport: UsageReport | undefined;
    /** The view last rendered, which a row opened is rendered from at once. */
    private lastView: PanelView | undefined;
    /** The rows whose details the page has open, by id: the page's, which it says. */
    private open: readonly string[] = [];
    /** The page's number for the last account it chose, which each update carries back (see the page's `updateSelect`). */
    private choice = 0;
    private refreshedAt: number | undefined;
    private updating = Promise.resolve();

    /** Show the panel, creating it on first use, and refresh what it shows. */
    static show(context: vscode.ExtensionContext, service: UsageService, log: vscode.LogOutputChannel): void {
        if (UsagePanel.current) {
            UsagePanel.current.panel.reveal();
            void UsagePanel.current.refresh();
            return;
        }
        const panel = vscode.window.createWebviewPanel('llmTokenizer.claudeCodeUsage', 'Agent Usage', vscode.ViewColumn.Active, {
            enableScripts: true,
            // The page is self-contained: nothing on disk is needed.
            localResourceRoots: [],
        });
        panel.iconPath = logoIcon(context.extensionUri);
        try {
            UsagePanel.current = new UsagePanel(panel, context, service, log);
        } catch (error) {
            // No empty tab left open, and no raw message shown: the name
            // only, since what the feature had read could be in the message.
            panel.dispose();
            log.warn(`Agent usage panel: could not be opened (${error instanceof Error ? error.name : 'Error'})`);
            void vscode.window.showErrorMessage('LLM Tokenizer: the Agent Usage panel could not be opened; see the log.');
        }
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        private readonly context: vscode.ExtensionContext,
        private readonly service: UsageService,
        private readonly log: vscode.LogOutputChannel,
    ) {
        const saved = context.globalState.get<Partial<PanelState>>(STATE_KEY);
        const agent = isAgent(saved?.agent) ? saved.agent : 'all';
        this.state = {
            zone: saved?.zone && isTimeZone(saved.zone) ? saved.zone : Intl.DateTimeFormat().resolvedOptions().timeZone,
            range: saved?.range && RANGE_KEYS.includes(saved.range) ? saved.range : '7d',
            scope: saved?.scope === 'workspace' ? 'workspace' : 'all',
            agent,
            // An account kept beside an agent whose sessions are no account's, by a choice that came late, is none.
            account: isAccountFilter(saved?.account) && accountFits(agent, saved.account) ? saved.account : ALL_ACCOUNTS,
        };
        this.hold = service.hold();
        this.disposables.push(
            panel.onDidDispose(() => this.dispose()),
            panel.onDidChangeViewState(() => {
                if (panel.visible && !this.hold) {
                    // Nothing was imported while hidden: look now.
                    this.hold = service.hold();
                    void this.refresh();
                } else if (!panel.visible) {
                    this.hold?.dispose();
                    this.hold = undefined;
                    // Not kept alive while hidden: the page comes back from
                    // its HTML, so that HTML is made the latest.
                    this.setPage(this.lastFragments ?? this.fragmentsWithoutData());
                }
            }),
            panel.webview.onDidReceiveMessage((raw: unknown) => void this.receive(raw)),
            service.onDidChange(() => void this.update(false)),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration(`${CONFIG_SECTION}.${GIVEN_NAMES_SETTING}`) || event.affectsConfiguration(`${CONFIG_SECTION}.${CODEX_NAMES_SETTING}`)) {
                    void this.update(false);
                }
            }),
        );
        this.setPage(this.fragmentsWithoutData());
        // Opening the panel is one of the times a full pass runs.
        void this.refresh();
    }

    private setPage(fragments: PanelFragments): void {
        const nonce = createNonce();
        this.panel.webview.html = renderUsagePage(nonce, contentSecurityPolicy(nonce), fragments);
    }

    dispose(): void {
        UsagePanel.current = undefined;
        this.hold?.dispose();
        this.hold = undefined;
        for (const d of this.disposables) {
            d.dispose();
        }
        this.panel.dispose();
    }

    private async refresh(): Promise<void> {
        // Stamped only when a pass ran: not when it failed, or waits on
        // another window's.
        if (await this.service.refresh()) {
            this.refreshedAt = Date.now();
        }
        await this.update(false);
    }

    private async receive(raw: unknown): Promise<void> {
        const message = parsePanelMessage(raw);
        if (!message) {
            return;
        }
        switch (message.type) {
            case 'ready':
                this.state.zone = message.zone;
                this.open = message.open;
                // A page counts its choices from its start.
                this.choice = 0;
                await this.saveState();
                // A page brought back from hidden starts empty: always answer.
                await this.update(true);
                return;
            case 'refresh':
                // The button says a pass is reading: its end is what a
                // Refresh would show, and the page is told of it.
                if (!this.service.reading) {
                    await this.refresh();
                }
                return;
            case 'setRange':
                this.state.range = message.range;
                await this.saveState();
                await this.update(false);
                return;
            case 'setScope':
                this.state.scope = message.scope;
                await this.saveState();
                await this.update(false);
                return;
            case 'setAgent':
                this.state.agent = message.agent;
                // An account is one agent's: another agent chosen shows none of its sessions.
                if (!accountFits(message.agent, this.state.account)) {
                    this.state.account = ALL_ACCOUNTS;
                }
                await this.saveState();
                await this.update(false);
                return;
            case 'setAccount':
                // A choice made before another agent was: the page offers none of that agent's now.
                if (accountFits(this.state.agent, message.account)) {
                    this.state.account = message.account;
                }
                this.choice = message.choice;
                await this.saveState();
                await this.update(false);
                return;
            case 'nameAccount':
                await (message.agent === 'codex' ? this.nameCodexAccount(message.account) : this.nameAccount(message.account));
                return;
            case 'copy':
                await vscode.env.clipboard.writeText(message.text);
                void vscode.window.showInformationMessage('LLM Tokenizer: sessions copied to the clipboard.');
                return;
            case 'copyValue':
                // The page says Copied itself, in place: no message over it.
                await vscode.env.clipboard.writeText(message.text);
                return;
            case 'details':
                this.showDetails(message.open);
                return;
            case 'export':
                // Named for what the page showed as it made the text, which a
                // choice made since may not have reached yet; dated in its zone.
                await saveCsv({
                    title: 'Export Agent Usage as CSV',
                    name: exportName(message.choice ?? this.state, this.lastReport?.accountsSeen ?? [], localMinute(Date.now(), this.state.zone).slice(0, 10)),
                    text: message.text,
                    what: 'usage CSV',
                });
                return;
            case 'turnOn':
                await turnOnUsage(message.agent);
                return;
            case 'openSettings':
                await openUsageSettings();
                return;
            case 'chooseFolder':
                await this.chooseFolder(message.agent);
                return;
            case 'clear':
                await vscode.commands.executeCommand('llm-tokenizer.clearClaudeCodeUsageHistory');
                return;
            case 'showLog':
                this.log.show();
                return;
            case 'reloadWindow':
                await vscode.commands.executeCommand('workbench.action.reloadWindow');
                return;
        }
    }

    /**
     * Ask for a name for a Codex account, in place of its number: kept in
     * its setting, by its ChatGPT user's id as Codex writes it, where an
     * empty one takes it out again. The name stands for the user, beside
     * each of its workspaces' plans.
     */
    private async nameCodexAccount(user: string): Promise<void> {
        const given = readCodexNames();
        const replaces = this.lastReport ? codexNameReplaces(user, this.lastReport.accountsSeen) : 'its number';
        const typed = await vscode.window.showInputBox({
            title: 'Name a Codex account',
            prompt: `Shown in Agent Usage in place of ${replaces}, beside its plan. Leave it empty to show ${replaces === 'its number' ? 'that' : replaces} again.`,
            value: Object.hasOwn(given, user) ? given[user] : '',
            validateInput: value => ([...value.trim()].length > MAX_GIVEN_NAME ? `At most ${MAX_GIVEN_NAME} characters.` : undefined),
        });
        if (typed === undefined) {
            return;
        }
        const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
        // Kept as the setting holds them, what this version cannot read included; ids compared as written.
        const raw = config.inspect<unknown>(CODEX_NAMES_SETTING)?.globalValue;
        const names: Record<string, unknown> = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
        delete names[user];
        const name = showable(typed, MAX_GIVEN_NAME);
        if (name) {
            names[user] = name;
        }
        try {
            await config.update(CODEX_NAMES_SETTING, Object.keys(names).length > 0 ? names : undefined, vscode.ConfigurationTarget.Global);
        } catch {
            void vscode.window.showErrorMessage('LLM Tokenizer: the name could not be saved in your settings.');
        }
    }

    /**
     * Ask for a name for an account, in place of its email, as Claude Code
     * gives it, or of its number: kept in the setting, by the account's id,
     * where an empty one takes it out again. The prompt names what the name
     * replaces, never one organization's whole label: the name stands for
     * the account, beside each of its organizations.
     */
    private async nameAccount(account: string): Promise<void> {
        const given = readGivenNames();
        const report = this.lastReport;
        const replaces = report ? nameReplaces(account, report.accountsSeen, report.accountNames) : 'its number';
        const plain = report ? accountLabels(report.accountsSeen, report.accountNames, {}) : undefined;
        const organized = report?.accountsSeen.some(a => a.owner?.accountUuid === account && (plain?.get(a.key)?.organization ?? null) !== null) ?? false;
        const typed = await vscode.window.showInputBox({
            title: 'Name a Claude account',
            prompt: `Shown in Agent Usage in place of ${replaces}${organized ? ', beside its organization' : ''}. Leave it empty to show ${
                replaces === 'its number' ? 'that' : replaces
            } again.`,
            value: given[account] ?? '',
            validateInput: value => ([...value.trim()].length > MAX_GIVEN_NAME ? `At most ${MAX_GIVEN_NAME} characters.` : undefined),
        });
        if (typed === undefined) {
            return;
        }
        const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
        // Kept as the setting holds them, what this version cannot read included.
        const raw = config.inspect<unknown>(GIVEN_NAMES_SETTING)?.globalValue;
        const names: Record<string, unknown> = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
        for (const id of Object.keys(names)) {
            if (id.toLowerCase() === account) {
                delete names[id];
            }
        }
        const name = showable(typed, MAX_GIVEN_NAME);
        if (name) {
            names[account] = name;
        }
        try {
            await config.update(GIVEN_NAMES_SETTING, Object.keys(names).length > 0 ? names : undefined, vscode.ConfigurationTarget.Global);
        } catch {
            void vscode.window.showErrorMessage('LLM Tokenizer: the name could not be saved in your settings.');
        }
    }

    /**
     * Ask for an agent's folder: Claude Code's configuration folder, or
     * Codex's home. The folder its records are in, picked by mistake, means
     * its parent: Claude Code's `projects`, Codex's `sessions` or
     * `archived_sessions`.
     */
    private async chooseFolder(agent: UsageProvider): Promise<void> {
        const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: 'Use This Folder',
            title: agent === 'codex' ? "Codex's home folder, the one that contains sessions" : "Claude Code's configuration folder, the one that contains projects",
        });
        const folder = picked?.[0]?.fsPath;
        if (!folder) {
            return;
        }
        const inner = agent === 'codex' ? ['sessions', 'archived_sessions'] : ['projects'];
        const root = inner.includes(path.basename(folder)) ? path.dirname(folder) : folder;
        await vscode.workspace.getConfiguration(CONFIG_SECTION).update(AGENT_SETTINGS[agent].folder, root, vscode.ConfigurationTarget.Global);
    }

    private async saveState(): Promise<void> {
        await this.context.globalState.update(STATE_KEY, this.state);
    }

    /** Post the fragments if they changed, one update at a time; one failing never stops the next. */
    private update(force: boolean): Promise<void> {
        this.updating = this.updating
            .then(async () => {
                // The page's last choice the view is made from: taken with
                // the state, before the report is waited for.
                const choice = this.choice;
                const view = await this.view();
                this.lastView = view;
                const fragments = renderFragments(view);
                this.lastFragments = fragments;
                const serialised = JSON.stringify([fragments, choice]);
                if (force || serialised !== this.lastPosted) {
                    this.lastPosted = serialised;
                    if (this.panel.visible) {
                        await this.panel.webview.postMessage({ type: 'data', fragments, choice });
                    } else {
                        // A hidden page drops what is posted to it, and comes
                        // back from its HTML: that is what is brought up to date.
                        this.setPage(fragments);
                    }
                }
            })
            .catch((error: unknown) => {
                this.log.warn(`Agent usage panel: could not update (${error instanceof Error ? error.name : 'Error'})`);
            });
        return this.updating;
    }

    /**
     * The rows opened or closed: their details rendered at once from the
     * view last shown, asking the service for nothing, and posted outside
     * the updates; and kept with the fragments, so that a page brought back
     * from hidden has them.
     */
    private showDetails(open: readonly string[]): void {
        this.open = open;
        const view = this.lastView;
        if (!view?.report) {
            return;
        }
        const details = renderDetails({ ...view, open }, open);
        if (this.lastFragments) {
            this.lastFragments = { ...this.lastFragments, details };
        }
        void this.panel.webview.postMessage({ type: 'details', details });
    }

    private fragmentsWithoutData(): PanelFragments {
        return renderFragments(this.viewOf(undefined));
    }

    private async view(): Promise<PanelView> {
        // Read once, before the report is asked for: a range or scope chosen
        // while it comes is the next update's. Read again after, the page
        // showed the newly chosen range's button pressed over the figures of
        // the range before.
        const state = { ...this.state };
        const folders =
            state.scope === 'workspace'
                ? (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath)
                : null;
        const agent = state.agent === 'all' ? undefined : state.agent;
        let report = await this.service.report(state.range, state.zone, folders, state.account, agent);
        // An account or an agent the history no longer holds, after a Clear,
        // is no filter left to show: every one is shown again. Not while the
        // history is being read, which may not have reached their sessions.
        const goneAccount = report && state.account !== ALL_ACCOUNTS && !report.accountsSeen.some(a => a.key === state.account);
        const goneAgent = report && state.agent !== 'all' && !report.agentsSeen.includes(state.agent);
        if (report && !this.service.reading && (goneAccount || goneAgent) && this.state.account === state.account && this.state.agent === state.agent) {
            if (goneAccount) {
                this.state.account = state.account = ALL_ACCOUNTS;
            }
            if (goneAgent) {
                this.state.agent = state.agent = 'all';
            }
            await this.saveState();
            report = await this.service.report(state.range, state.zone, folders, state.account, state.agent === 'all' ? undefined : state.agent);
        }
        this.lastReport = report ?? this.lastReport;
        return this.viewOf(report, state);
    }

    private viewOf(report: PanelView['report'], state: PanelState = this.state): PanelView {
        const zone = state.zone;
        const resolved = this.service.roots;
        const codex = this.service.codexRoots;
        const summary = this.service.lastImport;
        const version = (this.context.extension.packageJSON as { version?: unknown }).version;
        const remote = vscode.env.remoteName;
        return {
            status: this.service.status,
            reading: this.service.reading,
            range: state.range,
            scope: state.scope,
            agent: state.agent,
            agentsOn: this.service.agentsOn,
            account: state.account,
            givenNames: readGivenNames(),
            codexNames: readCodexNames(),
            zone,
            where: remote ? `on ${os.hostname()} (${remote})` : '',
            remote: remote !== undefined,
            report,
            modelLabel: id => modelById(id)?.label ?? id,
            roots: (resolved?.candidates ?? []).map(c => ({
                path: c.notAbsolute ? c.path : tildePath(c.path),
                source: sourceLabel(c.source),
                exists: c.exists,
                ...(c.notAbsolute ? { notAbsolute: true as const } : {}),
            })),
            codexRoots: (codex?.candidates ?? []).map(c => ({
                path: c.notAbsolute ? c.path : tildePath(c.path),
                source: codexSourceLabel(c.source),
                exists: c.exists,
                ...(c.notAbsolute ? { notAbsolute: true as const } : {}),
            })),
            accountFiles: (resolved?.accountFiles ?? []).map(f => tildePath(f)),
            historyDisabled: resolved?.historyDisabled ?? false,
            lastImport: summary && {
                files: summary.files,
                read: summary.read,
                skipped: summary.skipped,
                malformed: summary.malformed as Record<string, number>,
                oversizeLines: summary.oversizeLines,
                synthetic: summary.synthetic,
                apiErrors: summary.apiErrors,
                symlinkedFolders: summary.symlinkedFolders,
                unreadableFolders: summary.unreadableFolders,
                elapsedMs: summary.elapsedMs,
            },
            sqliteRuntime: this.service.missingSqlite,
            recoveredFrom: this.service.recoveredFrom,
            extensionVersion: typeof version === 'string' ? version : '',
            refreshedAt: this.refreshedAt,
            formatTime: ms => localMinute(ms, zone),
            // A dash stays a dash.
            formatDate: ms => localMinute(ms, zone).slice(0, 10),
            open: this.open,
        };
    }
}
