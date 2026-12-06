import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Worker } from 'worker_threads';
import * as vscode from 'vscode';

import { logoIcon } from '../../src/logo';
import { showMultiFileSummary, type MultiFileSummaryConfig } from '../../src/webview';
import { downloadsAllowed, resolveInitialModel, settingsChangeEffects } from '../../src/extension';
import { DEBOUNCE_DELAY_MS, PROJECT_UPDATE_DELAY_MS, STORAGE_KEY } from '../../src/constants';
import { accuracyOf } from '../../src/tokenizer/encoders';
import { MODELS, MODEL_ALIASES, type ModelInfo } from '../../src/tokenizer/registry';

const EXTENSION_ID = 'matteoteodori.llm-tokenizer';
const CONFIG = 'llm-tokenizer';

/**
 * A log channel that only records. VS Code hands back the existing channel for
 * a name, and a real one disposed before it has finished opening, as a
 * synchronous test does, stays registered but closed: every later channel of
 * that name throws "Channel has been closed", failing whatever suite runs next.
 */
function recordingChannel(lines: string[] = []): vscode.LogOutputChannel {
    const record = (message: string): void => {
        lines.push(message);
    };
    return { trace: record, debug: record, info: record, warn: record, error: record } as unknown as vscode.LogOutputChannel;
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** Waits for `condition`, failing with `what` when it has not held within ten seconds. */
async function until(condition: () => boolean, what: string): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        assert.ok(Date.now() - started < 10_000, `timed out waiting for ${what}`);
        await sleep(25);
    }
}

/**
 * The count requests the tokenizer worker is sent, and a way to hold them.
 *
 * Nothing in the API says what the activated extension asks its worker, but
 * the worker is a thread of this process, so the prototype's postMessage sees
 * every request. A held request reaches the worker only on `release`, which
 * lets a test act while a count is in flight.
 */
function spyOnCounts(options: { hold?: boolean } = {}) {
    const original = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage');
    assert.ok(original, 'Worker.prototype.postMessage is not where this spy expects it');
    const post = original.value as (this: Worker, message: unknown, transfer?: unknown) => void;
    const requests: { text: string; spec: string }[] = [];
    let held: (() => void)[] | undefined = options.hold ? [] : undefined;

    Object.defineProperty(Worker.prototype, 'postMessage', {
        ...original,
        value(this: Worker, message: unknown, transfer?: unknown): void {
            const request = message as { type?: unknown; text?: unknown; spec?: unknown } | null;
            if (request?.type === 'count' && typeof request.text === 'string') {
                requests.push({ text: request.text, spec: JSON.stringify(request.spec) });
                if (held) {
                    held.push(() => post.call(this, message, transfer));
                    return;
                }
            }
            post.call(this, message, transfer);
        },
    });

    const release = (): void => {
        const waiting = held ?? [];
        held = undefined;
        waiting.forEach(send => send());
    };
    return {
        requests,
        /** How many times `text` was sent, by any model. */
        times: (text: string) => requests.filter(r => r.text === text).length,
        /** Let every held request through, and hold no more. */
        release,
        restore(): void {
            release();
            Object.defineProperty(Worker.prototype, 'postMessage', original);
        },
    };
}

/**
 * What the activated extension's status bar items are told, as "show <id>" or
 * "hide <id>".
 *
 * Nothing in the API reads an item back, but the items share one prototype,
 * so a probe of our own reaches the show and hide that the extension's call.
 */
function spyOnStatusItems() {
    const probe = vscode.window.createStatusBarItem('llm-tokenizer.test-probe');
    const prototype = Object.getPrototypeOf(probe) as Record<'show' | 'hide', (this: vscode.StatusBarItem) => void>;
    probe.dispose();
    const original = { show: prototype.show, hide: prototype.hide };
    const events: string[] = [];
    for (const name of ['show', 'hide'] as const) {
        prototype[name] = function (this: vscode.StatusBarItem): void {
            events.push(`${name} ${this.id}`);
            original[name].call(this);
        };
    }
    return {
        events,
        restore(): void {
            prototype.show = original.show;
            prototype.hide = original.hide;
        },
    };
}

/** The information notices shown until `restore`. */
function captureNotices() {
    const window = vscode.window as unknown as { showInformationMessage: unknown };
    const original = window.showInformationMessage;
    const notices: string[] = [];
    window.showInformationMessage = (message: string) => (notices.push(message), Promise.resolve(undefined));
    return {
        notices,
        restore: () => {
            window.showInformationMessage = original;
        },
    };
}

/**
 * Remove a folder `openFile` wrote to. Windows refuses to delete it while the
 * editor still watches a file it had open, for a moment after the editors
 * close.
 */
function removeOpened(dir: string): void {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}

