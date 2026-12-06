import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { fileNamePart, localDate, rememberExportsIn, safeNamePart, saveCsv } from '../../src/exportFile';
import { localMinute } from '../../src/usage/aggregate';
import { exportName, type ExportChoice } from '../../src/usage/panel';
import type { AccountSeen } from '../../src/usage/report';
import { showMultiFileSummary, type MultiFileSummaryConfig } from '../../src/webview';

/** A Memento kept in memory, as the extension's global state is. */
function memento(): vscode.Memento {
    const kept = new Map<string, unknown>();
    return {
        keys: () => [...kept.keys()],
        get: <T>(key: string, fallback?: T) => (kept.has(key) ? (kept.get(key) as T) : fallback),
        update: (key: string, value: unknown) => (kept.set(key, value), Promise.resolve()),
    };
}

/** The label VS Code gives the command that shows a file in the system's file manager, on this machine. */
const REVEAL = process.platform === 'darwin' ? 'Reveal in Finder' : process.platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder';

/** A path as the editor's Uri gives it back: on Windows, its drive letter in lower case, which the system's own paths have in upper case. */
const asUri = (fsPath: string) => vscode.Uri.file(fsPath).fsPath;

/** Where a window of this machine keeps the last export's folder. */
const LOCAL_FOLDER_KEY = 'llm-tokenizer.export.folder.local';

/**
 * `run` with this process's clock read in `zone`, as a machine set to it
 * reads it: CI's runners read UTC, where a day read in UTC is the local one.
 */
function inZone<T>(zone: string, run: () => T): T {
    const before = process.env.TZ;
    // On Windows Node makes a TZ set ICU's own zone, which deleting it leaves: set back the one in force first.
    const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = zone;
    try {
        return run();
    } finally {
        process.env.TZ = before ?? host;
        if (before === undefined) {
            delete process.env.TZ;
        }
    }
}

/** `object[property]` read as `get` says while `run` runs: what the editor's API gives a test no other way to set. */
async function withProperty<T>(object: object, property: string, get: () => unknown, run: () => Promise<T>): Promise<T> {
    const own = Object.getOwnPropertyDescriptor(object, property);
    Object.defineProperty(object, property, { configurable: true, get });
    try {
        return await run();
    } finally {
        if (own) {
            Object.defineProperty(object, property, own);
        } else {
            delete (object as Record<string, unknown>)[property];
        }
    }
}

