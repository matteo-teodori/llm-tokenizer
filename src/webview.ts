import * as vscode from 'vscode';

import { ContextStatusResult, ProcessedFile, SkippedFile, IgnoredFile } from './types';
import { localDate, safeNamePart, saveCsv } from './exportFile';
import { isTimeZone, localMinute } from './usage/aggregate';
import { contentSecurityPolicy, createNonce } from './html';
import { logoIcon } from './logo';
import {
    byFolder,
    byLanguage,
    commonRoot,
    displayPath,
    largestFirst,
    type CountedFile,
} from './summary/aggregate';
import { renderSummary, type SummaryView } from './summary/render';

/** The most a page may send to be saved: the usage page's limit, far past any summary's CSV. */
const MAX_EXPORT_CHARS = 16 << 20;

/** Today in the zone the page reported, the reader's own; this machine's, where it reported none it can read. */
function readersDay(zone: unknown): string {
    return typeof zone === 'string' && zone.length <= 100 && isTimeZone(zone) ? localMinute(Date.now(), zone).slice(0, 10) : localDate();
}

/**
 * Most files listed in the table.
 *
 * The panel keeps its context while hidden, so both the embedded data and the
 * rendered rows stay in memory for the lifetime of the window. Totals and the
 * breakdowns always cover every file — only the listing is capped.
 */
const MAX_LISTED_FILES = 1000;

export interface MultiFileSummaryConfig {
    totalTokens: number;
    filesProcessed: number;
    processedFiles: ProcessedFile[];
    skippedFiles: SkippedFile[];
    ignoredFiles: IgnoredFile[];
    modelLabel: string;
    /** False when any file in the run was counted by heuristic. */
    exact: boolean;
    /** True when the user stopped the run, so the total covers only part of it. */
    cancelled: boolean;
    contextStatus: ContextStatusResult;
}

function buildView(config: MultiFileSummaryConfig): SummaryView {
    const counted: CountedFile[] = config.processedFiles.map(f => ({
        path: f.path,
        tokens: f.tokens,
    }));

    // Paths are shown relative to what every entry shares, so counting one deep
    // folder does not show the same long prefix on every row.
    const root = commonRoot([
        ...counted,
        ...config.skippedFiles.map(f => ({ path: f.path, tokens: 0 })),
        ...config.ignoredFiles.map(f => ({ path: f.path, tokens: 0 })),
    ]);

    const ranked = largestFirst(counted);

    return {
        totalTokens: config.totalTokens,
        exact: config.exact,
        cancelled: config.cancelled,
        modelLabel: config.modelLabel,
        contextLimit: config.contextStatus.limit,
        filesCounted: config.filesProcessed,
        filesSkipped: config.skippedFiles.length,
        filesIgnored: config.ignoredFiles.length,
        byFolder: byFolder(counted),
        byLanguage: byLanguage(counted),
        files: ranked.slice(0, MAX_LISTED_FILES).map(f => ({
            path: f.path,
            display: displayPath(f.path, root),
            tokens: f.tokens,
        })),
        filesNotListed: Math.max(0, ranked.length - MAX_LISTED_FILES),
        skipped: config.skippedFiles
            .slice(0, MAX_LISTED_FILES)
            .map(f => ({ display: displayPath(f.path, root), reason: f.reason })),
        ignored: config.ignoredFiles
            .slice(0, MAX_LISTED_FILES)
            .map(f => ({ display: displayPath(f.path, root) })),
    };
}

/**
 * The one summary panel, reused across runs.
 *
 * Every run used to create its own. Ten counts left ten "Token Summary" tabs,
 * each created with `retainContextWhenHidden` — so each kept its whole webview
 * context alive while hidden — and each holding its rendered HTML plus a live
 * message handler closed over that run's set of openable paths, which is not
 * subject to the display cap. Measured over a 20,000-file workspace that was
 * ~0.87 MB of extension-host heap retained per stale panel, and every stale
 * handler stayed able to open its own run's files.
 */
let summaryPanel: vscode.WebviewPanel | undefined;
let summaryListener: vscode.Disposable | undefined;

/** Create and show the multi-file token summary; `extensionUri` is where its tab icon is. */
export function showMultiFileSummary(config: MultiFileSummaryConfig, extensionUri: vscode.Uri): vscode.WebviewPanel {
    const panel = summaryPanel ?? vscode.window.createWebviewPanel(
        'llmTokenizer.summary',
        'Token Summary',
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            // The page is fully self-contained, so it needs nothing on disk.
            localResourceRoots: [],
        },
    );

    if (summaryPanel) {
        panel.reveal();
    } else {
        summaryPanel = panel;
        panel.iconPath = logoIcon(extensionUri);
        panel.onDidDispose(() => {
            summaryPanel = undefined;
            summaryListener?.dispose();
            summaryListener = undefined;
        });
    }

    // The previous run's handler closed over the previous run's paths, and this
    // run replaces the page it belonged to.
    summaryListener?.dispose();

    // The webview may only ask to open a file this summary actually listed.
    // Without that check, anything able to post a message could make the
    // extension open an arbitrary path.
    const openable = new Set(config.processedFiles.map(f => f.path));

    summaryListener = panel.webview.onDidReceiveMessage(async (message: unknown) => {
        if (typeof message !== 'object' || message === null) {
            return;
        }
        const { command, path: requested, text, zone } = message as {
            command?: unknown;
            path?: unknown;
            text?: unknown;
            zone?: unknown;
        };

        if (command === 'openFile' && typeof requested === 'string' && openable.has(requested)) {
            await vscode.window.showTextDocument(vscode.Uri.file(requested));
            return;
        }

        if (command === 'copy' && typeof text === 'string') {
            await vscode.env.clipboard.writeText(text);
            void vscode.window.showInformationMessage('LLM Tokenizer: file list copied to the clipboard.');
        } else if (command === 'export' && typeof text === 'string' && text.length <= MAX_EXPORT_CHARS) {
            const day = readersDay(zone);
            // The workspace's name cut where it is long, never the day after it.
            const workspace = safeNamePart(vscode.workspace.name ?? '', 80 - 'token-summary--'.length - day.length);
            await saveCsv({
                title: 'Export Token Summary as CSV',
                name: ['token-summary', workspace, day].filter(Boolean).join('-'),
                text,
                what: 'token summary CSV',
            });
        }
    });

    const nonce = createNonce();
    panel.webview.html = renderSummary(buildView(config), nonce, contentSecurityPolicy(nonce));
    return panel;
}
