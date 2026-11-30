import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { logoIcon } from '../../src/logo';
import { emptyTotals, localMinute } from '../../src/usage/aggregate';
import type { ImportSummary } from '../../src/usage/importer';
import { UsagePanel, exportName, openUsageSettings } from '../../src/usage/panel';
import { detailId, type PanelFragments } from '../../src/usage/render';
import { buildReport, type RangeKey, type UsageReport } from '../../src/usage/report';
import type { Reading, UsageService } from '../../src/usage/usageService';

/** A history of three requests, none of them in the range shown; the whole history's span is the report's unless one is given. */
function quietReport(overrides: Partial<UsageReport> = {}): UsageReport {
    const built = buildReport(
        { sums: [], sessions: [], compactions: [], limitHits: [], coverage: { start: null, newest: null, requests: 3, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 } },
        { range: '7d', zone: 'UTC', now: Date.UTC(2026, 9, 10, 12), scope: 'all' },
    );
    return { ...built, ...overrides, history: overrides.history ?? overrides.coverage ?? built.history };
}

/** A webview panel that records what is done to it, hidden and shown by the test. */
function fakePanel() {
    const viewState = new vscode.EventEmitter<vscode.WebviewPanelOnDidChangeViewStateEvent>();
    const disposed = new vscode.EventEmitter<void>();
    const messages = new vscode.EventEmitter<unknown>();
    const pages: string[] = [];
    const posted: PanelFragments[] = [];
    /** Every message posted, as posted: updates, and the details of rows opened. */
    const raw: { type: string; details?: Record<string, string> }[] = [];
    /** The number of the page's last account choice each post carried back. */
    const choices: (number | undefined)[] = [];
    let gone = false;
    const panel = {
        visible: true,
        webview: {
            get html(): string {
                return pages.at(-1) ?? '';
            },
            set html(value: string) {
                pages.push(value);
            },
            postMessage: (message: { type: string; fragments: PanelFragments; choice?: number; details?: Record<string, string> }) => {
                raw.push(message);
                if (message.type === 'data') {
                    posted.push(message.fragments);
                    choices.push(message.choice);
                }
                return Promise.resolve(true);
            },
            onDidReceiveMessage: messages.event,
        },
        onDidChangeViewState: viewState.event,
        onDidDispose: disposed.event,
        reveal: () => setVisible(true),
        dispose: () => {
            if (!gone) {
                gone = true;
                disposed.fire();
            }
        },
    };
    const setVisible = (visible: boolean) => {
        panel.visible = visible;
        viewState.fire({ webviewPanel: panel as unknown as vscode.WebviewPanel });
    };
    return { panel, pages, posted, raw, choices, setVisible, send: (message: unknown) => messages.fire(message), disposed: () => gone };
}

/** The service as the panel uses it; `counts` records each use. */
function fakeService() {
    const counts = { holds: 0, releases: 0, refreshes: 0 };
    const changed = new vscode.EventEmitter<void>();
    const fake = {
        status: 'ready',
        roots: undefined,
        lastImport: undefined,
        missingSqlite: undefined,
        recoveredFrom: undefined,
        onDidChange: changed.event,
        /** What the next refresh returns: a summary when a pass ran. */
        passes: undefined as ImportSummary | undefined,
        report: quietReport(),
        /** In place of `report`, a report per range, as it comes. */
        reportFor: undefined as ((range: RangeKey) => Promise<UsageReport>) | undefined,
        reading: undefined as Reading | undefined,
        /** A hold that throws, as one did whose watchers could not start. */
        holdThrows: false,
        agentsOn: { 'claude-code': true, codex: false },
    };
    const service = {
        get status() {
            return fake.status;
        },
        get roots() {
            return fake.roots;
        },
        get lastImport() {
            return fake.lastImport;
        },
        get missingSqlite() {
            return fake.missingSqlite;
        },
        get recoveredFrom() {
            return fake.recoveredFrom;
        },
        get reading() {
            return fake.reading;
        },
        get agentsOn() {
            return fake.agentsOn;
        },
        onDidChange: fake.onDidChange,
        hold: () => {
            if (fake.holdThrows) {
                throw new TypeError("Cannot read properties of null (reading 'trim')");
            }
            counts.holds++;
            return new vscode.Disposable(() => counts.releases++);
        },
        refresh: () => {
            counts.refreshes++;
            return Promise.resolve(fake.passes);
        },
        report: (range: RangeKey) => (fake.reportFor ? fake.reportFor(range) : Promise.resolve(fake.report)),
    };
    return { service: service as unknown as UsageService, counts, fake, changed: () => changed.fire() };
}

/** An extension context whose global state is kept, as the editor keeps it between sessions. */
function fakeContext(): vscode.ExtensionContext {
    const state = new Map<string, unknown>();
    return {
        globalState: {
            get: (key: string) => state.get(key),
            update: (key: string, value: unknown) => (state.set(key, value), Promise.resolve()),
        },
        extension: { packageJSON: { version: '2.2.0' } },
        extensionUri: vscode.Uri.file(path.join(os.tmpdir(), 'llm-tokenizer-extension')),
    } as unknown as vscode.ExtensionContext;
}

let context = fakeContext();
const warnings: string[] = [];
let logShown = 0;
const log = { warn: (m: string) => warnings.push(m), show: () => logShown++ } as unknown as vscode.LogOutputChannel;

async function until(condition: () => boolean, ms = 2_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!condition() && Date.now() < deadline) {
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.ok(condition(), 'timed out');
}

