import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import * as vscode from 'vscode';

import {
    FolderContext,
    claimFile,
    collectFiles,
    buildExcludeGlob,
    dedupeSelection,
    describeSkipReason,
    excludedByPath,
    isDirectory,
    isFile,
    isSymbolicLink,
    looksBinary,
    shouldCount,
    shouldDescend,
} from '../../src/scan';
import { MAX_TOKENIZED_FILE_BYTES } from '../../src/constants';

const roots: vscode.Uri[] = [];

/**
 * A FolderContext over a real temporary directory.
 *
 * The .gitignore, and `exclude` as .git/info/exclude, are written to disk
 * rather than stubbed, so these tests exercise the same read path the
 * extension uses. Pass `undefined` to build a context with gitignore support
 * switched off.
 */
async function contextFor(gitignore?: string, exclude?: string): Promise<{ context: FolderContext; root: vscode.Uri }> {
    const root = vscode.Uri.file(
        path.join(os.tmpdir(), `llm-tokenizer-scan-${process.pid}-${roots.length}`),
    );
    await vscode.workspace.fs.createDirectory(root);
    roots.push(root);

    if (gitignore !== undefined) {
        await vscode.workspace.fs.writeFile(
            vscode.Uri.joinPath(root, '.gitignore'),
            new TextEncoder().encode(gitignore),
        );
    }
    if (exclude !== undefined) {
        const info = vscode.Uri.joinPath(root, '.git', 'info');
        await vscode.workspace.fs.createDirectory(info);
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(info, 'exclude'), new TextEncoder().encode(exclude));
    }

    const folder: vscode.WorkspaceFolder = { uri: root, name: 'fixture', index: 0 };
    return { context: await FolderContext.create(folder, gitignore !== undefined), root };
}

suiteTeardown(async () => {
    for (const root of roots) {
        try {
            await vscode.workspace.fs.delete(root, { recursive: true, useTrash: false });
        } catch {
            // Best effort; the OS reclaims the temp directory anyway.
        }
    }
});