suite('export to a file', () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const commands = vscode.commands as unknown as Record<string, unknown>;
    let originals: Record<string, unknown>;
    let tmp: string;
    let asked: vscode.SaveDialogOptions[];
    let answers: (vscode.Uri | undefined)[];
    let messages: string[];
    let offered: string[][];
    let choices: (string | undefined)[];
    let warned: string[];
    let state: vscode.Memento;

    setup(() => {
        tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-export-')));
        originals = {
            showSaveDialog: window.showSaveDialog,
            showInformationMessage: window.showInformationMessage,
            showErrorMessage: window.showErrorMessage,
        };
        asked = [];
        answers = [];
        messages = [];
        offered = [];
        choices = [];
        warned = [];
        window.showSaveDialog = (options: vscode.SaveDialogOptions) => (asked.push(options), Promise.resolve(answers.shift()));
        window.showInformationMessage = (message: string, ...items: string[]) => (messages.push(message), offered.push(items), Promise.resolve(choices.shift()));
        window.showErrorMessage = (message: string) => (messages.push(message), Promise.resolve(undefined));
        state = memento();
        rememberExportsIn(state, { warn: (message: string) => warned.push(message) });
    });

    teardown(() => {
        Object.assign(window, originals);
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('a name is what every file system takes: no separator, no reserved character, no control character, no empty name', () => {
        assert.strictEqual(fileNamePart('token summary/my:project*?'), 'token-summary-my-project');
        assert.strictEqual(fileNamePart('..a\u0007b..'), 'a-b');
        assert.strictEqual(fileNamePart('my project: draft'), 'my-project-draft');
        assert.strictEqual(fileNamePart('<>|'), 'export');
        assert.strictEqual(fileNamePart('x'.repeat(200)).length, 80);
        // Cut within its length, then trimmed: no dash or dot left at its end, and never half a character.
        assert.strictEqual(fileNamePart(`${'a'.repeat(79)}-x`), 'a'.repeat(79));
        assert.strictEqual(fileNamePart(`x${'😀'.repeat(40)}`), `x${'😀'.repeat(39)}`);
        assert.strictEqual(safeNamePart('<>|'), '');
        assert.strictEqual(safeNamePart('my project', 4), 'my-p');
        // The dots a name begins with go before the cut: it keeps its words.
        assert.strictEqual(safeNamePart(`${'.'.repeat(60)}billing`, 55), 'billing');
        // The day as this machine's clock reads it: just before midnight west of
        // Greenwich is the next day in UTC, and just after it east of it the day before.
        const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
        assert.strictEqual(inZone('America/St_Johns', () => localDate(new Date(2026, 10, 3, 23, 59))), '2026-11-03');
        assert.strictEqual(inZone('Asia/Kolkata', () => localDate(new Date(2026, 10, 3, 0, 30))), '2026-11-03');
        // And the zone in force again after, for every test that follows.
        assert.strictEqual(Intl.DateTimeFormat().resolvedOptions().timeZone, host);
    });

    test("Agent Usage's export is named for what it holds: the agent, the account by its number with its agent, the range, the whole history as all, this workspace, and the day", () => {
        const day = '2026-02-14';
        const choice = (c: Partial<ExportChoice>): ExportChoice => ({ range: '7d', scope: 'all', agent: 'all', account: 'all', ...c });
        const A = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const B = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
        const C = '9e8d7c6b-5a49-4382-a716-151413121110';
        const O = '11111111-2222-4333-8444-555555555555';
        const seen: AccountSeen[] = [
            { key: `${A}/`, owner: { accountUuid: A, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 2, organizationOrdinal: 1, organizations: 1, plan: null },
            { key: `${B}/${O}`, owner: { accountUuid: B, organizationUuid: O }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 3, organizationOrdinal: 2, organizations: 2, plan: null },
            { key: `${C}/`, owner: { accountUuid: C, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 1, plan: null },
        ];
        assert.strictEqual(exportName(choice({}), seen, day), 'agent-usage-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ agent: 'codex', range: 'coverage' }), seen, day), 'agent-usage-codex-all-2026-02-14');
        assert.strictEqual(exportName(choice({ agent: 'claude-code', range: 'today', scope: 'workspace' }), seen, day), 'agent-usage-claude-code-today-workspace-2026-02-14');
        // An account by its number, never its label, which can be an email; and
        // its agent, whose alone its rows are, though the page showed every agent's.
        assert.strictEqual(exportName(choice({ account: `${A}/` }), seen, day), 'agent-usage-claude-code-account-2-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ agent: 'claude-code', account: `${A}/` }), seen, day), 'agent-usage-claude-code-account-2-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ account: `${B}/${O}` }), seen, day), 'agent-usage-claude-code-account-3-organization-2-7d-2026-02-14');
        // One not numbered yet, by the digits its label shows meanwhile.
        assert.strictEqual(exportName(choice({ account: `${C}/` }), seen, day), 'agent-usage-claude-code-account-9e8d7c6b-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ account: 'none' }), seen, day), 'agent-usage-claude-code-not-recorded-7d-2026-02-14');
        // Codex's: Account 1 is not Claude Code's Account 1; a second workspace
        // as Codex calls it; one not numbered yet by its user's first characters
        // after `user-`, as its label shows it; and its threads that record none.
        const U = 'user-Q7mV2xK9aBcD3eFg4HiJ5kLm';
        const W1 = '5f0e8a1c-2b3d-4e5f-8a9b-0c1d2e3f4a5b';
        const W2 = '8d7c6b5a-4e3f-4a2b-9c1d-0e9f8a7b6c5d';
        const codex: AccountSeen[] = [
            { key: `codex:${U}/${W1}`, owner: { accountUuid: U, organizationUuid: W1 }, sessions: 2, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 2, plan: 'plus' },
            { key: `codex:${U}/${W2}`, owner: { accountUuid: U, organizationUuid: W2 }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 2, organizations: 2, plan: 'team' },
            { key: 'codex:user-Zz9Yy8Xx7Ww6/', owner: { accountUuid: 'user-Zz9Yy8Xx7Ww6', organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 1, plan: null },
        ];
        assert.strictEqual(exportName(choice({ account: `codex:${U}/${W2}` }), codex, day), 'agent-usage-codex-account-1-workspace-2-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ agent: 'codex', account: 'codex:user-Zz9Yy8Xx7Ww6/' }), codex, day), 'agent-usage-codex-account-Zz9Yy8Xx-7d-2026-02-14');
        assert.strictEqual(exportName(choice({ account: 'codex:none' }), codex, day), 'agent-usage-codex-not-recorded-7d-2026-02-14');
    });

    test('the file chosen holds the text as it came; the next export proposes the folder of the last', async () => {
        const first = vscode.Uri.file(path.join(tmp, 'first.csv'));
        answers.push(first);
        const saved = await saveCsv({ title: 'Export Agent Usage as CSV', name: 'agent-usage-7d-2026-11-30', text: '# note\nday,tokens\n2026-11-30,12', what: 'usage CSV' });
        assert.strictEqual(saved?.fsPath, first.fsPath);
        assert.strictEqual(fs.readFileSync(first.fsPath, 'utf8'), '# note\nday,tokens\n2026-11-30,12');
        assert.strictEqual(path.basename(asked[0].defaultUri?.path ?? ''), 'agent-usage-7d-2026-11-30.csv');
        assert.deepStrictEqual(asked[0].filters?.['CSV files'], ['csv']);
        assert.strictEqual(asked[0].title, 'Export Agent Usage as CSV');
        assert.deepStrictEqual(messages, ['LLM Tokenizer: usage CSV saved as first.csv.']);
        answers.push(vscode.Uri.file(path.join(tmp, 'second.csv')));
        await saveCsv({ title: 't', name: 'next', text: 'a', what: 'usage CSV' });
        assert.strictEqual(asked[1].defaultUri?.fsPath, asUri(path.join(tmp, 'next.csv')));
    });

    test('a dialog dismissed writes nothing and says nothing; a file that cannot be written says why in words, logs only what failed, and is no folder to propose', async () => {
        answers.push(undefined);
        assert.strictEqual(await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' }), undefined);
        assert.deepStrictEqual([fs.readdirSync(tmp), messages], [[], []]);
        const blocked = path.join(tmp, 'blocked');
        fs.writeFileSync(blocked, '');
        answers.push(vscode.Uri.file(path.join(blocked, 'inside.csv')));
        assert.strictEqual(await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' }), undefined);
        assert.deepStrictEqual(messages, ['LLM Tokenizer: the usage CSV could not be saved: a file is where its folder should be.']);
        // The error's code alone: never its message, which names the path.
        assert.deepStrictEqual(warned, ['Export: the usage CSV could not be saved (FileExists)']);
        answers.push(undefined);
        await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        assert.notStrictEqual(path.dirname(asked[2].defaultUri?.fsPath ?? ''), asUri(blocked));
    });

    test('a folder kept that is no longer one, or of no file system here, or no URI at all, is not proposed: the workspace is', async () => {
        const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
        assert.ok(workspace, 'the test host opens a workspace');
        const file = path.join(tmp, 'a-file');
        fs.writeFileSync(file, '');
        for (const kept of [vscode.Uri.file(path.join(tmp, 'gone')).toString(), vscode.Uri.file(file).toString(), 'vscode-remote://ssh-remote+box/home/someone', 'no URI at all']) {
            await state.update(LOCAL_FOLDER_KEY, kept);
            answers.push(undefined);
            await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        }
        const proposed = vscode.Uri.joinPath(workspace, 'n.csv').toString();
        assert.deepStrictEqual(
            asked.map(options => options.defaultUri?.toString()),
            [proposed, proposed, proposed, proposed],
        );
    });

    test("with no folder kept, the workspace's first folder on a disk is proposed, never a virtual one's; with none, the home folder", async () => {
        const disk = vscode.Uri.file(tmp);
        const virtual = { uri: vscode.Uri.parse('vscode-vfs://github/someone/repository'), name: 'repository', index: 0 };
        await withProperty(vscode.workspace, 'workspaceFolders', () => [virtual, { uri: disk, name: 'disk', index: 1 }], async () => {
            answers.push(undefined);
            await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        });
        await withProperty(vscode.workspace, 'workspaceFolders', () => [virtual], async () => {
            answers.push(undefined);
            await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        });
        assert.deepStrictEqual(
            asked.map(options => options.defaultUri?.fsPath),
            [asUri(path.join(tmp, 'n.csv')), asUri(path.join(os.homedir(), 'n.csv'))],
        );
    });

    test("a remote window keeps its own last folder, not this machine's, and offers no file manager of this machine's", async () => {
        const local = path.join(tmp, 'local');
        const remote = path.join(tmp, 'remote');
        fs.mkdirSync(local);
        fs.mkdirSync(remote);
        await state.update(LOCAL_FOLDER_KEY, vscode.Uri.file(local).toString());
        await withProperty(vscode.env, 'remoteName', () => 'ssh-remote', async () => {
            answers.push(vscode.Uri.file(path.join(remote, 'usage.csv')));
            await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
            answers.push(undefined);
            await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        });
        answers.push(undefined);
        await saveCsv({ title: 't', name: 'n', text: 'a', what: 'usage CSV' });
        const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
        assert.deepStrictEqual(
            asked.map(options => path.dirname(options.defaultUri?.fsPath ?? '')),
            [workspace, asUri(remote), asUri(local)],
        );
        assert.deepStrictEqual(offered, [['Open']]);
    });

    test('the message offers to open the file, or to show it where it is, as the editor itself names that', async () => {
        const opened: string[] = [];
        const ran: unknown[][] = [];
        const showTextDocument = window.showTextDocument;
        const executeCommand = commands.executeCommand;
        window.showTextDocument = (uri: vscode.Uri) => (opened.push(uri.fsPath), Promise.resolve(undefined));
        commands.executeCommand = (id: string, uri: vscode.Uri) => (ran.push([id, uri.fsPath]), Promise.resolve(undefined));
        try {
            const file = vscode.Uri.file(path.join(tmp, 'usage.csv'));
            answers.push(file, file, file);
            choices.push('Open', REVEAL, undefined);
            for (let i = 0; i < 3; i++) {
                await saveCsv({ title: 't', name: 'usage', text: 'a', what: 'usage CSV' });
            }
            // The choice is acted on once the message is answered, after the save.
            await new Promise(resolve => setImmediate(resolve));
            assert.deepStrictEqual(offered, [['Open', REVEAL], ['Open', REVEAL], ['Open', REVEAL]]);
            assert.deepStrictEqual(opened, [file.fsPath]);
            assert.deepStrictEqual(ran, [['revealFileInOS', file.fsPath]]);
        } finally {
            window.showTextDocument = showTextDocument;
            commands.executeCommand = executeCommand;
        }
    });

    test("Token Summary's Export CSV… proposes a name for the workspace and the reader's day; a text past the page's limit is not saved", async () => {
        // A summary still open from another suite would be shown again, not this one.
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        let listener: ((message: unknown) => Promise<void>) | undefined;
        let closed: (() => void) | undefined;
        const fake = {
            webview: { html: '', onDidReceiveMessage: (fn: (message: unknown) => Promise<void>) => ((listener = fn), { dispose: () => undefined }) },
            reveal: () => undefined,
            onDidDispose: (fn: () => void) => ((closed = fn), { dispose: () => undefined }),
            dispose: () => closed?.(),
        };
        const config: MultiFileSummaryConfig = {
            totalTokens: 1,
            filesProcessed: 1,
            processedFiles: [{ path: path.join(tmp, 'a.ts'), tokens: 1 }],
            skippedFiles: [],
            ignoredFiles: [],
            modelLabel: 'GPT-5.6 Sol',
            exact: true,
            cancelled: false,
            contextStatus: { percentage: 0, status: 'ok', limit: 922_000 },
        };
        const create = window.createWebviewPanel;
        window.createWebviewPanel = () => fake;
        try {
            assert.strictEqual(showMultiFileSummary(config, vscode.Uri.file(tmp)), fake, 'an earlier summary was shown again');
            await listener?.({ command: 'export', text: 'x'.repeat((16 << 20) + 1), zone: 'UTC' });
            assert.strictEqual(asked.length, 0, 'a text past the limit was offered to save');
            // Fourteen hours ahead of UTC and eleven behind: never one day.
            const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
            const days = zones.map(zone => localMinute(Date.now(), zone).slice(0, 10));
            for (const zone of [...zones, 'Mars/Olympus']) {
                answers.push(undefined);
                await listener?.({ command: 'export', text: 'file,tokens', zone });
            }
            // The test host's workspace is the folder test/fixtures/workspace.
            assert.deepStrictEqual(
                asked.map(options => path.basename(options.defaultUri?.path ?? '')),
                [...days, localDate()].map(day => `token-summary-workspace-${day}.csv`),
            );
            assert.strictEqual(asked[0].title, 'Export Token Summary as CSV');
            // A long workspace name is cut, never the day after it.
            const long = 'customer-portal-backend-service-api-gateway-migration-v2';
            answers.push(undefined);
            await withProperty(vscode.workspace, 'name', () => long, () => listener?.({ command: 'export', text: 'file,tokens', zone: 'UTC' }) ?? Promise.resolve());
            const proposed = path.basename(asked.at(-1)?.defaultUri?.path ?? '');
            const utcDay = localMinute(Date.now(), 'UTC').slice(0, 10);
            assert.ok(proposed.startsWith('token-summary-customer-portal-') && proposed.endsWith(`-${utcDay}.csv`) && proposed.length <= 84, proposed);
        } finally {
            window.createWebviewPanel = create;
            fake.dispose();
        }
    });
});
