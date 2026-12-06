/**
 * Workspace traversal.
 *
 * There used to be two independent walks — one for right-click on a folder and
 * one for the project-wide count — and they disagreed about dotfiles, ignored
 * directories, `.gitignore` and symlinks, so the same tree produced two
 * different totals. Both now go through the rules here: `shouldDescend` for a
 * directory, `shouldCount` for a file (or `excludedByPath`, its checks that need
 * no stat), and `claimFile` for a file reached twice.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { promises as fs } from 'fs';
import ignore, { type Ignore } from 'ignore';

import { BINARY_EXTENSIONS, IGNORED_DIRECTORIES, MAX_TOKENIZED_FILE_BYTES } from './constants';

/** An ignore file larger than this is not one: nothing in it is applied. */
const MAX_IGNORE_FILE_BYTES = 1 << 20;

/**
 * The most `**` an ignore pattern may have. Each one more multiplies the
 * matcher's work on a deep path by about five: measured with ignore 7.0.17 on
 * a path 40 folders deep, the first file under it, which decides its folders
 * too, took 1.2 ms at three, 42 ms at five and 0.95 s at seven (7.0.8 took the
 * same), and each file after it, whose folders the matcher keeps, about
 * 0.08 ms, 5 ms and 0.16 s, all on the extension host's thread. One line in a
 * repository's .gitignore could otherwise stop every extension in the window
 * for seconds at each scan. Real patterns have one or two.
 */
const MAX_GLOBSTARS = 3;

/**
 * The lines of an ignore file the matcher can afford: the rest are not applied.
 * Split at LF alone, so that a line keeps its CR and the matcher takes off the
 * one before each LF, as git does: a line ending CR CR LF keeps the other in
 * its pattern, as in git. A line left out is left blank, not removed, so the
 * line after it never becomes the first: a byte-order mark there is part of a
 * name, and only the file's first line loses one.
 */
function affordablePatterns(text: string): string {
    return text
        .split('\n')
        .map(line => ((line.match(/\*\*/g)?.length ?? 0) <= MAX_GLOBSTARS ? line : ''))
        .join('\n');
}

/**
 * An ignore file's text, when it is a regular file of a sensible size. A
 * repository can check out a link to /dev/zero, or a FIFO, as its .gitignore:
 * read whole, either would hold the scan, or fill the memory.
 *
 * Decoded with its byte-order mark kept: the matcher takes one off the start
 * of the text, as git takes one off the start of the file, and a decoder that
 * took it first would leave the matcher a second to take, which git keeps as
 * part of the first name.
 */
async function readIgnoreFile(uri: vscode.Uri): Promise<string | undefined> {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type !== vscode.FileType.File || stat.size > MAX_IGNORE_FILE_BYTES) {
        return undefined;
    }
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await vscode.workspace.fs.readFile(uri));
}

/** Why a file was not counted, shown in the summary. */
export type SkipReason = 'binary' | 'too-large' | 'unreadable' | 'gitignored';

export interface ScanEntry {
    uri: vscode.Uri;
    /** Size in bytes, from the directory stat. */
    size: number;
}

/**
 * Per-workspace-folder context for a walk.
 *
 * Anchoring on `workspaceFolders[0]` was the single largest correctness bug in
 * v1.3.0: in a multi-root workspace every file outside the first folder
 * produced a `../otherRoot/...` relative path, which `ignore` rejects by
 * throwing — killing the whole scan for the rest of the session.
 */
export class FolderContext {
    private constructor(
        readonly folder: vscode.WorkspaceFolder,
        private readonly ig: Ignore | undefined,
    ) {}

    /**
     * A context for files that belong to no workspace folder — a standalone
     * file opened on its own, or one outside every root. Nothing to match
     * `.gitignore` against, so nothing is ignored.
     *
     * These used to be skipped outright, so counting such a file reported a
     * total of zero with no indication why.
     */
    static none(root: vscode.Uri): FolderContext {
        return new FolderContext({ uri: root, name: '', index: 0 }, undefined);
    }