suite('gitignore handling', () => {
    test('matches files', async () => {
        const { context, root } = await contextFor('*.log\n');
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'app.log'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'app.ts'), false), false);
    });

    test('directory rules prune the directory', async () => {
        // `ignore` matches `build/` against "build/" but not against "build",
        // so without the trailing slash whole ignored trees were walked in full
        // and rendered as tens of thousands of rows in the summary.
        const { context, root } = await contextFor('build/\n');
        const build = vscode.Uri.joinPath(root, 'build');
        assert.strictEqual(context.isIgnored(build, true), true);
        assert.strictEqual(shouldDescend('build', build, context), false);
    });

    test('reads .git/info/exclude as well as .gitignore', async () => {
        const { context, root } = await contextFor('*.log\n');
        // Written after the context above; build a second one that sees both.
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, '.git', 'info'));
        await vscode.workspace.fs.writeFile(
            vscode.Uri.joinPath(root, '.git', 'info', 'exclude'),
            new TextEncoder().encode('*.bak\n'),
        );
        const second = await FolderContext.create(
            { uri: root, name: 'fixture', index: 0 },
            true,
        );

        assert.strictEqual(second.isIgnored(vscode.Uri.joinPath(root, 'a.bak'), false), true);
        assert.strictEqual(second.isIgnored(vscode.Uri.joinPath(root, 'a.log'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'a.bak'), false), false);
    });

    test('paths outside the folder are never reported as ignored', async () => {
        // The multi-root crash: anchoring on one folder while searching all of
        // them produced `../otherRoot/x.ts`, which `ignore` rejects by throwing
        // — and the throw escaped the per-file try/catch, aborting the scan for
        // the rest of the session.
        const { context } = await contextFor('*.log\n');
        const outside = vscode.Uri.file('/somewhere/else/app.log');
        assert.doesNotThrow(() => context.isIgnored(outside, false));
        assert.strictEqual(context.isIgnored(outside, false), false);
    });

    test('an empty ignore instance does not throw on an outside path', async () => {
        const { context } = await contextFor('');
        assert.doesNotThrow(() => context.isIgnored(vscode.Uri.file('/elsewhere/x.ts'), false));
    });

    test('the folder root itself is not ignored', async () => {
        const { context, root } = await contextFor('*\n');
        assert.strictEqual(context.isIgnored(root, true), false);
    });

    test('nothing is ignored when the setting is off', async () => {
        const { context, root } = await contextFor();
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'app.log'), false), false);
    });

    test('negation patterns are honoured', async () => {
        const { context, root } = await contextFor('*.log\n!keep.log\n');
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'drop.log'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'keep.log'), false), false);
    });

    test('a byte-order mark further down ignores what git ignores, not the whole folder', async () => {
        // git takes a mark off the start of the file only. ignore 7.0.8 took
        // one off the start of every line, so a line holding nothing else
        // became a pattern that matched every path, and no file in the folder
        // was counted; one before a name was dropped too, where git keeps it as
        // part of the name. git 2.50 check-ignore gives exactly this.
        const { context, root } = await contextFor('a.txt\n\uFEFF\n\uFEFFb.txt\n');
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'a.txt'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'b.txt'), false), false);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'c.txt'), false), false);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'src'), true), false);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'src', 'x.ts'), false), false);
    });

    test('a byte-order mark is taken off the start of the file once, as git takes it', async () => {
        // The file's own mark goes, and a second, or one that starts the line
        // after a line left out, is part of the name. git 2.50 check-ignore
        // gives exactly this.
        const isIgnored = (context: FolderContext, root: vscode.Uri, name: string): boolean =>
            context.isIgnored(vscode.Uri.joinPath(root, name), false);
        const one = await contextFor('\uFEFFa.txt\n');
        assert.strictEqual(isIgnored(one.context, one.root, 'a.txt'), true, 'one mark');
        const two = await contextFor('\uFEFF\uFEFFa.txt\n');
        assert.strictEqual(isIgnored(two.context, two.root, 'a.txt'), false, 'two marks');
        assert.strictEqual(isIgnored(two.context, two.root, '\uFEFFa.txt'), true, 'two marks, the second kept');
        const after = await contextFor(`${'**/q/'.repeat(3)}**/z\n\uFEFFb.txt\n`);
        assert.strictEqual(isIgnored(after.context, after.root, 'b.txt'), false, 'after a line left out');
        assert.strictEqual(isIgnored(after.context, after.root, '\uFEFFb.txt'), true, 'after a line left out, kept');
    });

    test('a CR before the LF ending a line is taken off, and only that one, as git takes it', async () => {
        // git 2.50 check-ignore: `b.txt` CRLF ignores b.txt; `a.txt` CR CR LF
        // keeps a CR in the pattern, so it ignores a name ending in one.
        const crlf = await contextFor('b.txt\r\n');
        assert.strictEqual(crlf.context.isIgnored(vscode.Uri.joinPath(crlf.root, 'b.txt'), false), true, 'CRLF');
        const twice = await contextFor('a.txt\r\r\n');
        assert.strictEqual(twice.context.isIgnored(vscode.Uri.joinPath(twice.root, 'a.txt'), false), false, 'CR CR LF');
        assert.strictEqual(twice.context.isIgnored(vscode.Uri.joinPath(twice.root, 'a.txt\r'), false), true, 'CR CR LF, one kept');
    });

    test("a .gitignore's rule for a path takes precedence over .git/info/exclude's, as in git", async () => {
        // git 2.50 check-ignore gives exactly this, in both directions.
        const reincluded = await contextFor('!keep.log\n', '*.log\n');
        assert.strictEqual(reincluded.context.isIgnored(vscode.Uri.joinPath(reincluded.root, 'drop.log'), false), true);
        assert.strictEqual(reincluded.context.isIgnored(vscode.Uri.joinPath(reincluded.root, 'keep.log'), false), false);
        const ignored = await contextFor('*.log\n', '!keep.log\n');
        assert.strictEqual(ignored.context.isIgnored(vscode.Uri.joinPath(ignored.root, 'keep.log'), false), true);
    });

    test('a name that starts with two dots is in the folder, and matched as any other', async () => {
        const { context, root } = await contextFor('*.bak\n');
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, '..bak'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, '..', 'x.bak'), false), false, 'outside the folder');
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, '..'), true), false, 'the folder above');
    });

    test("a pattern with more than three '**' is not applied, and costs nothing on a deep path", async () => {
        // This line, and one file 36 folders deep, held the extension host's
        // thread for 16 s in ignore 7.0.8: a repository's own .gitignore.
        const { context, root } = await contextFor(`${'**/a/'.repeat(8)}**/b\n*.log\n**/dist/**\n`);
        const deep = vscode.Uri.joinPath(root, ...Array<string>(36).fill('a'), 'c');
        const started = Date.now();
        assert.strictEqual(context.isIgnored(deep, false), false);
        assert.ok(Date.now() - started < 250, `matching took ${Date.now() - started} ms`);
        // The lines around it still apply.
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'app.log'), false), true);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'x', 'dist', 'y.js'), false), true);
    });

    test('an ignore file that is not a small regular file is not read', async function () {
        const { root } = await contextFor();
        const ignoreFile = path.join(root.fsPath, '.gitignore');
        const create = () => FolderContext.create({ uri: root, name: 'fixture', index: 0 }, true);
        // Larger than any real one.
        await fs.writeFile(ignoreFile, `*.log\n${'# padding\n'.repeat(120_000)}`);
        assert.strictEqual((await create()).isIgnored(vscode.Uri.joinPath(root, 'app.log'), false), false);
        if (process.platform === 'win32') {
            return;
        }
        // A link to /dev/zero, as a repository can check one out: read whole, it filled 2 GiB.
        await fs.rm(ignoreFile);
        await fs.symlink('/dev/zero', ignoreFile);
        const started = Date.now();
        const context = await create();
        assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started} ms`);
        assert.strictEqual(context.isIgnored(vscode.Uri.joinPath(root, 'app.log'), false), false);
    });
});

suite('file eligibility', () => {
    test('binary extensions are skipped', async () => {
        const { context, root } = await contextFor();
        assert.strictEqual(shouldCount(vscode.Uri.joinPath(root, 'icon.png'), 100, context), 'binary');
        assert.strictEqual(shouldCount(vscode.Uri.joinPath(root, 'a.ts'), 100, context), undefined);
    });

    test('oversized files are skipped rather than tokenized', async () => {
        // Tokenizing costs ~4.5 heap bytes per input byte; an unguarded read of
        // a large data file was enough to take the extension host down.
        const { context, root } = await contextFor();
        assert.strictEqual(
            shouldCount(vscode.Uri.joinPath(root, 'huge.csv'), MAX_TOKENIZED_FILE_BYTES + 1, context),
            'too-large',
        );
        assert.strictEqual(
            shouldCount(vscode.Uri.joinPath(root, 'fine.csv'), MAX_TOKENIZED_FILE_BYTES, context),
            undefined,
        );
    });

    test('empty files are countable, not skipped', async () => {
        const { context, root } = await contextFor();
        assert.strictEqual(shouldCount(vscode.Uri.joinPath(root, 'empty.ts'), 0, context), undefined);
    });

    test('gitignored files are reported separately from skipped ones', async () => {
        const { context, root } = await contextFor('*.log\n');
        assert.strictEqual(shouldCount(vscode.Uri.joinPath(root, 'app.log'), 10, context), 'gitignored');
    });

    test('every skip reason has a description', () => {
        for (const reason of ['binary', 'too-large', 'unreadable', 'gitignored'] as const) {
            assert.ok(describeSkipReason(reason).length > 0);
        }
    });
});

suite('binary content sniffing', () => {
    const bytes = (s: string) => new TextEncoder().encode(s);

    test('text is not binary', () => {
        assert.strictEqual(looksBinary(bytes('const x = 42;\n')), false);
        assert.strictEqual(looksBinary(bytes('')), false);
        assert.strictEqual(looksBinary(bytes('emoji 🚀 and accents àèìòù')), false);
        assert.strictEqual(looksBinary(bytes('日本語のテキスト')), false);
    });

    test('a NUL byte marks content as binary', () => {
        // The extension list can only catch what it knows: .dat, .pack, a
        // renamed binary, and extensionless files all reached the tokenizer.
        assert.strictEqual(looksBinary(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d])), true);
        assert.strictEqual(looksBinary(new Uint8Array([0x00])), true);
    });

    test('only the head of the file is inspected', () => {
        // A NUL far past the sniff window does not make a large text file
        // binary — and, more importantly, sniffing stays O(1) per file.
        const big = new Uint8Array(64 * 1024);
        big.fill(0x41); // 'A'
        big[50_000] = 0;
        assert.strictEqual(looksBinary(big), false);

        const early = new Uint8Array(64 * 1024);
        early.fill(0x41);
        early[10] = 0;
        assert.strictEqual(looksBinary(early), true);
    });
});

suite('directory traversal', () => {
    test('well-known build directories are never descended into', async () => {
        const { context, root } = await contextFor();
        for (const name of ['node_modules', '.git', 'dist', 'out', '__pycache__']) {
            assert.strictEqual(
                shouldDescend(name, vscode.Uri.joinPath(root, name), context),
                false,
                `${name} should not be walked`,
            );
        }
        assert.strictEqual(shouldDescend('src', vscode.Uri.joinPath(root, 'src'), context), true);
    });

    test('the exclude glob covers .git, which findFiles would otherwise walk', () => {
        // Passing an explicit exclude to findFiles *replaces* VS Code's
        // defaults, so omitting .git re-enabled it — and loose git objects have
        // no extension, so they passed the binary check and were tokenized.
        const glob = buildExcludeGlob();
        assert.ok(glob.includes('**/.git/**'), glob);
        assert.ok(glob.includes('**/node_modules/**'), glob);
    });

    test('FileType is treated as a bitmask, so symlinks are not dropped', () => {
        // A symlinked directory is Directory|SymbolicLink === 66, which an
        // equality check misses entirely.
        assert.strictEqual(isDirectory(vscode.FileType.Directory | vscode.FileType.SymbolicLink), true);
        assert.strictEqual(isFile(vscode.FileType.File | vscode.FileType.SymbolicLink), true);
        assert.strictEqual(isDirectory(vscode.FileType.Directory), true);
        assert.strictEqual(isFile(vscode.FileType.File), true);
        assert.strictEqual(isDirectory(vscode.FileType.File), false);
        assert.strictEqual(isFile(vscode.FileType.Directory), false);
        assert.strictEqual(isSymbolicLink(vscode.FileType.File | vscode.FileType.SymbolicLink), true);
        assert.strictEqual(isSymbolicLink(vscode.FileType.File), false);
    });
});

suite('symlinked directories', () => {
    /** Build a tree under a fresh temp root and return it. */
    async function tree(build: (root: string) => Promise<void>): Promise<vscode.Uri> {
        const root = vscode.Uri.file(
            path.join(os.tmpdir(), `llm-tokenizer-link-${process.pid}-${roots.length}`),
        );
        await vscode.workspace.fs.createDirectory(root);
        roots.push(root);
        await build(root.fsPath);
        return root;
    }

    const write = async (p: string, text: string): Promise<void> => {
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, text);
    };

    async function count(root: vscode.Uri): Promise<string[]> {
        const context = await FolderContext.create({ uri: root, name: 'fixture', index: 0 }, false);
        const cancellation = new vscode.CancellationTokenSource();
        try {
            const found = await collectFiles(root, context, cancellation.token);
            return found.files.map(f => f.uri.fsPath).sort();
        } finally {
            cancellation.dispose();
        }
    }

    test('a sibling symlink does not count the same tree twice', async function () {
        // No loop is needed for this: `docs/latest -> ../v2` is enough. The
        // guard used to be keyed on the unresolved URI, which is unique at
        // every level of a top-down walk, so it never once fired.
        const root = await tree(async dir => {
            await write(path.join(dir, 'real', 'one.txt'), 'a');
            await write(path.join(dir, 'real', 'two.txt'), 'b');
            await fs.mkdir(path.join(dir, 'docs'), { recursive: true });
            await fs.symlink(path.join(dir, 'real'), path.join(dir, 'docs', 'link'), 'dir');
        });

        const files = await count(root);
        assert.strictEqual(files.length, 2, `expected 2 distinct files, got ${files.join(', ')}`);
    });

    test('a symlink to an ancestor terminates instead of multiplying the tree', async function () {
        // `sub/up -> ..` used to walk the tree once per level until the OS
        // returned ELOOP, reporting each file about thirty times over.
        const root = await tree(async dir => {
            await write(path.join(dir, 'a.txt'), 'a');
            await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
            await fs.symlink(dir, path.join(dir, 'sub', 'up'), 'dir');
        });

        const files = await count(root);
        assert.strictEqual(files.length, 1, `expected 1 file, got ${files.length}`);
    });

    test('a symlinked file is still counted', async function () {
        // Following links was the point of the original change; only the
        // duplication was wrong. The file it names is outside the walk, so
        // this link is the only way to it.
        const root = await tree(async dir => {
            await write(path.join(dir, 'elsewhere', 'real.txt'), 'a');
            await fs.mkdir(path.join(dir, 'walked'), { recursive: true });
            await fs.symlink(path.join(dir, 'elsewhere', 'real.txt'), path.join(dir, 'walked', 'alias.txt'));
        });

        const files = await count(vscode.Uri.joinPath(root, 'walked'));
        assert.deepStrictEqual(files.map(f => path.basename(f)), ['alias.txt']);
    });

    test('a file and a link to it are listed once, as the project scan counts them', async function () {
        // The walk skipped a directory it had been through under its real path,
        // but not a file: `a.ts -> b.ts` listed the same file twice, so the
        // summary counted it twice where the status bar's scan counted it once.
        const root = await tree(async dir => {
            await write(path.join(dir, 'src', 'b.ts'), 'const b = 1;');
            await fs.symlink(path.join(dir, 'src', 'b.ts'), path.join(dir, 'src', 'a.ts'));
            await fs.mkdir(path.join(dir, 'docs'), { recursive: true });
            await fs.symlink(path.join(dir, 'src'), path.join(dir, 'docs', 'src-link'), 'dir');
        });

        const files = await count(root);
        assert.strictEqual(files.length, 1, `expected 1 file, got ${files.join(', ')}`);
    });

    test('a link its ignore rules exclude is listed for the summary, and takes nothing from its target', async function () {
        const root = await tree(async dir => {
            await write(path.join(dir, '.gitignore'), '*.gen.ts\n');
            await write(path.join(dir, 'b.ts'), 'const b = 1;');
            await fs.symlink(path.join(dir, 'b.ts'), path.join(dir, 'x.gen.ts'));
        });
        const context = await FolderContext.create({ uri: root, name: 'fixture', index: 0 }, true);
        const cancellation = new vscode.CancellationTokenSource();
        try {
            const found = await collectFiles(root, context, cancellation.token);
            const listed = found.files.map(f => path.basename(f.uri.fsPath)).sort();
            assert.deepStrictEqual(listed, ['.gitignore', 'b.ts', 'x.gen.ts']);
            assert.strictEqual(shouldCount(vscode.Uri.joinPath(root, 'x.gen.ts'), 12, context), 'gitignored');
        } finally {
            cancellation.dispose();
        }
    });
});

suite('claiming a file by its real path', () => {
    /** A temp root holding `src/a.ts`, and an ignored `bazel-out/a.ts` linked to it. */
    async function bazel(): Promise<{ context: FolderContext; real: vscode.Uri; link: vscode.Uri }> {
        const { context, root } = await contextFor('bazel-out/\n');
        await fs.mkdir(path.join(root.fsPath, 'src'), { recursive: true });
        await fs.writeFile(path.join(root.fsPath, 'src', 'a.ts'), 'const a = 1;');
        await fs.mkdir(path.join(root.fsPath, 'bazel-out'), { recursive: true });
        await fs.symlink(path.join(root.fsPath, 'src', 'a.ts'), path.join(root.fsPath, 'bazel-out', 'a.ts'));
        return {
            context,
            real: vscode.Uri.joinPath(root, 'src', 'a.ts'),
            link: vscode.Uri.joinPath(root, 'bazel-out', 'a.ts'),
        };
    }

    test('an ignored link to a counted file does not take it out of the total, whichever comes first', async () => {
        // findFiles does not apply .gitignore and lists files in no defined
        // order. Claimed before the ignore check, the link listed first took
        // the real path, and the real file was then skipped as a duplicate.
        const { context, real, link } = await bazel();
        for (const order of [[link, real], [real, link]]) {
            const seen = new Set<string>();
            const claims = [];
            for (const uri of order) {
                claims.push(await claimFile(uri, context, seen));
            }
            const forReal = claims[order.indexOf(real)];
            const forLink = claims[order.indexOf(link)];
            assert.strictEqual(forReal, 'claimed', `src/a.ts was ${forReal} with ${order.map(u => path.basename(path.dirname(u.fsPath))).join(' first, then ')}`);
            assert.strictEqual(forLink, 'excluded');
        }
    });

    test('a path its rules exclude is never resolved', async () => {
        // Every file of a large gitignored tree outside the ignored directory
        // names — a .venv, a .tox — cost a realpath and a stat at each rescan.
        const { context, root } = await contextFor('.venv/\n');
        const seen = new Set<string>();
        const resolved: string[] = [];
        const resolve = (uri: vscode.Uri) => () => {
            resolved.push(uri.path);
            return Promise.resolve(uri.path);
        };
        for (const uri of [
            vscode.Uri.joinPath(root, '.venv', 'lib', 'site.py'),
            vscode.Uri.joinPath(root, 'logo.png'),
        ]) {
            assert.strictEqual(await claimFile(uri, context, seen, resolve(uri)), 'excluded');
            assert.strictEqual(excludedByPath(uri, context), true);
        }
        assert.deepStrictEqual(resolved, []);
        assert.strictEqual(seen.size, 0);

        const counted = vscode.Uri.joinPath(root, 'src', 'a.py');
        assert.strictEqual(await claimFile(counted, context, seen, resolve(counted)), 'claimed');
        assert.deepStrictEqual(resolved, [counted.path]);
    });

    test('a file reached twice through a link is claimed once', async () => {
        const { context, root } = await contextFor('');
        await fs.writeFile(path.join(root.fsPath, 'b.ts'), 'const b = 1;');
        await fs.symlink(path.join(root.fsPath, 'b.ts'), path.join(root.fsPath, 'a.ts'));
        const seen = new Set<string>();
        assert.strictEqual(await claimFile(vscode.Uri.joinPath(root, 'a.ts'), context, seen), 'claimed');
        assert.strictEqual(await claimFile(vscode.Uri.joinPath(root, 'b.ts'), context, seen), 'duplicate');
        // A path that cannot be resolved is its own: counted, never dropped.
        assert.strictEqual(await claimFile(vscode.Uri.joinPath(root, 'gone.ts'), context, seen), 'claimed');
    });
});

suite('selection deduplication', () => {
    test('a file inside a selected folder is not counted twice', () => {
        // Uri.path is always POSIX-shaped, even on Windows, so these are safe
        // to compare literally.
        const deduped = dedupeSelection([
            vscode.Uri.file('/repo/src'),
            vscode.Uri.file('/repo/src/a.ts'),
            vscode.Uri.file('/repo/README.md'),
        ]).map(u => u.path).sort();

        assert.deepStrictEqual(deduped, ['/repo/README.md', '/repo/src']);
    });

    test('identical uris collapse', () => {
        const uri = vscode.Uri.file('/repo/a.ts');
        assert.strictEqual(dedupeSelection([uri, uri, uri]).length, 1);
    });

    test('sibling directories with a shared prefix are both kept', () => {
        // "/repo/src" must not be treated as containing "/repo/src-gen".
        assert.strictEqual(
            dedupeSelection([vscode.Uri.file('/repo/src'), vscode.Uri.file('/repo/src-gen')]).length,
            2,
        );
    });

    test('nesting is collapsed regardless of input order', () => {
        const deduped = dedupeSelection([
            vscode.Uri.file('/repo/a/b/c.ts'),
            vscode.Uri.file('/repo/a'),
        ]);
        assert.deepStrictEqual(deduped.map(u => u.path), ['/repo/a']);
    });

    test('an empty selection stays empty', () => {
        assert.deepStrictEqual(dedupeSelection([]), []);
    });
});