/** A file written to `dir` and opened. */
async function openFile(dir: string, name: string, text: string): Promise<vscode.TextDocument> {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return vscode.workspace.openTextDocument(vscode.Uri.file(file));
}

/** The model the extension counts with now: the one Count Tokens names for `document`. */
async function countingWith(document: vscode.TextDocument): Promise<ModelInfo> {
    await vscode.window.showTextDocument(document, { preview: false });
    const { notices, restore } = captureNotices();
    try {
        await vscode.commands.executeCommand('llm-tokenizer.countTokens');
    } finally {
        restore();
    }
    const notice = notices.at(-1) ?? '';
    const model = MODELS.find(m => notice.endsWith(`(${m.label})`));
    assert.ok(model, `no model is named in "${notice}"`);
    return model;
}

/** A model to switch to: estimated, so nothing is downloaded, and named unlike `from`. */
function otherThan(from: ModelInfo): ModelInfo {
    const model = MODELS.find(m => accuracyOf(m.encoder) === 'estimated' && m.label !== from.label);
    assert.ok(model);
    return model;
}

/**
 * Whether the `defaultModel` setting moves the model the extension counts
 * with, as it does for someone who has never picked one from the status bar.
 * A test profile in which one was picked ignores the setting.
 */
async function settingMovesModel(probe: vscode.TextDocument, to: ModelInfo): Promise<boolean> {
    const config = vscode.workspace.getConfiguration(CONFIG);
    const original = config.inspect<string>('defaultModel')?.globalValue;
    try {
        await config.update('defaultModel', to.id, vscode.ConfigurationTarget.Global);
        return (await countingWith(probe)).id === to.id;
    } finally {
        await config.update('defaultModel', original, vscode.ConfigurationTarget.Global);
    }
}