    static async create(
        folder: vscode.WorkspaceFolder,
        respectGitignore: boolean,
    ): Promise<FolderContext> {
        if (!respectGitignore) {
            return new FolderContext(folder, undefined);
        }

        const ig = ignore();
        // `.git/info/exclude` is repo-local and just as binding as .gitignore,
        // but where both have a rule for a path, git takes the .gitignore's:
        // read last, its rules are the last to match, and the last decides.
        for (const candidate of ['.git/info/exclude', '.gitignore']) {
            try {
                const text = await readIgnoreFile(vscode.Uri.joinPath(folder.uri, candidate));
                if (text !== undefined) {
                    ig.add(affordablePatterns(text));
                }
            } catch {
                // Absent, which is normal.
            }
        }

        return new FolderContext(folder, ig);
    }

    /**
     * True when `uri` is excluded by the folder's ignore rules.
     *
     * `isDirectory` matters: `ignore` treats `build/` as matching `build/` but
     * not `build`, so a trailing slash has to be supplied for directories or
     * whole ignored trees get walked.
     */
    isIgnored(uri: vscode.Uri, isDirectory: boolean): boolean {
        if (!this.ig) {
            return false;
        }

        const relative = path.posix.relative(this.folder.uri.path, uri.path);
        // Outside this folder, or the folder itself; `ignore` throws on both.
        // A name that only starts with two dots, as `..bak` does, is inside.
        if (!relative || relative === '..' || relative.startsWith('../')) {
            return false;
        }

        return this.ig.ignores(isDirectory ? `${relative}/` : relative);
    }
}

/** Whether to walk into a directory. */
export function shouldDescend(name: string, uri: vscode.Uri, context: FolderContext): boolean {
    if (IGNORED_DIRECTORIES.has(name)) {
        return false;
    }
    return !context.isIgnored(uri, true);
}

/**
 * Whether a file should be tokenized, and if not, why.
 *
 * Size is checked before reading: a 40 MB CSV costs ~4.5 heap bytes per input
 * byte to tokenize, so an unguarded read on a large data file was enough to
 * take the extension host down.
 */
export function shouldCount(
    uri: vscode.Uri,
    size: number,
    context: FolderContext,
): SkipReason | undefined {
    if (hasBinaryExtension(uri)) {
        return 'binary';
    }
    if (size > MAX_TOKENIZED_FILE_BYTES) {
        return 'too-large';
    }
    if (context.isIgnored(uri, false)) {
        return 'gitignored';
    }
    return undefined;
}

/** Whether a file's extension marks it as binary: decided from the name alone. */
function hasBinaryExtension(uri: vscode.Uri): boolean {
    return BINARY_EXTENSIONS.has(path.extname(uri.fsPath).toLowerCase());
}

/**
 * Whether a file's path alone rules it out, before anything about it is read
 * from disk: a binary extension, or an ignore rule.
 */
export function excludedByPath(uri: vscode.Uri, context: FolderContext): boolean {
    return hasBinaryExtension(uri) || context.isIgnored(uri, false);
}

/** How much of a file to inspect when deciding whether it is text. */
const SNIFF_BYTES = 8192;

/**
 * Whether the bytes look like binary content.
 *
 * The extension list is a fast reject, but it can only catch what it knows:
 * `.dat`, `.pack`, `.bin` under another name, and extensionless files all
 * reached the tokenizer as text. A NUL byte in the first few KB is the same
 * heuristic git uses, and it is decisive in practice — well-formed UTF-8 text
 * does not contain one.
 */
export function looksBinary(bytes: Uint8Array): boolean {
    const limit = Math.min(bytes.length, SNIFF_BYTES);
    for (let i = 0; i < limit; i++) {
        if (bytes[i] === 0) {
            return true;
        }
    }
    return false;
}

/** Human-readable form of a skip reason, for the summary webview. */
export function describeSkipReason(reason: SkipReason): string {
    switch (reason) {
        case 'binary': return 'Binary or unsupported file type';
        case 'too-large': return `Larger than ${MAX_TOKENIZED_FILE_BYTES / 1024 / 1024} MB`;
        case 'unreadable': return 'Could not be read';
        case 'gitignored': return 'Excluded by .gitignore';
    }
}