/** Let the panel's promise chains run. */
async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) {
        await new Promise<void>(resolve => setImmediate(resolve));
    }
}

suite('usage panel', () => {
    let page: ReturnType<typeof fakePanel>;
    let create: typeof vscode.window.createWebviewPanel;

    setup(() => {
        page = fakePanel();
        context = fakeContext();
        warnings.length = 0;
        logShown = 0;
        create = vscode.window.createWebviewPanel.bind(vscode.window);
        (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = () => page.panel;
    });

    teardown(() => {
        (vscode.window as unknown as { createWebviewPanel: unknown }).createWebviewPanel = create;
        page.panel.dispose();
    });

    test("its tab shows the logo's T", () => {
        const { service } = fakeService();
        UsagePanel.show(context, service, log);
        assert.deepStrictEqual((page.panel as { iconPath?: unknown }).iconPath, logoIcon(context.extensionUri));
    });

    test('brought back from hidden, it holds the service again and looks at once', async () => {
        const { service, counts } = fakeService();
        UsagePanel.show(context, service, log);
        await settle();
        assert.deepStrictEqual(counts, { holds: 1, releases: 0, refreshes: 1 });

        page.setVisible(false);
        assert.deepStrictEqual(counts, { holds: 1, releases: 1, refreshes: 1 });
        // Its tab clicked, not the command: nothing else would look.
        page.setVisible(true);
        await settle();
        assert.deepStrictEqual(counts, { holds: 2, releases: 1, refreshes: 2 });
    });

    test('hidden, its page is rebuilt from the latest data, so it comes back showing that', async () => {
        const { service } = fakeService();
        UsagePanel.show(context, service, log);
        await until(() => page.posted.length > 0);
        assert.ok(page.panel.webview.html.includes('Reading the agents'), 'the first page should wait for data');

        page.setVisible(false);
        assert.ok(page.panel.webview.html.includes('No requests fall in this range.'), 'the hidden page is still the empty one');
    });

    test('what changes while it is hidden is in the page it comes back from', async () => {
        const { service, fake, changed } = fakeService();
        UsagePanel.show(context, service, log);
        await until(() => page.posted.length > 0);
        page.setVisible(false);
        const posts = page.posted.length;
        fake.report = quietReport({ coverage: { ...quietReport().coverage, requests: 0 } });
        changed();
        await until(() => page.panel.webview.html.includes('No requests have been read yet'));
        assert.strictEqual(page.posted.length, posts, 'posted to a hidden page, which drops it');
    });

    test('the refreshed time is shown only after a pass that ran', async () => {
        const { service, fake } = fakeService();
        // Another window holds the import, or it failed: no pass ran here.
        UsagePanel.show(context, service, log);
        await until(() => page.posted.length > 0);
        assert.ok(!page.posted.at(-1)?.status.includes('refreshed '), 'stamped though no pass ran');

        fake.passes = {} as ImportSummary;
        page.send({ type: 'refresh' });
        await until(() => page.posted.at(-1)?.status.includes('refreshed ') === true);
    });

    test('a time its zone cannot place is a dash, and the update still goes out', async () => {
        const { service, fake } = fakeService();
        const session = {
            provider: 'claude-code' as const,
            sessionId: 's',
            project: { kind: 'root' as const, path: '/repo' },
            label: 'repo',
            accounts: ['none'],
            accountsSince: [9e15],
            moreAccounts: 0,
            projectKey: 'root:/repo',
            firstTs: 9e15,
            lastTs: 9e15,
            activeMs: 0,
            totals: emptyTotals(),
            models: [],
            compactions: [],
        };
        fake.report = quietReport({ sessions: [session] });
        UsagePanel.show(context, service, log);
        await until(() => page.posted.length > 0 || warnings.length > 0);
        assert.deepStrictEqual(warnings, []);
        // After the agent's column.
        assert.strictEqual(page.posted.at(-1)?.copy.rows[0]?.[1], '—');
    });

    test("the page brought back is always answered; otherwise only what changed is sent", async () => {
        const { service, fake, changed } = fakeService();
        UsagePanel.show(context, service, log);
        // The zone first, so that the next ready changes nothing.
        page.send({ type: 'ready', zone: 'Asia/Tokyo' });
        await until(() => page.posted.length > 0);
        await settle();
        const sent = page.posted.length;
        // Nothing new: nothing sent.
        changed();
        await settle();
        assert.strictEqual(page.posted.length, sent);
        // A page brought back from hidden starts empty, so it is answered all the same.
        page.send({ type: 'ready', zone: 'Asia/Tokyo' });
        await until(() => page.posted.length === sent + 1);
        // New data is sent.
        fake.report = quietReport({ coverage: { ...quietReport().coverage, requests: 4 } });
        changed();
        await until(() => page.posted.length === sent + 2);
    });

    test('its range, scope, account and the reader\'s zone are kept for the next time it opens', async () => {
        const { service, fake } = fakeService();
        fake.report = quietReport({ accountsSeen: [{ key: 'none', owner: null, sessions: 1, firstTs: 1, lastTs: 1, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null }] });
        UsagePanel.show(context, service, log);
        page.send({ type: 'ready', zone: 'Asia/Tokyo' });
        page.send({ type: 'setRange', range: '30d' });
        page.send({ type: 'setScope', scope: 'workspace' });
        page.send({ type: 'setAccount', account: 'none' });
        await settle();
        page.panel.dispose();

        page = fakePanel();
        const reopened: { range?: string; scope?: string; zone?: string; account?: string }[] = [];
        UsagePanel.show(
            context,
            {
                ...service,
                report: (range: string, zone: string, folders: string[] | null, account?: string) => (
                    reopened.push({ range, zone, scope: folders ? 'workspace' : 'all', account }), Promise.resolve(undefined)
                ),
            } as unknown as UsageService,
            log,
        );
        await until(() => reopened.length > 0);
        assert.deepStrictEqual(reopened[0], { range: '30d', zone: 'Asia/Tokyo', scope: 'workspace', account: 'none' });
    });

    test("each update carries back the number of the page's last account choice, counted afresh by a page just loaded", async () => {
        const { service } = fakeService();
        UsagePanel.show(context, service, log);
        page.send({ type: 'ready', zone: 'UTC' });
        await settle();
        assert.strictEqual(page.choices.at(-1), 0);
        page.send({ type: 'setAccount', account: 'none', choice: 5 });
        await until(() => page.choices.at(-1) === 5);
        // The same view, a new choice: posted all the same, so that the page knows.
        page.send({ type: 'setAccount', account: 'none', choice: 6 });
        await until(() => page.choices.at(-1) === 6);
        page.send({ type: 'ready', zone: 'UTC' });
        await until(() => page.choices.at(-1) === 0);
    });

    test('an update carries the choice its view was made from, not one made while its report was read', async () => {
        const { service, fake } = fakeService();
        const waiting: (() => void)[] = [];
        fake.reportFor = () => new Promise<UsageReport>(resolve => waiting.push(() => resolve(quietReport())));
        UsagePanel.show(context, service, log);
        await until(() => waiting.length > 0);
        waiting.splice(0).forEach(go => go());
        await settle();
        page.send({ type: 'setAccount', account: 'none', choice: 1 });
        await until(() => waiting.length > 0);
        // The next choice, while the first one's report is read.
        page.send({ type: 'setAccount', account: 'all', choice: 2 });
        await settle();
        const before = page.choices.length;
        waiting.splice(0).forEach(go => go());
        await until(() => page.choices.length > before);
        assert.strictEqual(page.choices[before], 1);
        for (let i = 0; i < 5 && page.choices.at(-1) !== 2; i++) {
            waiting.splice(0).forEach(go => go());
            await settle();
        }
        assert.strictEqual(page.choices.at(-1), 2);
    });

    test('an account the history no longer holds, after a Clear, gives way to every account, once the history is read', async () => {
        const { service, fake } = fakeService();
        const asked: (string | undefined)[] = [];
        const gone = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b/';
        (service as unknown as { report: unknown }).report = (_range: string, _zone: string, _folders: unknown, account?: string) => (
            asked.push(account), Promise.resolve(quietReport({ account: account ?? 'all' }))
        );
        // While it is read, the account may only not be reached yet.
        fake.reading = { by: 'this window', files: 3 };
        UsagePanel.show(context, service, log);
        page.send({ type: 'setAccount', account: gone });
        await until(() => asked.includes(gone));
        await settle();
        assert.ok(!asked.includes('all'), JSON.stringify(asked));
        fake.reading = undefined;
        asked.length = 0;
        page.send({ type: 'setRange', range: '30d' });
        await until(() => asked.includes('all'));
        assert.deepStrictEqual(asked, [gone, 'all']);
        assert.strictEqual((context.globalState.get('llm-tokenizer.claudeCodeUsage.panel') as { account?: string }).account, 'all');
    });

    test('a name given in the settings shows at once', async () => {
        const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const { service, fake } = fakeService();
        fake.report = quietReport({
            accountsSeen: [
                { key: `${id}/`, owner: { accountUuid: id, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null },
                { key: 'none', owner: null, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null },
            ],
        });
        UsagePanel.show(context, service, log);
        await until(() => page.posted.some(p => p.controls.includes('>Account 1</option>')));
        const config = vscode.workspace.getConfiguration('llm-tokenizer');
        try {
            await config.update('claudeCodeAccountNames', { [id]: 'Work' }, vscode.ConfigurationTarget.Global);
            await until(() => page.posted.at(-1)?.controls.includes('>Work</option>') === true);
        } finally {
            await config.update('claudeCodeAccountNames', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    test("a name given to a Codex account in its settings shows at once", async () => {
        const user = 'user-Q7mV2xK9aBcD3eFg4HiJ5kLm';
        const { service, fake } = fakeService();
        fake.report = quietReport({
            accountsSeen: [
                { key: `codex:${user}/`, owner: { accountUuid: user, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: 'plus' },
                { key: 'codex:none', owner: null, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null },
            ],
        });
        UsagePanel.show(context, service, log);
        await until(() => page.posted.some(p => p.controls.includes('>Account 1 (Plus)</option>')));
        const config = vscode.workspace.getConfiguration('llm-tokenizer');
        try {
            await config.update('codexAccountNames', { [user]: 'Work' }, vscode.ConfigurationTarget.Global);
            await until(() => page.posted.at(-1)?.controls.includes('>Work (Plus)</option>') === true);
        } finally {
            await config.update('codexAccountNames', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    test('Name… asks for a name and keeps it in the setting by account id; empty takes it out, Escape changes nothing', async () => {
        const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const { service, fake } = fakeService();
        fake.report = quietReport({
            accountsSeen: [{ key: `${id}/`, owner: { accountUuid: id, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null }],
            accountNames: [{ accountUuid: id, organizationUuid: null, email: 'a@example.com', organizationName: null }],
        });
        const updates: unknown[][] = [];
        const asked: vscode.InputBoxOptions[] = [];
        const answers: (string | undefined)[] = ['  Work ', '', undefined];
        let stored: Record<string, unknown> | undefined = { 'something-else': 'kept', [id.toUpperCase()]: 'Old' };
        const workspace = vscode.workspace as unknown as Record<string, unknown>;
        const window = vscode.window as unknown as Record<string, unknown>;
        const originals = { getConfiguration: workspace.getConfiguration, showInputBox: window.showInputBox };
        workspace.getConfiguration = () => ({
            get: (key: string) => (key === 'claudeCodeAccountNames' ? stored : undefined),
            inspect: () => ({ globalValue: stored }),
            update: (key: string, value: unknown, target: unknown) => (
                updates.push([key, value, target]), (stored = value as Record<string, unknown> | undefined), Promise.resolve()
            ),
        });
        window.showInputBox = (options: vscode.InputBoxOptions) => (asked.push(options), Promise.resolve(answers.shift()));
        try {
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0 || page.pages.length > 1);
            await settle();
            page.send({ type: 'nameAccount', account: id });
            await until(() => updates.length === 1);
            assert.deepStrictEqual(updates[0], ['claudeCodeAccountNames', { 'something-else': 'kept', [id]: 'Work' }, vscode.ConfigurationTarget.Global]);
            // What it would show otherwise, and the name given before, case and all.
            assert.ok(asked[0]?.prompt?.includes('in place of a@example.com.'), asked[0]?.prompt);
            assert.strictEqual(asked[0]?.value, 'Old');
            assert.strictEqual(asked[0]?.validateInput?.('x'.repeat(61)), 'At most 60 characters.');
            page.send({ type: 'nameAccount', account: id });
            await until(() => updates.length === 2);
            assert.deepStrictEqual(updates[1], ['claudeCodeAccountNames', { 'something-else': 'kept' }, vscode.ConfigurationTarget.Global]);
            page.send({ type: 'nameAccount', account: id });
            await until(() => asked.length === 3);
            await settle();
            assert.strictEqual(updates.length, 2);
        } finally {
            Object.assign(workspace, { getConfiguration: originals.getConfiguration });
            Object.assign(window, { showInputBox: originals.showInputBox });
        }
    });

    test("Name… on a Codex account keeps its name in Codex's own setting, by its ChatGPT user's id as Codex writes it, case and all", async () => {
        const user = 'user-Q7mV2xK9aBcD3eFg4HiJ5kLm';
        const { service, fake } = fakeService();
        fake.report = quietReport({
            accountsSeen: [{ key: `codex:${user}/ws`, owner: { accountUuid: user, organizationUuid: 'ws' }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 3, organizationOrdinal: 1, organizations: 1, plan: 'plus' }],
        });
        const updates: unknown[][] = [];
        const asked: vscode.InputBoxOptions[] = [];
        const answers: (string | undefined)[] = ['  Work ', ''];
        // Another id that differs in case alone is another user's: kept as it is.
        let stored: Record<string, unknown> | undefined = { [user.toLowerCase()]: 'Someone else', [user]: 'Old' };
        const workspace = vscode.workspace as unknown as Record<string, unknown>;
        const window = vscode.window as unknown as Record<string, unknown>;
        const originals = { getConfiguration: workspace.getConfiguration, showInputBox: window.showInputBox };
        workspace.getConfiguration = () => ({
            get: (key: string) => (key === 'codexAccountNames' ? stored : undefined),
            inspect: (key: string) => (key === 'codexAccountNames' ? { globalValue: stored } : undefined),
            update: (key: string, value: unknown, target: unknown) => (
                updates.push([key, value, target]), (stored = value as Record<string, unknown> | undefined), Promise.resolve()
            ),
        });
        window.showInputBox = (options: vscode.InputBoxOptions) => (asked.push(options), Promise.resolve(answers.shift()));
        try {
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0 || page.pages.length > 1);
            await settle();
            page.send({ type: 'nameAccount', account: user, agent: 'codex' });
            await until(() => updates.length === 1);
            assert.deepStrictEqual(updates[0], ['codexAccountNames', { [user.toLowerCase()]: 'Someone else', [user]: 'Work' }, vscode.ConfigurationTarget.Global]);
            assert.strictEqual(asked[0]?.title, 'Name a Codex account');
            assert.ok(asked[0]?.prompt?.includes('in place of Account 3, beside its plan.'), asked[0]?.prompt);
            assert.strictEqual(asked[0]?.value, 'Old');
            page.send({ type: 'nameAccount', account: user, agent: 'codex' });
            await until(() => updates.length === 2);
            assert.deepStrictEqual(updates[1], ['codexAccountNames', { [user.toLowerCase()]: 'Someone else' }, vscode.ConfigurationTarget.Global]);
        } finally {
            Object.assign(workspace, { getConfiguration: originals.getConfiguration });
            Object.assign(window, { showInputBox: originals.showInputBox });
        }
    });

    test("Name… says the name stands in place of the email, beside its organization, never one organization's whole label", async () => {
        const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const acme = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
        const beta = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
        const { service, fake } = fakeService();
        const row = (organizationUuid: string, organization: number) => ({
            key: `${id}/${organizationUuid}`,
            owner: { accountUuid: id, organizationUuid },
            sessions: 1,
            firstTs: 1,
            lastTs: 2,
            ordinal: 2,
            organizationOrdinal: organization,
            organizations: 2,
            plan: null,
        });
        fake.report = quietReport({
            accountsSeen: [row(acme, 1), row(beta, 2)],
            accountNames: [
                { accountUuid: id, organizationUuid: acme, email: 'a@example.com', organizationName: 'Acme' },
                { accountUuid: id, organizationUuid: beta, email: null, organizationName: 'Beta' },
            ],
        });
        const asked: vscode.InputBoxOptions[] = [];
        const window = vscode.window as unknown as Record<string, unknown>;
        const original = window.showInputBox;
        window.showInputBox = (options: vscode.InputBoxOptions) => (asked.push(options), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0 || page.pages.length > 1);
            await settle();
            page.send({ type: 'nameAccount', account: id });
            await until(() => asked.length === 1);
            assert.strictEqual(asked[0]?.prompt, 'Shown in Agent Usage in place of a@example.com, beside its organization. Leave it empty to show a@example.com again.');
        } finally {
            Object.assign(window, { showInputBox: original });
        }
    });

    test("Name… says so too where the label cuts a long email before its organization", async () => {
        const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const acme = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
        const email = `${'x'.repeat(90)}@example.com`;
        const { service, fake } = fakeService();
        fake.report = quietReport({
            accountsSeen: [{ key: `${id}/${acme}`, owner: { accountUuid: id, organizationUuid: acme }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null }],
            accountNames: [{ accountUuid: id, organizationUuid: acme, email, organizationName: 'Acme Corp' }],
        });
        const asked: vscode.InputBoxOptions[] = [];
        const window = vscode.window as unknown as Record<string, unknown>;
        const original = window.showInputBox;
        window.showInputBox = (options: vscode.InputBoxOptions) => (asked.push(options), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0 || page.pages.length > 1);
            await settle();
            page.send({ type: 'nameAccount', account: id });
            await until(() => asked.length === 1);
            assert.ok(asked[0]?.prompt?.startsWith(`Shown in Agent Usage in place of ${email}, beside its organization.`), asked[0]?.prompt);
        } finally {
            Object.assign(window, { showInputBox: original });
        }
    });

    test("Export CSV… asks where to save the file, named for what the page showed as it made the text, on the page's day", async () => {
        const { service } = fakeService();
        const window = vscode.window as unknown as Record<string, unknown>;
        const original = window.showSaveDialog;
        const asked: vscode.SaveDialogOptions[] = [];
        window.showSaveDialog = (options: vscode.SaveDialogOptions) => (asked.push(options), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0 || page.pages.length > 1);
            // Fourteen hours ahead of UTC and eleven behind: never one day,
            // whatever this machine's clock says.
            const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
            const days = zones.map(zone => localMinute(Date.now(), zone).slice(0, 10));
            page.send({ type: 'setRange', range: '30d' });
            for (const zone of zones) {
                page.send({ type: 'ready', zone });
                page.send({ type: 'export', text: 'day,tokens' });
                await until(() => asked.length === zones.indexOf(zone) + 1);
            }
            // What the page showed, though the panel has gone on to another range since.
            page.send({ type: 'export', text: 'day,tokens', choice: { range: 'today', scope: 'workspace', agent: 'codex', account: 'all' } });
            await until(() => asked.length === 3);
            const all = { range: '30d', scope: 'all', agent: 'all', account: 'all' } as const;
            assert.deepStrictEqual(
                asked.map(options => path.basename(options.defaultUri?.path ?? '')),
                [`${exportName(all, [], days[0])}.csv`, `${exportName(all, [], days[1])}.csv`, `agent-usage-codex-today-workspace-${days[1]}.csv`],
            );
        } finally {
            window.showSaveDialog = original;
        }
    });

    test("a row opened is rendered at once from the view last shown, asking the service for nothing; the next update and a page brought back carry it", async () => {
        const { service, fake, changed } = fakeService();
        const row = {
            provider: 'claude-code' as const,
            sessionId: 'session-9',
            project: { kind: 'root' as const, path: '/repo' },
            label: 'repo',
            accounts: [],
            accountsSince: [],
            moreAccounts: 0,
            projectKey: 'root:/repo',
            firstTs: Date.UTC(2026, 9, 10, 11),
            lastTs: Date.UTC(2026, 9, 10, 11),
            activeMs: 0,
            totals: emptyTotals(),
            models: [],
            compactions: [],
        };
        fake.report = quietReport({ sessions: [row] });
        let reports = 0;
        const watched = { ...service, report: (...args: Parameters<UsageService['report']>) => (reports++, service.report(...args)) } as unknown as UsageService;
        UsagePanel.show(context, watched, log);
        await until(() => page.posted.length > 0);
        await settle();
        const asked = reports;
        const id = detailId('s', 'claude-code\u0000session-9');
        page.send({ type: 'details', open: [id] });
        await until(() => page.raw.some(m => m.type === 'details'));
        const answer = page.raw.find(m => m.type === 'details');
        assert.deepStrictEqual(Object.keys(answer?.details ?? {}), [id]);
        assert.ok(answer?.details?.[id]?.includes('<span class="id">session-9</span>'));
        assert.strictEqual(reports, asked, 'the service was asked again');
        // Hidden at once, before any update: the page it comes back from has it.
        page.setVisible(false);
        // Embedded in its script, as data: its markup escaped for it.
        assert.ok(page.pages.at(-1)?.includes(`${JSON.stringify(id)}:`) && page.pages.at(-1)?.includes('session-9\\u003c/span'), 'the hidden page has no details of the row open');
        // Shown again, the next update carries it.
        page.setVisible(true);
        changed();
        await until(() => page.posted.at(-1)?.details[id] !== undefined);
        // Closed: none.
        page.send({ type: 'details', open: [] });
        await until(() => page.raw.filter(m => m.type === 'details').length === 2);
        assert.deepStrictEqual(page.raw.filter(m => m.type === 'details').at(-1)?.details, {});
    });

    test('each action the page can ask for does what it says, and nothing else', async () => {
        // Copy writes the clipboard, which the editor does not let a test
        // replace, and which is the developer's own: its message is checked
        // by parsePanelMessage's test instead, and Export's file by its own.
        const { service } = fakeService();
        const ran: unknown[][] = [];
        const original = vscode.commands.executeCommand;
        (vscode.commands as unknown as Record<string, unknown>).executeCommand = (...args: unknown[]) => (ran.push(args), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            page.send({ type: 'openSettings' });
            page.send({ type: 'clear' });
            page.send({ type: 'showLog' });
            page.send({ type: 'openFile', path: '/etc/passwd' });
            // Run by the recorder above: nothing reloads.
            page.send({ type: 'reloadWindow' });
            await settle();
            assert.deepStrictEqual(ran, [
                ['workbench.action.openSettings', { query: '@ext:matteoteodori.llm-tokenizer' }],
                ['llm-tokenizer.clearClaudeCodeUsageHistory'],
                ['workbench.action.reloadWindow'],
            ]);
            assert.strictEqual(logShown, 1);
        } finally {
            (vscode.commands as unknown as Record<string, unknown>).executeCommand = original;
        }
    });

    test('a range chosen while a report is fetched is never shown pressed over that report', async () => {
        // Found capturing the README's GIF: the page could say 30 days, pressed,
        // over the 7 days' figures fetched just before the click, until the
        // next post came.
        const { service, fake } = fakeService();
        const requestsIn: Record<RangeKey, number> = { today: 1, '7d': 7, '30d': 30, coverage: 99 };
        let release!: () => void;
        const held = new Promise<void>(resolve => (release = resolve));
        let calls = 0;
        fake.reportFor = async range => {
            if (calls++ === 0) {
                await held;
            }
            const totals = emptyTotals();
            totals.input = totals.processed = requestsIn[range] * 1_000;
            totals.coverage = { start: Date.UTC(2026, 9, 10, 9), newest: Date.UTC(2026, 9, 10, 10), requests: requestsIn[range], incompleteRequests: 0 };
            return quietReport({ range, totals });
        };
        UsagePanel.show(context, service, log);
        page.send({ type: 'ready', zone: 'UTC' });
        await settle();
        // The first update waits for its report, 7 days', when 30 days is chosen.
        page.send({ type: 'setRange', range: '30d' });
        await settle();
        release();
        await until(() => page.posted.some(p => p.controls.includes('data-range="30d" aria-pressed="true"')));
        await settle();
        for (const post of page.posted) {
            const pressed = (/data-range="([^"]+)" aria-pressed="true"/.exec(post.controls)?.[1] ?? '') as RangeKey;
            assert.ok(post.body.includes(`${requestsIn[pressed]} requests`), `${pressed} shown pressed over another range's report`);
        }
    });

    test('Turn On, on the off page, turns the feature on at the user level, and nothing else', async () => {
        // In a remote window VS Code writes a machine setting given for the
        // user to the host's own settings, where it applies.
        const { service, fake } = fakeService();
        fake.status = 'off';
        const updates: unknown[][] = [];
        const errors: unknown[][] = [];
        const workspace = vscode.workspace as unknown as Record<string, unknown>;
        const window = vscode.window as unknown as Record<string, unknown>;
        const originals = { getConfiguration: workspace.getConfiguration, showErrorMessage: window.showErrorMessage };
        workspace.getConfiguration = (section: string) => ({
            update: (key: string, value: unknown, target: unknown) => (updates.push([section, key, value, target]), Promise.resolve()),
        });
        window.showErrorMessage = (...args: unknown[]) => (errors.push(args), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            page.send({ type: 'turnOn', agent: 'claude-code' });
            await until(() => updates.length > 0);
            await settle();
            assert.deepStrictEqual(updates, [['llm-tokenizer', 'enableClaudeCodeUsage', true, vscode.ConfigurationTarget.Global]]);
            // Turned on, it says nothing: the page that follows shows it.
            assert.deepStrictEqual(errors, []);
        } finally {
            Object.assign(workspace, { getConfiguration: originals.getConfiguration });
            Object.assign(window, { showErrorMessage: originals.showErrorMessage });
        }
    });

    test('a Turn On the settings refuse says so, and offers the Settings editor, which says why', async () => {
        const { service, fake } = fakeService();
        fake.status = 'off';
        const errors: unknown[][] = [];
        const ran: unknown[][] = [];
        const workspace = vscode.workspace as unknown as Record<string, unknown>;
        const window = vscode.window as unknown as Record<string, unknown>;
        const commands = vscode.commands as unknown as Record<string, unknown>;
        const originals = { getConfiguration: workspace.getConfiguration, showErrorMessage: window.showErrorMessage, executeCommand: commands.executeCommand };
        workspace.getConfiguration = () => ({ update: () => Promise.reject(new Error('Unable to write into user settings.')) });
        window.showErrorMessage = (...args: unknown[]) => (errors.push(args), Promise.resolve('Open Settings'));
        commands.executeCommand = (...args: unknown[]) => (ran.push(args), Promise.resolve(undefined));
        try {
            UsagePanel.show(context, service, log);
            page.send({ type: 'turnOn', agent: 'claude-code' });
            await until(() => ran.length > 0);
            assert.deepStrictEqual(errors, [['LLM Tokenizer: Claude Code usage could not be turned on here.', 'Open Settings']]);
            assert.deepStrictEqual(ran, [['workbench.action.openSettings', { query: '@ext:matteoteodori.llm-tokenizer' }]]);
        } finally {
            Object.assign(workspace, { getConfiguration: originals.getConfiguration });
            Object.assign(window, { showErrorMessage: originals.showErrorMessage });
            Object.assign(commands, { executeCommand: originals.executeCommand });
        }
    });

    test('what is being read reaches the page, and a Refresh clicked meanwhile waits for it rather than queue another', async () => {
        const { service, counts, fake } = fakeService();
        fake.reading = { by: 'this window', files: 10, of: 100 };
        UsagePanel.show(context, service, log);
        await until(() => page.posted.length > 0);
        assert.ok(page.posted.at(-1)?.body.includes('Still reading the agents&#39; records: 10 of 100 files.'), page.posted.at(-1)?.body.slice(0, 300));
        await settle();
        page.send({ type: 'refresh' });
        await settle();
        assert.strictEqual(counts.refreshes, 1, 'a Refresh ran during the pass: only the panel opening should have');
        fake.reading = undefined;
        page.send({ type: 'refresh' });
        await until(() => counts.refreshes === 2);
    });

    test('a panel that cannot be built leaves no empty tab, and no hold, and the next one opens', async () => {
        // T-5: the editor title showed the raw TypeError, an empty tab stayed
        // open, and the next panel waited on "Reading…" for good.
        const { service, fake, counts } = fakeService();
        const shown: string[] = [];
        const window = vscode.window as unknown as Record<string, unknown>;
        const originalError = window.showErrorMessage;
        window.showErrorMessage = (message: string) => (shown.push(message), Promise.resolve(undefined));
        try {
            fake.holdThrows = true;
            assert.doesNotThrow(() => UsagePanel.show(context, service, log));
            assert.ok(page.disposed(), 'the empty tab was left open');
            assert.deepStrictEqual(warnings, ['Agent usage panel: could not be opened (TypeError)']);
            assert.deepStrictEqual(shown, ['LLM Tokenizer: the Agent Usage panel could not be opened; see the log.']);
            fake.holdThrows = false;
            page = fakePanel();
            UsagePanel.show(context, service, log);
            await until(() => page.posted.length > 0);
            assert.deepStrictEqual([counts.holds, page.disposed()], [1, false]);
        } finally {
            window.showErrorMessage = originalError;
        }
    });

    test('in a remote window, Open Settings opens the remote settings, the only ones that apply there', async () => {
        const ran: unknown[][] = [];
        const original = vscode.commands.executeCommand;
        (vscode.commands as unknown as Record<string, unknown>).executeCommand = (...args: unknown[]) => (ran.push(args), Promise.resolve(undefined));
        try {
            await openUsageSettings('ssh-remote');
            await openUsageSettings(undefined);
        } finally {
            (vscode.commands as unknown as Record<string, unknown>).executeCommand = original;
        }
        const query = { query: '@ext:matteoteodori.llm-tokenizer' };
        assert.deepStrictEqual(ran, [
            ['workbench.action.openRemoteSettings', query],
            ['workbench.action.openSettings', query],
        ]);
    });

    test("an agent chosen is kept and asked for; an account is one agent's: another agent chosen drops it, its own keeps it", async () => {
        const { service, fake } = fakeService();
        fake.report = quietReport({ agentsSeen: ['claude-code', 'codex'] });
        const asked: [string | undefined, string | undefined][] = [];
        // Each agent's sessions that record none are in the history: no filter here is one a Clear took away.
        const unrecorded = (key: string) => ({ key, owner: null, sessions: 1, firstTs: 1, lastTs: 1, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null });
        const watched = {
            ...service,
            report: (_range: string, _zone: string, _folders: string[] | null, account?: string, agent?: string) => (
                asked.push([account, agent]),
                Promise.resolve(
                    quietReport({
                        agentsSeen: ['claude-code', 'codex'],
                        agent: (agent as 'codex' | undefined) ?? 'all',
                        account: account ?? 'all',
                        accountsSeen: [unrecorded('none'), unrecorded('codex:none')],
                    }),
                )
            ),
        } as unknown as UsageService;
        UsagePanel.show(context, watched, log);
        page.send({ type: 'setAccount', account: 'none', choice: 1 });
        await until(() => asked.some(([account]) => account === 'none'));
        page.send({ type: 'setAgent', agent: 'codex' });
        await until(() => asked.some(([, agent]) => agent === 'codex'));
        assert.deepStrictEqual(asked.at(-1), ['all', 'codex']);
        const kept = context.globalState.get('llm-tokenizer.claudeCodeUsage.panel') as { agent?: string; account?: string };
        assert.deepStrictEqual([kept.agent, kept.account], ['codex', 'all']);
        // A Claude Code account chosen on a page from before Codex was, sent late: none of Codex's, so none taken.
        const before = asked.length;
        page.send({ type: 'setAccount', account: 'none', choice: 2 });
        await until(() => asked.length > before);
        assert.deepStrictEqual(asked.at(-1), ['all', 'codex']);
        // Its number still goes back with the update, so the page takes the host's value again.
        await until(() => page.choices.at(-1) === 2);
        assert.strictEqual((context.globalState.get('llm-tokenizer.claudeCodeUsage.panel') as { account?: string }).account, 'all');
        // One of Codex's own is taken, kept beside it, and dropped once Claude Code is chosen.
        page.send({ type: 'setAccount', account: 'codex:none', choice: 3 });
        await until(() => asked.some(([account]) => account === 'codex:none'));
        assert.deepStrictEqual(asked.at(-1), ['codex:none', 'codex']);
        page.send({ type: 'setAgent', agent: 'all' });
        await until(() => asked.some(([, agent]) => agent === undefined) && asked.at(-1)?.[1] === undefined);
        assert.deepStrictEqual(asked.at(-1), ['codex:none', undefined]);
        page.send({ type: 'setAgent', agent: 'claude-code' });
        await until(() => asked.at(-1)?.[1] === 'claude-code');
        assert.deepStrictEqual(asked.at(-1), ['all', 'claude-code']);
    });

    test("a Claude Code account kept beside Codex, as an older page could keep it, is none once the panel opens again", async () => {
        await context.globalState.update('llm-tokenizer.claudeCodeUsage.panel', { agent: 'codex', account: 'none' });
        const { service } = fakeService();
        const asked: [string | undefined, string | undefined][] = [];
        const watched = {
            ...service,
            report: (_range: string, _zone: string, _folders: string[] | null, account?: string, agent?: string) => (
                asked.push([account, agent]), Promise.resolve(quietReport({ agentsSeen: ['claude-code', 'codex'], agent: (agent as 'codex' | undefined) ?? 'all', account: account ?? 'all' }))
            ),
        } as unknown as UsageService;
        UsagePanel.show(context, watched, log);
        await until(() => asked.length > 0);
        assert.deepStrictEqual(asked[0], ['all', 'codex']);
    });

    test("an agent the history no longer holds, after a Clear, is no filter left: every agent's is shown again", async () => {
        const { service } = fakeService();
        const asked: (string | undefined)[] = [];
        const watched = {
            ...service,
            report: (_range: string, _zone: string, _folders: string[] | null, _account?: string, agent?: string) => (
                asked.push(agent), Promise.resolve(quietReport({ agentsSeen: ['claude-code'], agent: (agent as 'codex' | undefined) ?? 'all' }))
            ),
        } as unknown as UsageService;
        UsagePanel.show(context, watched, log);
        page.send({ type: 'setAgent', agent: 'codex' });
        await until(() => asked.includes('codex') && asked.at(-1) === undefined);
        assert.strictEqual((context.globalState.get('llm-tokenizer.claudeCodeUsage.panel') as { agent?: string }).agent, 'all');
    });

    test("Codex's Turn On turns Codex's reading on, and its Choose Folder… takes a sessions folder picked for its home", async () => {
        const { service, fake } = fakeService();
        fake.status = 'off';
        const updates: unknown[][] = [];
        const workspace = vscode.workspace as unknown as Record<string, unknown>;
        const original = { getConfiguration: workspace.getConfiguration, showOpenDialog: vscode.window.showOpenDialog };
        const picked = path.join(os.tmpdir(), 'codex-elsewhere', 'sessions');
        workspace.getConfiguration = (section: string) => ({
            get: () => undefined,
            inspect: () => undefined,
            update: (key: string, value: unknown, target: unknown) => (updates.push([section, key, value, target]), Promise.resolve()),
        });
        (vscode.window as unknown as Record<string, unknown>).showOpenDialog = () => Promise.resolve([vscode.Uri.file(picked)]);
        try {
            UsagePanel.show(context, service, log);
            page.send({ type: 'turnOn', agent: 'codex' });
            page.send({ type: 'chooseFolder', agent: 'codex' });
            await until(() => updates.length >= 2);
            assert.deepStrictEqual(updates, [
                ['llm-tokenizer', 'enableCodexUsage', true, vscode.ConfigurationTarget.Global],
                ['llm-tokenizer', 'codexDataDirectory', vscode.Uri.file(path.dirname(picked)).fsPath, vscode.ConfigurationTarget.Global],
            ]);
        } finally {
            Object.assign(workspace, { getConfiguration: original.getConfiguration });
            (vscode.window as unknown as Record<string, unknown>).showOpenDialog = original.showOpenDialog;
        }
    });

    test("Choose Folder sets the data folder for the user, and a projects folder picked means its parent", async () => {
        const { service } = fakeService();
        const config = () => vscode.workspace.getConfiguration('llm-tokenizer');
        const before = config().inspect('claudeCodeDataDirectory')?.globalValue;
        const picked = path.join(os.tmpdir(), 'claude-elsewhere', 'projects');
        const originalDialog = vscode.window.showOpenDialog;
        (vscode.window as unknown as Record<string, unknown>).showOpenDialog = () => Promise.resolve([vscode.Uri.file(picked)]);
        try {
            UsagePanel.show(context, service, log);
            page.send({ type: 'chooseFolder', agent: 'claude-code' });
            // As the editor gives it back: on Windows, with a lower-case drive letter.
            const expected = vscode.Uri.file(path.dirname(picked)).fsPath;
            await until(() => config().inspect('claudeCodeDataDirectory')?.globalValue === expected, 5_000);
            assert.strictEqual(config().inspect('claudeCodeDataDirectory')?.workspaceValue, undefined);
        } finally {
            (vscode.window as unknown as Record<string, unknown>).showOpenDialog = originalDialog;
            await config().update('claudeCodeDataDirectory', before, vscode.ConfigurationTarget.Global);
        }
    });
});