suite('extension', () => {
    suiteSetup(async () => {
        const extension = vscode.extensions.getExtension(EXTENSION_ID);
        assert.ok(extension, `${EXTENSION_ID} is not installed in the test host`);
        await extension.activate();
    });

    test('activates', () => {
        assert.strictEqual(vscode.extensions.getExtension(EXTENSION_ID)?.isActive, true);
    });

    test('the test host reads a stand-in Claude Code config, never the real one', () => {
        // .vscode-test.mjs points CLAUDE_CONFIG_DIR at a fixture, and passes
        // --force-disable-user-env so the login shell's environment cannot
        // override it. Without both, a test could read ~/.claude.
        const fixtures = path.resolve(__dirname, '..', '..', '..', 'test', 'fixtures');
        const configDir = process.env.CLAUDE_CONFIG_DIR;
        // Windows names one folder in either case, its drive letter included:
        // the runner writes D:, and the extension host's own paths say d:.
        const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
        assert.ok(
            configDir && fold(path.resolve(configDir)).startsWith(fold(fixtures + path.sep)),
            `CLAUDE_CONFIG_DIR is ${configDir ?? 'unset'}, not inside ${fixtures}`,
        );
    });

    test('a legacy id in the setting does not fabricate a stored choice', async () => {
        // A non-empty globalState is the sentinel for "the user has picked a
        // model". Migrating an aliased `defaultModel` wrote one, which turned a
        // user who had never picked into one who had — permanently. Their
        // setting was ignored from then on, and the live settings-change
        // handler, gated on global state being empty, went dead with it. 41 of
        // the 69 ids the v1.3.0 dropdown offered are aliases today.
        const writes: [string, unknown][] = [];
        const context = (saved: string | undefined): vscode.ExtensionContext =>
            ({
                globalState: {
                    get: (key: string) => (key === STORAGE_KEY ? saved : undefined),
                    update: (key: string, value: unknown) => {
                        writes.push([key, value]);
                        return Promise.resolve();
                    },
                },
            } as unknown as vscode.ExtensionContext);

        // This file is a second module instance from the one the host activated,
        // so the module's own channel was never assigned; pass one in.
        const channel = recordingChannel();

        const config = vscode.workspace.getConfiguration(CONFIG);
        const original = config.inspect<string>('defaultModel')?.globalValue;
        const alias = Object.keys(MODEL_ALIASES)[0];
        assert.ok(alias, 'the registry should carry at least one alias to test with');

        await config.update('defaultModel', alias, vscode.ConfigurationTarget.Global);
        try {
            const resolved = resolveInitialModel(context(undefined), channel);

            // The alias still resolves — the setting keeps working.
            assert.strictEqual(resolved.id, MODEL_ALIASES[alias]);
            // …but nothing was stored, so the user has still not "picked".
            assert.deepStrictEqual(writes, [], `activation stored ${JSON.stringify(writes)}`);

            // A stale *saved* id is still migrated: that is what the write is for.
            resolveInitialModel(context(alias), channel);
            assert.deepStrictEqual(writes, [[STORAGE_KEY, MODEL_ALIASES[alias]]]);
        } finally {
            await config.update('defaultModel', original, vscode.ConfigurationTarget.Global);
        }
    });

    test('a change of case alone migrates a saved choice without a notice', () => {
        // MiniMax's ids were re-cased in 2.1.2 to the form its API documents.
        // The model is the same, so telling the user it is "no longer
        // available" and switching them to it would be false.
        const writes: [string, unknown][] = [];
        const notices: string[] = [];
        const context = (saved: string): vscode.ExtensionContext =>
            ({
                globalState: {
                    get: (key: string) => (key === STORAGE_KEY ? saved : undefined),
                    update: (key: string, value: unknown) => {
                        writes.push([key, value]);
                        return Promise.resolve();
                    },
                },
            } as unknown as vscode.ExtensionContext);
        const notify = (message: string) => notices.push(message);
        const logged: string[] = [];
        const channel = recordingChannel(logged);

        const aliases = Object.entries(MODEL_ALIASES);
        const recased = aliases.find(([from, to]) => from.toLowerCase() === to.toLowerCase());
        const replaced = aliases.find(([from, to]) => from.toLowerCase() !== to.toLowerCase());
        assert.ok(recased && replaced, 'the registry should carry both kinds of alias to test with');

        assert.strictEqual(resolveInitialModel(context(recased[0]), channel, notify).id, recased[1]);
        assert.deepStrictEqual(writes, [[STORAGE_KEY, recased[1]]]);
        assert.strictEqual(notices.length, 0, `a re-cased id notified: ${JSON.stringify(notices)}`);
        assert.ok(logged.some(line => line.includes(`"${recased[0]}" is now "${recased[1]}"`)), logged.join('\n'));

        // A model that really was replaced still says so.
        resolveInitialModel(context(replaced[0]), channel, notify);
        assert.strictEqual(notices.length, 1, `expected one notice, got ${JSON.stringify(notices)}`);
        assert.ok(notices[0].includes(`"${replaced[0]}" is no longer available`), notices[0]);
    });

    test('only a setting that changes a count or the display rescans the workspace', () => {
        // Every llm-tokenizer.* change rescanned the whole workspace, a toggle
        // of downloadTokenizers included, which changes neither; turning it on
        // instead waited for a reload to start the download.
        const changed = (...keys: string[]) => ({
            affectsConfiguration: (section: string) =>
                keys.some(key => key === section || key.startsWith(`${section}.`)),
        });

        assert.deepStrictEqual(settingsChangeEffects(changed(`${CONFIG}.downloadTokenizers`)), {
            rescan: false,
            download: true,
            usage: false,
            usagePanel: false,
        });
        for (const key of ['ignoreGitignoredFiles', 'defaultModel', 'statusBarDisplay', 'enableProjectScan']) {
            assert.deepStrictEqual(
                settingsChangeEffects(changed(`${CONFIG}.${key}`)),
                { rescan: true, download: false, usage: false, usagePanel: false },
                key,
            );
        }
        // Claude Code usage reads no workspace file, so it never rescans.
        for (const key of [
            'llm-tokenizer.enableClaudeCodeUsage',
            'llm-tokenizer.claudeCodeDataDirectory',
            'claudeCode.environmentVariables',
            'llm-tokenizer.enableCodexUsage',
            'llm-tokenizer.codexDataDirectory',
        ]) {
            assert.deepStrictEqual(settingsChangeEffects(changed(key)), { rescan: false, download: false, usage: true, usagePanel: false }, key);
        }
        // A name given to an account only changes what the panel shows: no import.
        for (const key of ['llm-tokenizer.claudeCodeAccountNames', 'llm-tokenizer.codexAccountNames']) {
            assert.deepStrictEqual(settingsChangeEffects(changed(key)), { rescan: false, download: false, usage: false, usagePanel: true }, key);
        }
        assert.deepStrictEqual(settingsChangeEffects(changed('editor.fontSize')), {
            rescan: false,
            download: false,
            usage: false,
            usagePanel: false,
        });

        // A setting added later must be given an effect here too, or changing
        // it would do nothing until the window reloads.
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            contributes: { configuration: { properties: Record<string, unknown> } };
        };
        for (const key of Object.keys(manifest.contributes.configuration.properties)) {
            const effects = settingsChangeEffects(changed(key));
            assert.ok(effects.rescan || effects.download || effects.usage || effects.usagePanel, `changing ${key} has no effect`);
        }
    });

    test("a workspace can turn tokenizer downloads off for itself, never on against the person's own setting", () => {
        // A repository's .vscode/settings.json set to true made the extension
        // contact huggingface.co for someone who had turned downloads off,
        // in Restricted Mode too.
        const at = (value: { globalValue?: boolean; workspaceValue?: boolean; workspaceFolderValue?: boolean }) =>
            downloadsAllowed({ inspect: <T>() => ({ key: 'downloadTokenizers', defaultValue: true as T, ...value }) as never });
        assert.strictEqual(at({}), true);
        assert.strictEqual(at({ globalValue: false }), false);
        assert.strictEqual(at({ globalValue: false, workspaceValue: true }), false);
        assert.strictEqual(at({ globalValue: false, workspaceFolderValue: true }), false);
        assert.strictEqual(at({ workspaceValue: false }), false);
        assert.strictEqual(at({ globalValue: true, workspaceFolderValue: false }), false);
        assert.strictEqual(at({ globalValue: true, workspaceValue: true }), true);
    });

    test('repeated summaries reuse one panel instead of stacking up', () => {
        // Every run used to create its own panel. Ten counts left ten tabs, each
        // created with retainContextWhenHidden and each holding its rendered
        // page and a live message handler closed over that run's paths.
        const summary = (n: number): MultiFileSummaryConfig => ({
            totalTokens: n,
            filesProcessed: 1,
            processedFiles: [{ path: `/repo/run${n}.ts`, tokens: n }],
            skippedFiles: [],
            ignoredFiles: [],
            modelLabel: 'GPT-5.6 Sol',
            exact: true,
            cancelled: false,
            contextStatus: { percentage: 0, status: 'ok', limit: 922_000 },
        });

        const extensionUri = vscode.extensions.getExtension(EXTENSION_ID)?.extensionUri;
        assert.ok(extensionUri);
        const first = showMultiFileSummary(summary(1), extensionUri);
        try {
            // Its tab shows the logo's T, as every page of the extension does.
            assert.deepStrictEqual(first.iconPath, logoIcon(extensionUri));
            for (let i = 2; i <= 5; i++) {
                assert.strictEqual(
                    showMultiFileSummary(summary(i), extensionUri),
                    first,
                    `run ${i} created a second panel`,
                );
            }
        } finally {
            first.dispose();
        }

        // Closing it releases the reference, so the next run opens a fresh one
        // rather than reviving a disposed panel.
        const reopened = showMultiFileSummary(summary(6), extensionUri);
        try {
            assert.notStrictEqual(reopened, first, 'a disposed panel was reused');
        } finally {
            reopened.dispose();
        }
    });

    test('registers every contributed command', async () => {
        // The list used to be written out here by hand, so a command added to
        // the manifest and never registered would still have passed: the class
        // of bug that blocked 2.1.0, with manifest and code disagreeing and
        // nothing to catch it. The manifest is now the list.
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            contributes: { commands: { command: string }[] };
        };
        const contributed = manifest.contributes.commands.map(c => c.command);
        assert.ok(contributed.length > 0, 'the manifest contributes no commands');

        const registered = new Set(await vscode.commands.getCommands(true));
        for (const command of contributed) {
            assert.ok(registered.has(command), `${command} is contributed but not registered`);
        }
    });

    test('every menu names a contributed command, and every command icon is a file that ships', () => {
        const extension = vscode.extensions.getExtension(EXTENSION_ID);
        assert.ok(extension);
        const manifest = extension.packageJSON as {
            contributes: {
                commands: { command: string; icon?: string | { light: string; dark: string } }[];
                menus: Record<string, { command: string; when?: string; group?: string }[]>;
            };
        };
        const contributed = new Set(manifest.contributes.commands.map(c => c.command));
        for (const [menu, items] of Object.entries(manifest.contributes.menus)) {
            for (const item of items) {
                assert.ok(contributed.has(item.command), `${menu} names ${item.command}, which is not contributed`);
            }
        }
        // A missing file is an empty button. .vscodeignore lets media/*.png into the VSIX.
        // A Windows checkout ends its lines with CRLF.
        const shipped = fs.readFileSync(path.join(extension.extensionPath, '.vscodeignore'), 'utf8').split(/\r?\n/).includes('!media/*.png');
        const files = (icon: string | { light: string; dark: string } | undefined) => (icon === undefined ? [] : typeof icon === 'string' ? [icon] : [icon.light, icon.dark]);
        for (const { command, icon } of manifest.contributes.commands) {
            for (const file of files(icon)) {
                assert.ok(fs.existsSync(path.join(extension.extensionPath, file)), `${command}'s icon ${file} does not exist`);
                assert.ok(shipped && /^media\/[^/]+\.png$/.test(file), `${command}'s icon ${file} is not one the VSIX ships`);
            }
        }
        // The usage panel is one click from any editor's title, the panel's
        // own included, for whoever has Claude Code's extension or the
        // feature on: off, it opens the page that says what turning it on
        // reads and keeps. Not for everyone, most of whom count tokens for
        // other models.
        const title = manifest.contributes.menus['editor/title']?.find(item => item.command === 'llm-tokenizer.showClaudeCodeUsage');
        assert.ok(title?.group?.startsWith('navigation'), 'Show Claude Code Usage is not a button in the editor title');
        assert.strictEqual(
            title?.when,
            'config.llm-tokenizer.enableClaudeCodeUsage || config.llm-tokenizer.enableCodexUsage || llm-tokenizer.agentInstalled',
            "the button shows for everyone, or hides from someone with Claude Code's extension or the feature on",
        );
        // The button and the tabs are one icon: the logo's T.
        const show = manifest.contributes.commands.find(c => c.command === 'llm-tokenizer.showClaudeCodeUsage');
        const tab = logoIcon(extension.extensionUri);
        assert.deepStrictEqual(files(show?.icon).map(file => vscode.Uri.joinPath(extension.extensionUri, file).toString()), [tab.light.toString(), tab.dark.toString()]);
    });

    test('every contributed setting is readable with its declared type', () => {
        // `llm-tokenizer.defaultModel` was contributed, documented, and offered
        // 69 values in the settings UI while no code ever read it. This asserts
        // that each setting the manifest declares resolves to its type, and to
        // one of its values where it has an enum.
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            contributes: {
                configuration: { properties: Record<string, { type: string; enum?: unknown[] }> };
            };
        };
        const properties = Object.entries(manifest.contributes.configuration.properties);
        assert.ok(properties.length > 0, 'the manifest contributes no settings');

        const config = vscode.workspace.getConfiguration(CONFIG);
        for (const [key, schema] of properties) {
            assert.ok(key.startsWith(`${CONFIG}.`), `${key} is outside the ${CONFIG} section`);
            const value = config.get<unknown>(key.slice(CONFIG.length + 1));
            const expected = { integer: 'number', array: 'object' }[schema.type] ?? schema.type;
            assert.strictEqual(typeof value, expected, `${key} does not resolve to a ${schema.type}`);
            if (schema.enum) {
                assert.ok(schema.enum.includes(value), `${key} resolves to ${String(value)}, outside its enum`);
            }
        }
    });

    test('the contributed default model is one the extension knows about', async () => {
        const { findModel } = await import('../../src/tokenizer/registry');
        const configured = vscode.workspace.getConfiguration(CONFIG).get<string>('defaultModel');
        assert.ok(configured);
        assert.ok(findModel(configured), `contributed default "${configured}" is not a known model`);
    });

    test('the settings dropdown matches the registry exactly', async () => {
        // package.json is generated from the registry; if the two drift, the
        // settings UI offers ids the extension cannot resolve.
        const { MODELS } = await import('../../src/tokenizer/registry');
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            contributes: {
                configuration: {
                    properties: Record<
                        string,
                        { enum?: string[]; enumItemLabels?: string[]; enumDescriptions?: string[] }
                    >;
                };
            };
        };

        const setting = manifest.contributes.configuration.properties[`${CONFIG}.defaultModel`];
        assert.deepStrictEqual(setting.enum, MODELS.map(m => m.id));
        assert.deepStrictEqual(setting.enumItemLabels, MODELS.map(m => m.label));

        // enumDescriptions was the one array nothing compared, and it is the one
        // that carries the accuracy claim — the sentence telling a user whether
        // a model is counted exactly or estimated. A registry entry could change
        // encoder kind and the dropdown would keep making the old promise.
        const { accuracyOf } = await import('../../src/tokenizer/encoders');
        const wording = {
            exact: 'exact',
            'after-download': 'exact once the tokenizer is downloaded',
            estimated: 'estimated — no public tokenizer',
        } as const;

        assert.strictEqual(setting.enumDescriptions?.length, MODELS.length);
        MODELS.forEach((model, index) => {
            const description = setting.enumDescriptions?.[index] ?? '';
            assert.ok(
                description.startsWith(`${model.provider} · `),
                `${model.id}: "${description}" does not name its provider`,
            );
            assert.ok(
                description.endsWith(` · ${wording[accuracyOf(model.encoder)]}`),
                `${model.id}: "${description}" does not match its encoder's accuracy`,
            );
        });
    });

    test('the manifest default and defaultModel() are the same model', async () => {
        // These were independent: MODELS[0] on one side, a hand-edited manifest
        // value on the other, corrected only when it named a model that had been
        // removed. They could therefore point at two different models with
        // nothing failing — and after GPT-6 Astra was added at the top of the
        // registry, MODELS[0] stopped being the right default at all.
        const { defaultModel } = await import('../../src/tokenizer/registry');
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            contributes: {
                configuration: { properties: Record<string, { default?: string }> };
            };
        };

        const setting = manifest.contributes.configuration.properties[`${CONFIG}.defaultModel`];
        assert.strictEqual(setting.default, defaultModel().id);
    });

    test('outermost workspace roots cover every file exactly once', async () => {
        // The nested-root fix shipped in 2.1.0 lived inside refreshProjectCount,
        // which no test reached: reverting it left all 150 tests green while
        // every file under a nested root was counted twice in the workspace
        // total, colouring the badge against a limit the project had not hit.
        const { outermostFolders } = await import('../../src/extension');
        const folder = (p: string, index: number): vscode.WorkspaceFolder => ({
            uri: vscode.Uri.file(p),
            name: p,
            index,
        });

        const names = (folders: readonly vscode.WorkspaceFolder[]): string[] =>
            outermostFolders(folders).map(f => f.uri.path);

        // A nested root is dropped; its files are covered by the outer walk.
        assert.deepStrictEqual(
            names([folder('/repo', 0), folder('/repo/packages/web', 1), folder('/other', 2)]),
            ['/repo', '/other'],
        );
        // The same URI twice contributes one root, not two.
        assert.deepStrictEqual(names([folder('/repo', 0), folder('/repo', 1)]), ['/repo']);
        // A shared prefix is not containment: /repo/src does not contain /repo/src-gen.
        assert.deepStrictEqual(
            names([folder('/repo/src', 0), folder('/repo/src-gen', 1)]),
            ['/repo/src', '/repo/src-gen'],
        );
        // Order of declaration does not matter.
        assert.deepStrictEqual(
            names([folder('/repo/packages/web', 0), folder('/repo', 1)]),
            ['/repo'],
        );
        assert.deepStrictEqual(names([]), []);
    });

    test('every downloadable model is reachable from the extension host', async () => {
        // The blocker this test exists for: the download gate in extension.ts
        // read `kind !== 'hf'`, so when a second downloadable kind was added
        // for Kimi, every Kimi model returned before reaching the download —
        // and the command told users Moonshot publishes no tokenizer, which is
        // the opposite of what shipped. The service-level tests could not catch
        // it because they call ensureExact directly, below the gate.
        const { MODELS } = await import('../../src/tokenizer/registry');
        const { isDownloadable } = await import('../../src/tokenizer/encoders');

        const downloadable = MODELS.filter(m => isDownloadable(m.encoder));
        assert.ok(downloadable.length > 0);

        // Both published vocabulary shapes must be represented, or this test
        // stops covering the case it was written for.
        const kinds = new Set(downloadable.map(m => m.encoder.kind));
        assert.deepStrictEqual([...kinds].sort(), ['hf', 'tiktokenModel']);
    });

    test('declares that it works in untrusted workspaces', () => {
        // Without this the extension silently disables itself in Restricted
        // Mode — the worst possible default for a tool people reach for on
        // unfamiliar repositories.
        const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
            capabilities?: { untrustedWorkspaces?: { supported?: boolean } };
        };
        assert.strictEqual(manifest.capabilities?.untrustedWorkspaces?.supported, true);
    });

    test('the count commands run against real files without throwing', async () => {
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'the test host should open the fixture workspace');

        const file = vscode.Uri.joinPath(folder.uri, 'src', 'b.ts');
        assert.strictEqual((await vscode.workspace.openTextDocument(file)).getText().trim(), 'const x = 42;');

        // These report through notifications and a webview panel, so there is
        // no return value to assert on — this covers only that a single file
        // and a full directory walk both complete. What actually gets counted
        // is asserted in the walk test below.
        await vscode.commands.executeCommand('llm-tokenizer.countTokens', file);
        await vscode.commands.executeCommand('llm-tokenizer.countTokens', folder.uri);
    });

    test('a FIFO handed to Count Tokens is refused at once, never read', async function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        // Its size is 0, so it passed the size check, and the read never ended.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-fifo-'));
        const fifo = path.join(dir, 'pipe.ts');
        execFileSync('mkfifo', [fifo]);
        const window = vscode.window as unknown as { showWarningMessage: unknown };
        const original = window.showWarningMessage;
        const warnings: string[] = [];
        window.showWarningMessage = (message: string) => (warnings.push(message), Promise.resolve(undefined));
        try {
            const count = vscode.commands.executeCommand('llm-tokenizer.countTokens', vscode.Uri.file(fifo));
            const outcome = await Promise.race([count.then(() => 'done'), new Promise(resolve => setTimeout(() => resolve('still reading'), 5_000))]);
            assert.strictEqual(outcome, 'done');
            assert.ok(warnings.some(w => w.includes('pipe.ts was not counted')), warnings.join(' | '));
        } finally {
            window.showWarningMessage = original;
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('discovery over the fixture workspace finds exactly the right files', async () => {
        // The fixture is awkward on purpose: a node_modules tree, a directory
        // excluded by its own .gitignore, a file excluded by a glob, and a file
        // full of NUL bytes. This drives the extension's real discovery walk —
        // an earlier version of this test reimplemented the walk and so could
        // agree with itself while disagreeing with the extension.
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder);

        const { FolderContext, collectFiles, shouldCount, looksBinary } = await import('../../src/scan');
        const context = await FolderContext.create(folder, true);
        const cancellation = new vscode.CancellationTokenSource();

        try {
            const discovery = await collectFiles(folder.uri, context, cancellation.token);
            const relative = (uri: vscode.Uri) =>
                uri.path.slice(folder.uri.path.length + 1);

            const counted: string[] = [];
            for (const file of discovery.files) {
                if (shouldCount(file.uri, file.size, context)) {
                    continue;
                }
                if (looksBinary(await vscode.workspace.fs.readFile(file.uri))) {
                    continue;
                }
                counted.push(relative(file.uri));
            }

            assert.deepStrictEqual(
                counted.sort(),
                ['.gitignore', 'README.md', 'src/a.txt', 'src/b.ts'],
                'unexpected set of counted files',
            );

            // node_modules is excluded by name and so is never even offered;
            // vendor/ is excluded by the fixture's own .gitignore, which is the
            // case worth reporting to the user.
            assert.deepStrictEqual(discovery.ignoredDirectories.map(relative), ['vendor']);
            assert.ok(
                !discovery.files.some(f => relative(f.uri).startsWith('node_modules/')),
                'node_modules must never be walked',
            );
        } finally {
            cancellation.dispose();
        }
    });

    test('discovery reports progress as it finds files', async () => {
        // The progress notification needs a running total; without one it used
        // to report per selected item, so one folder of thousands of files
        // showed "1/1" and then nothing.
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder);

        const { FolderContext, collectFiles } = await import('../../src/scan');
        const context = await FolderContext.create(folder, true);
        const cancellation = new vscode.CancellationTokenSource();

        try {
            const seen: number[] = [];
            const discovery = await collectFiles(folder.uri, context, cancellation.token, n => seen.push(n));

            assert.strictEqual(seen.length, discovery.files.length, 'one report per file found');
            assert.deepStrictEqual(
                seen,
                seen.map((_, i) => i + 1),
                'the running total must increase by one each time',
            );
        } finally {
            cancellation.dispose();
        }
    });

    test('a cursor move, or a return to its tab, does not count an unchanged document again', async () => {
        // Every cursor stop with no selection, and every switch back to a
        // tab, sent the whole document to the worker again. Measured with
        // Llama 3.3's tokenizer, that was half a second for a 1.9 MB file, and
        // every count queued behind it waited.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-recount-'));
        const counts = spyOnCounts();
        try {
            const a = await openFile(dir, 'a.ts', 'const a = 1;\n'.repeat(50));
            const b = await openFile(dir, 'b.ts', 'const b = 2;\n'.repeat(50));
            // Kept tabs, not previews: a preview is replaced by the next file
            // opened, and its document closed, so coming back would open it
            // again as a new document with nothing counted.
            const editor = await vscode.window.showTextDocument(a, { preview: false });
            await until(() => counts.times(a.getText()) > 0, 'the first count of a.ts');

            for (let line = 1; line <= 3; line++) {
                editor.selection = new vscode.Selection(line, 0, line, 0);
                await sleep(DEBOUNCE_DELAY_MS * 2);
            }
            await vscode.window.showTextDocument(b, { preview: false });
            await until(() => counts.times(b.getText()) > 0, 'the first count of b.ts');
            const back = await vscode.window.showTextDocument(a, { preview: false });
            await sleep(DEBOUNCE_DELAY_MS * 2);

            assert.strictEqual(counts.times(a.getText()), 1, 'a.ts was counted again, unchanged');

            // A selection is still counted as a selection, each time.
            back.selection = new vscode.Selection(0, 0, 2, 0);
            await until(() => counts.times(a.getText(back.selection)) > 0, 'the count of the selection');
        } finally {
            counts.restore();
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            removeOpened(dir);
        }
    });

    test('with the status bar showing the file count alone, nothing scans the workspace', async () => {
        // In "file" mode the total is never shown, and the scan still ran at
        // startup, after every save, and after every burst of changes on disk.
        const workspace = vscode.workspace as unknown as { findFiles: (...args: unknown[]) => unknown };
        const findFiles = workspace.findFiles;
        let scans = 0;
        workspace.findFiles = (...args: unknown[]) => {
            scans++;
            return findFiles.apply(vscode.workspace, args);
        };
        const config = vscode.workspace.getConfiguration(CONFIG);
        const display = config.inspect<string>('statusBarDisplay')?.globalValue;
        const gitignore = config.inspect<boolean>('ignoreGitignoredFiles')?.globalValue;
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder);
        // Gitignored by the fixture's own rules, so one left behind by a run
        // that failed changes no other test's count.
        const written = path.join(folder.uri.fsPath, `written-outside-${process.pid}.tmp`);
        try {
            await config.update('statusBarDisplay', 'file', vscode.ConfigurationTarget.Global);
            await sleep(500);
            scans = 0;

            // A setting that rescans, and a file written from outside the
            // editor, which reaches the scan through the file watcher.
            await config.update('ignoreGitignoredFiles', !(gitignore ?? true), vscode.ConfigurationTarget.Global);
            fs.writeFileSync(written, 'written from outside the editor');
            await sleep(PROJECT_UPDATE_DELAY_MS + 2_000);
            assert.strictEqual(scans, 0, `the workspace was scanned ${scans} times for a total never shown`);

            // Showing the total again scans for it.
            await config.update('statusBarDisplay', 'both', vscode.ConfigurationTarget.Global);
            await until(() => scans > 0, 'the scan once the total is shown again');
        } finally {
            workspace.findFiles = findFiles;
            fs.rmSync(written, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
            await config.update('ignoreGitignoredFiles', gitignore, vscode.ConfigurationTarget.Global);
            await config.update('statusBarDisplay', display, vscode.ConfigurationTarget.Global);
        }
    });

    test('Count Tokens names the model it counted with, though the model changes while it counts', async function () {
        // The label read the current model again once the count was in, so a
        // switch meanwhile put one model's number under the other's name: up
        // to 3 s for a 9 MB file with Llama 3.3's tokenizer.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-label-'));
        const config = vscode.workspace.getConfiguration(CONFIG);
        const original = config.inspect<string>('defaultModel')?.globalValue;
        let counts: ReturnType<typeof spyOnCounts> | undefined;
        let shown: ReturnType<typeof captureNotices> | undefined;
        try {
            const probe = await openFile(dir, 'probe.ts', 'const probe = 1;\n');
            const before = await countingWith(probe);
            const after = otherThan(before);
            if (!(await settingMovesModel(probe, after))) {
                this.skip();
            }

            // Every count is held from here, so Count Tokens' is still in
            // flight when the model changes.
            const held = await openFile(dir, 'held.ts', 'const held = 1;\n'.repeat(40));
            counts = spyOnCounts({ hold: true });
            shown = captureNotices();
            await vscode.window.showTextDocument(held, { preview: false });
            const counting = vscode.commands.executeCommand('llm-tokenizer.countTokens');
            await until(() => counts !== undefined && counts.times(held.getText()) > 0, 'the count to be sent');

            await config.update('defaultModel', after.id, vscode.ConfigurationTarget.Global);
            const changed = JSON.stringify(after.encoder);
            await until(
                () => counts !== undefined && counts.requests.some(r => r.text === held.getText() && r.spec === changed),
                'the status bar to count with the new model',
            );
            counts.release();
            await counting;

            const notice = shown.notices.find(n => n.startsWith('held.ts:'));
            assert.ok(notice?.endsWith(`(${before.label})`), `"${notice}" does not name ${before.label}`);
        } finally {
            counts?.restore();
            shown?.restore();
            await config.update('defaultModel', original, vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            removeOpened(dir);
        }
    });

    test("a defaultModel change takes the previous model's total off the bar at once", async function () {
        // A pick from the status bar cleared it: a cold rescan takes seconds
        // on a large repository, and meanwhile the old total stayed up under
        // the new model's name, metered against the old model's limit. A
        // change of the setting did not.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-total-'));
        const config = vscode.workspace.getConfiguration(CONFIG);
        const original = config.inspect<string>('defaultModel')?.globalValue;
        const gitignore = config.inspect<boolean>('ignoreGitignoredFiles')?.globalValue;
        const items = spyOnStatusItems();
        const project = () => items.events.filter(e => e.endsWith(' llm-tokenizer.project'));
        try {
            const probe = await openFile(dir, 'probe.ts', 'const probe = 1;\n');
            const after = otherThan(await countingWith(probe));
            if (!(await settingMovesModel(probe, after))) {
                this.skip();
            }

            // A total on the bar first: a rescan puts one there. The fixture
            // takes milliseconds to scan; the pause lets it settle.
            await config.update('ignoreGitignoredFiles', !(gitignore ?? true), vscode.ConfigurationTarget.Global);
            await config.update('ignoreGitignoredFiles', gitignore, vscode.ConfigurationTarget.Global);
            await until(() => project().includes('show llm-tokenizer.project'), 'a total on the bar');
            await sleep(1_000);

            // Until the new model's total is up, the old one must not be:
            // while it stayed, nothing ever hid the item.
            items.events.length = 0;
            await config.update('defaultModel', after.id, vscode.ConfigurationTarget.Global);
            await until(() => project().includes('show llm-tokenizer.project'), "the new model's total");
            assert.ok(project().includes('hide llm-tokenizer.project'), `the old total stayed up: ${project().join(', ')}`);
        } finally {
            items.restore();
            await config.update('defaultModel', original, vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            removeOpened(dir);
        }
    });
});