/**
 * Whether a path could contribute to a count, judged from the path alone.
 *
 * Used to filter file-watcher events before they re-arm a scan. It has to be
 * allocation-free and synchronous: a `git checkout` or an `npm install`
 * delivers thousands of these, and the whole point of the filter is that
 * `.git/`, `node_modules/` and build output must not keep a scan re-arming
 * forever. Deliberately conservative — it never consults `.gitignore`, so a
 * gitignored file still triggers a scan that then ignores it, which costs one
 * rescan rather than a wrong total.
 */
export function couldAffectCount(uri: vscode.Uri): boolean {
    if (uri.scheme !== 'file') {
        return false;
    }
    if (BINARY_EXTENSIONS.has(path.extname(uri.path).toLowerCase())) {
        return false;
    }
    return !uri.path.split('/').some(segment => IGNORED_DIRECTORIES.has(segment));
}

/**
 * A glob that excludes the directories we never count.
 *
 * `findFiles` replaces VS Code's default excludes when given an explicit
 * pattern, so excluding only node_modules silently re-enabled `.git`
 * traversal — and loose git objects have no extension, so they sailed past the
 * binary check and got tokenized as compressed text.
 */
export function buildExcludeGlob(): string {
    return `{${[...IGNORED_DIRECTORIES].map(dir => `**/${dir}/**`).join(',')}}`;
}

/**
 * Remove URIs contained within another selected URI.
 *
 * Selecting a folder and a file inside it in the explorer used to count that
 * file twice.
 */
export function dedupeSelection(uris: readonly vscode.Uri[]): vscode.Uri[] {
    const unique = [...new Map(uris.map(uri => [uri.toString(), uri])).values()];
    // Shortest paths first, so a parent is always seen before its children.
    unique.sort((a, b) => a.path.length - b.path.length);

    const kept: vscode.Uri[] = [];
    for (const uri of unique) {
        // Scheme and authority first: two URIs on different schemes that happen
        // to share a path prefix are not nested, and treating them as nested
        // dropped a whole workspace folder from the project total. The trailing
        // slash is normalised too, or a filesystem root ("/" or "/c:/") built a
        // "//" prefix that matched nothing and made the root contain nobody.
        const contained = kept.some(parent => {
            if (parent.scheme !== uri.scheme || parent.authority !== uri.authority) {
                return false;
            }
            const base = parent.path.endsWith('/') ? parent.path : `${parent.path}/`;
            return uri.path.startsWith(base);
        });
        if (!contained) {
            kept.push(uri);
        }
    }
    return kept;
}

/**
 * A directory's or a file's canonical identity, for detecting one reached twice.
 *
 * Falls back to the URI when the path cannot be resolved — a deleted directory,
 * or a file system where realpath does not apply. Being conservative there only
 * risks counting something twice, never skipping it.
 */
async function realPath(uri: vscode.Uri): Promise<string> {
    try {
        return await fs.realpath(uri.fsPath);
    } catch {
        return uri.toString();
    }
}

/** What a walk makes of a file it has reached: see `claimFile`. */
export type Claim = 'excluded' | 'claimed' | 'duplicate';

/**
 * Claim a file a walk has reached by its real path, so that a file reached
 * twice — through a symlink to it, or a linked directory — is counted once.
 * `seen` holds the real paths claimed so far.
 *
 * Its path is checked first, and a file its path rules out claims nothing.
 * `findFiles` does not apply .gitignore and lists files in no defined order,
 * so a gitignored link to a counted file — a bazel-out tree, which ripgrep
 * follows under `search.followSymlinks` — claimed that file's real path when
 * it was listed first, and the file itself was then dropped as a duplicate:
 * in the total or out of it by the order of the listing. And every file of a
 * large gitignored tree, a .venv or a .tox, cost a realpath and a stat at every
 * rescan before it was ruled out.
 *
 * `resolve` gives the file's real path; `collectFiles` knows a regular file's
 * already.
 */
export async function claimFile(
    uri: vscode.Uri,
    context: FolderContext,
    seen: Set<string>,
    resolve: () => Promise<string> = () => realPath(uri),
): Promise<Claim> {
    if (excludedByPath(uri, context)) {
        return 'excluded';
    }
    const identity = await resolve();
    if (seen.has(identity)) {
        return 'duplicate';
    }
    seen.add(identity);
    return 'claimed';
}

/** A file the walk found, with the size already read from its stat. */
export interface DiscoveredFile {
    uri: vscode.Uri;
    size: number;
}

export interface Discovery {
    files: DiscoveredFile[];
    /** Directories skipped because `.gitignore` excludes them. */
    ignoredDirectories: vscode.Uri[];
    /** Files whose stat failed — deleted mid-walk, or unreadable. */
    unreadable: vscode.Uri[];
}

/**
 * Walk a directory tree, collecting the files worth counting.
 *
 * Discovery is deliberately separate from counting. Interleaving them meant the
 * progress notification could only report per *selected item*, so right-clicking
 * one folder of 5,000 files showed "1/1: foldername" and then sat motionless for
 * the whole scan. Listing directories is cheap next to reading and tokenizing
 * them, so doing it up front costs little and buys a real denominator.
 *
 * `onProgress` is called with the running total; throttling is the caller's job.
 */
export async function collectFiles(
    root: vscode.Uri,
    context: FolderContext,
    token: vscode.CancellationToken,
    onProgress: (found: number) => void = () => undefined,
): Promise<Discovery> {
    const discovery: Discovery = { files: [], ignoredDirectories: [], unreadable: [] };

    /**
     * Directories already walked, keyed by their **resolved** path.
     *
     * Resolving is the whole point. A top-down walk reaches every directory by
     * exactly one path string, so a set keyed on the URI never matches and the
     * guard is dead code — which is what it was. Symlinks are what make the
     * same directory reachable twice: `docs/latest -> ../v2` counts that tree
     * twice with no loop involved at all, and `sub/up -> ..` counts it once per
     * level until the OS gives up with ELOOP.
     */
    const visited = new Set<string>();

    /**
     * Files already listed, by real path, as the project scan claims them.
     * The directories above did not cover a file: `a.ts -> b.ts` in one folder
     * listed the same file twice, so the summary counted it twice while the
     * status bar, whose scan resolved every file, counted it once.
     */
    const claimed = new Set<string>();

    const walk = async (dir: vscode.Uri): Promise<void> => {
        const identity = await realPath(dir);
        if (visited.has(identity)) {
            return;
        }
        visited.add(identity);

        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(dir);
        } catch {
            return;
        }

        for (const [name, type] of entries) {
            if (token.isCancellationRequested) {
                return;
            }

            const child = vscode.Uri.joinPath(dir, name);

            if (isDirectory(type)) {
                if (shouldDescend(name, child, context)) {
                    await walk(child);
                } else if (context.isIgnored(child, true)) {
                    discovery.ignoredDirectories.push(child);
                }
                continue;
            }

            if (!isFile(type)) {
                continue;
            }

            // Only a link has to be resolved. Any other file's real path is
            // its directory's, joined with its name.
            const resolve = isSymbolicLink(type)
                ? undefined
                : () => Promise.resolve(path.join(identity, name));
            // An excluded file is still listed, so the summary can say why it
            // was not counted; only a duplicate is left out.
            if ((await claimFile(child, context, claimed, resolve)) === 'duplicate') {
                continue;
            }

            try {
                const { size } = await vscode.workspace.fs.stat(child);
                discovery.files.push({ uri: child, size });
                onProgress(discovery.files.length);
            } catch {
                // One deleted file used to abort the whole run and discard
                // every count already computed.
                discovery.unreadable.push(child);
            }
        }
    };

    await walk(root);
    return discovery;
}

/** `FileType` is a bitmask — a symlinked directory is `Directory | SymbolicLink`. */
export function isDirectory(type: vscode.FileType): boolean {
    return (type & vscode.FileType.Directory) !== 0;
}

export function isFile(type: vscode.FileType): boolean {
    return (type & vscode.FileType.File) !== 0;
}

/** A link, to a file or to a directory: `readDirectory` sets this bit beside the target's type. */
export function isSymbolicLink(type: vscode.FileType): boolean {
    return (type & vscode.FileType.SymbolicLink) !== 0;
}
