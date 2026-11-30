/**
 * A page's Export CSV…, as a file: a save dialog that proposes a name and a
 * folder, the text written as it came, and a message that opens it.
 *
 * The extension runs where the workspace is (extensionKind `workspace`):
 * in a remote window, the remote machine. Its file system is the one
 * `file:` names there, and its home folder the one `os.homedir()` gives.
 */

import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Where the last export went, the folder the next one proposes: kept for
 * each kind of window apart, since the extension's global state is every
 * window's, and a remote window's folders are another machine's.
 */
const FOLDER_KEY = 'llm-tokenizer.export.folder';

/** Where that is kept, and where a failure is logged: the extension's own, once it is activated. */
let memory: vscode.Memento | undefined;
let log: Pick<vscode.LogOutputChannel, 'warn'> | undefined;

/** Keep the folder of each export in `state`, for the next one to propose, and log a failure to `channel`. */
export function rememberExportsIn(state: vscode.Memento, channel?: Pick<vscode.LogOutputChannel, 'warn'>): void {
    memory = state;
    log = channel;
}

/** What a page asks to save. */
export interface CsvExport {
    /** The dialog's title, as "Export Agent Usage as CSV". */
    title: string;
    /** The name proposed, without its extension, as `agent-usage-7d-2026-11-30`. */
    name: string;
    text: string;
    /** What the message calls it once saved, as "usage CSV". */
    what: string;
}

/** Today, `YYYY-MM-DD`, as this machine's clock reads it. */
export function localDate(now: Date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * `text` as part of a name safe on every file system, at most `max` UTF-16
 * units, as many bytes as any file system takes thrice over: what is no file
 * name's is a dash, and runs of dashes one; no dash or dot to begin it, which
 * go before the cut, nor to end it, which go after it, as the cut can end on
 * one; cut never within a character. Empty where nothing of it is left.
 */
export function safeNamePart(text: string, max = 80): string {
    let part = text
        .normalize('NFC')
        .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
        .replace(/\s+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^[-.]+/, '')
        .slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(part)) {
        part = part.slice(0, -1);
    }
    return part.replace(/[-.]+$/, '');
}

/** A whole name safe on every file system (see `safeNamePart`), `export` where nothing of `text` is left. */
export function fileNamePart(text: string, max = 80): string {
    return safeNamePart(text, max) || 'export';
}

function folderKey(): string {
    return `${FOLDER_KEY}.${vscode.env.remoteName ?? 'local'}`;
}

/**
 * The folder a save dialog opens in: the last one exported to, while it is
 * still a folder there; else the workspace's first folder on a disk, never
 * a virtual one's, which is a repository elsewhere; else the home folder.
 */
async function proposedFolder(): Promise<vscode.Uri> {
    const last = memory?.get<string>(folderKey());
    if (last) {
        try {
            const uri = vscode.Uri.parse(last, true);
            if ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) {
                return uri;
            }
        } catch {
            // No URI, or nothing there now: as if none were kept.
        }
    }
    return vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === 'file')?.uri ?? vscode.Uri.file(os.homedir());
}

/** The label VS Code itself gives the command that shows a file in the system's file manager. */
function revealLabel(): string {
    return process.platform === 'darwin' ? 'Reveal in Finder' : process.platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder';
}

/**
 * Why a file could not be written, in words: never the system's own message,
 * as no message of this extension's is.
 */
function whyNotSaved(code: string | undefined): string {
    switch (code) {
        case 'NoPermissions':
            return 'there is no permission to write there';
        case 'FileNotFound':
        case 'FileNotADirectory':
            return 'its folder is not there';
        case 'FileExists':
            // With overwrite allowed, what exists is a file where a folder of its path should be.
            return 'a file is where its folder should be';
        case 'FileIsADirectory':
            return 'a folder has that name';
        case 'Unavailable':
            return 'that place cannot be reached now';
        default:
            return process.platform === 'win32' ? 'it could not be written, perhaps because another program has it open' : 'it could not be written';
    }
}

/**
 * Ask where to save `csv`, and save it there. Nothing is written when the
 * dialog is dismissed. The folder chosen is the one the next export
 * proposes.
 *
 * @returns where it was saved, or undefined.
 */
export async function saveCsv(csv: CsvExport): Promise<vscode.Uri | undefined> {
    const fileName = `${fileNamePart(csv.name)}.csv`;
    const target = await vscode.window.showSaveDialog({
        title: csv.title,
        saveLabel: 'Export',
        defaultUri: vscode.Uri.joinPath(await proposedFolder(), fileName),
        filters: { 'CSV files': ['csv'], 'All files': ['*'] },
    });
    if (!target) {
        return undefined;
    }
    try {
        await vscode.workspace.fs.writeFile(target, Buffer.from(csv.text, 'utf8'));
    } catch (error) {
        const code = error instanceof vscode.FileSystemError ? error.code : undefined;
        log?.warn(`Export: the ${csv.what} could not be saved (${code ?? (error instanceof Error ? error.name : 'Error')})`);
        void vscode.window.showErrorMessage(`LLM Tokenizer: the ${csv.what} could not be saved: ${whyNotSaved(code)}.`);
        return undefined;
    }
    await memory?.update(folderKey(), vscode.Uri.joinPath(target, '..').toString());
    const name = path.posix.basename(target.path);
    // Shown in the file manager only of this machine: a remote window's
    // files are the remote's, which this machine's cannot show.
    const here = target.scheme === 'file' && vscode.env.remoteName === undefined;
    const actions = here ? ['Open', revealLabel()] : ['Open'];
    void vscode.window.showInformationMessage(`LLM Tokenizer: ${csv.what} saved as ${name}.`, ...actions).then(choice => {
        if (choice === 'Open') {
            void vscode.window.showTextDocument(target);
        } else if (choice) {
            void vscode.commands.executeCommand('revealFileInOS', target);
        }
    });
    return target;
}
