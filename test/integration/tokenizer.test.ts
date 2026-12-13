import * as assert from 'assert';
import { readFileSync } from 'fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { TokenizerService } from '../../src/tokenizer/tokenizerService';
import { isDownloadable } from '../../src/tokenizer/encoders';
import { TokenizerDownloadError, TokenizerStore, keptSha256, writeWhole } from '../../src/tokenizer/tokenizerStore';
import { MODELS, findModel } from '../../src/tokenizer/registry';
import type { ModelInfo } from '../../src/tokenizer/registry';
import { MAX_TOKENIZED_FILE_BYTES } from '../../src/constants';

/** The bundled worker, as the extension host loads it. */
const WORKER = path.join(__dirname, '..', '..', '..', 'out', 'worker.js');

/** Workers that crash on purpose; see test/fixtures/workers/README.md. */
const CRASHING_WORKERS = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'workers');

function model(id: string): ModelInfo {
    const found = findModel(id);
    assert.ok(found, `test refers to unknown model ${id}`);
    return found;
}

const FIXTURES = path.join(__dirname, '..', '..', '..', 'test', 'fixtures');

/**
 * `id`, with its vocabulary pinned to the fixture a test seeds in its place:
 * the store keeps a file only when its hash is the one the model names.
 */
function seeded(id: string, fixtureName = 'tokenizer'): ModelInfo {
    const found = model(id);
    assert.ok(isDownloadable(found.encoder), `${id} downloads nothing`);
    const file = found.encoder.kind === 'tiktokenModel' ? path.join(FIXTURES, 'kimi', 'tiktoken.model') : path.join(FIXTURES, fixtureName, 'tokenizer.json');
    return { ...found, encoder: { ...found.encoder, keptSha256: keptSha256(readFileSync(file)) } };
}

/**
 * Place the fixture tokenizer in the store as if it had been downloaded.
 *
 * Mirrors TokenizerStore's on-disk layout: one directory per repo, with the
 * slash flattened.
 */
async function seedTokenizer(
    storage: vscode.Uri,
    repo: string,
    fixtureName = 'tokenizer',
): Promise<void> {
    const fixture = vscode.Uri.file(path.join(__dirname, '..', '..', '..', 'test', 'fixtures', fixtureName));
    const target = vscode.Uri.joinPath(storage, repo.replace(/[/\\]/g, '--'));
    await vscode.workspace.fs.createDirectory(target);

    for (const name of ['tokenizer.json', 'tokenizer_config.json']) {
        await vscode.workspace.fs.copy(
            vscode.Uri.joinPath(fixture, name),
            vscode.Uri.joinPath(target, name),
            { overwrite: true },
        );
    }
}

/** Place the synthetic Kimi rank table in the store as if downloaded. */
async function seedRankTable(storage: vscode.Uri, repo: string): Promise<void> {
    const fixture = vscode.Uri.file(
        path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'kimi', 'tiktoken.model'),
    );
    const target = vscode.Uri.joinPath(storage, repo.replace(/[/\\]/g, '--'));
    await vscode.workspace.fs.createDirectory(target);
    await vscode.workspace.fs.copy(fixture, vscode.Uri.joinPath(target, 'tiktoken.model'), {
        overwrite: true,
    });
}

suite('tokenizer service', () => {
    let log: vscode.LogOutputChannel;
    let store: TokenizerStore;
    let tokenizer: TokenizerService;
    let storageUri: vscode.Uri;
    let testIndex = 0;

    // One channel for the whole suite. VS Code hands back the existing channel
    // for a name, and one disposed before it has finished opening — a quick
    // test can end that soon — stays registered but closed: every later use of
    // the name throws "Channel has been closed", failing whatever runs next.
    suiteSetup(() => {
        log = vscode.window.createOutputChannel('LLM Tokenizer (test)', { log: true });
    });

    suiteTeardown(() => {
        log.dispose();
    });

    setup(() => {
        // A fresh directory per test: one of these seeds a tokenizer, and the
        // others assert that nothing has been downloaded.
        storageUri = vscode.Uri.file(
            path.join(os.tmpdir(), `llm-tokenizer-test-${process.pid}-${testIndex++}`),
        );
        store = new TokenizerStore(storageUri);
        tokenizer = new TokenizerService(WORKER, store, log);
    });

    teardown(async () => {
        tokenizer.dispose();
        try {
            await vscode.workspace.fs.delete(storageUri, { recursive: true, useTrash: false });
        } catch {
            // Never created, which is the common case.
        }
    });

    test('the encodings built are exactly the ones the registry names', async () => {
        // build.mjs writes one file per encoding into out/encodings/ and
        // encoders.ts requires them by path at runtime. The two lists are
        // maintained by hand in different files — the TiktokenEncoding union
        // says it "must stay in sync with ENCODINGS" and nothing checked it. A registry entry naming an encoding that was not built
        // throws MODULE_NOT_FOUND inside the worker, which the service catches
        // and turns into a silent estimate for every OpenAI model. One built
        // that no model names ships its rank tables for nothing, as
        // cl100k_base did once GPT-4 Turbo was gone.
        const { MODELS } = await import('../../src/tokenizer/registry');
        const named = new Set<string>(
            MODELS.map(m => m.encoder).flatMap(e => (e.kind === 'tiktoken' ? [e.encoding] : [])),
        );
        assert.ok(named.size > 0, 'no model uses a bundled encoding');

        const dir = vscode.Uri.file(path.join(__dirname, '..', '..', '..', 'out', 'encodings'));
        const built = new Set(
            (await vscode.workspace.fs.readDirectory(dir))
                .filter(([, type]) => type === vscode.FileType.File)
                .map(([name]) => name.replace(/\.js$/, '')),
        );

        for (const encoding of named) {
            assert.ok(built.has(encoding), `${encoding} is in the registry but was not built`);
        }
        for (const encoding of built) {
            // A development build never empties out/, so a file an earlier
            // build left there fails this too; deleting out/ clears it.
            assert.ok(named.has(encoding), `${encoding} is built, but no model in the registry names it`);
        }
    });

    test('a file containing a special-token literal still counts exactly', async () => {
        // gpt-tokenizer disallows every special token by default and *throws* on
        // input containing one. A prompt template, a tokenizer_config.json or a
        // fine-tuning dataset holding the literal `<|endoftext|>` therefore
        // failed to count, and failed invisibly: the service swallowed the error
        // and returned a character estimate. Worse, the project scan folds
        // `exact &&=` across files, so one such file relabelled an entire exact
        // workspace as estimated.
        //
        // Entered through TokenizerService rather than the encoding module, so
        // the whole chain — worker, protocol, error path — is under test.
        // gpt-oss is covered with Harmony's own literals (<|start|>,
        // <|message|> and friends), which o200k_harmony, the encoding
        // tiktoken gives it, reads as special tokens.
        const cases: [string, string][] = [
            ['gpt-5.6-sol', '<|endoftext|>'],
            ['gpt-oss-120b', '<|start|>system<|message|>hi<|end|>'],
        ];

        for (const [id, literal] of cases) {
            const target = model(id);
            const text = `prefix ${literal} suffix`;

            const result = await tokenizer.count(text, target);

            assert.ok(result.exact, `${id} degraded to an estimate on ${literal}`);
            // The literal must be encoded as text, so it costs more than one
            // token — a special token would be exactly one.
            const plain = await tokenizer.count('prefix  suffix', target);
            assert.ok(
                result.count > plain.count + 1,
                `${id} counted ${literal} as ${result.count - plain.count} token(s); it should be encoded as text`,
            );
        }
    });

    test('counts OpenAI models exactly, with known values', async () => {
        // Golden values from tiktoken itself. A change here means the encoding
        // tables shifted, which would silently move every OpenAI count.
        // So are the rest, each of which gpt-tokenizer 4.0.0 counted a token
        // or more off: byte-order marks inside text; U+0085 after a space;
        // `'ſ`, whose long s folds to the `s` of `'s`; and before `'s`, a
        // letter new in Unicode 16.0 (U+13460) and a code point new in 17.0
        // (U+3291F), as 4.0.0 read them with the runtime's own tables, 15.1 in
        // VS Code 1.105 and 17.0 in 1.149, where tiktoken reads 16.0's.
        const cases: [string, string, number][] = [
            ['gpt-5.6-sol', 'Hello world!', 3],
            ['gpt-5.6-sol', 'const x = 42;', 6],
            ['gpt-5.6-sol', 'a\uFEFFb', 3],
            ['gpt-5.6-sol', '\uFEFF\uFEFF', 1],
            ['gpt-5.6-sol', 'hello\uFEFFworld', 3],
            ['gpt-5.6-sol', ' \u0085a', 4],
            ['gpt-5.6-sol', " I'\u017F", 2],
            ['gpt-5.6-sol', "it\u{13460}'s", 6],
            ['gpt-5.6-sol', "it\u{3291F}'s", 7],
        ];

        // The marks are invisible in a failure message, so it names them.
        const shown = (text: string): string =>
            text.replace(/[\u0085\uFEFF]/g, mark => `<U+${mark.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
        for (const [id, text, expected] of cases) {
            const result = await tokenizer.count(text, model(id));
            assert.strictEqual(result.count, expected, `${id} on "${shown(text)}"`);
            assert.strictEqual(result.exact, true);
        }
    });

    test('every bundled encoding loads', async () => {
        // Each encoding is a separate lazily-required bundle; a packaging
        // mistake shows up as one of these failing to load. One model for each
        // encoding the registry names, so the list cannot fall behind it.
        const { MODELS } = await import('../../src/tokenizer/registry');
        const byEncoding = new Map<string, ModelInfo>();
        for (const m of MODELS) {
            if (m.encoder.kind === 'tiktoken' && !byEncoding.has(m.encoder.encoding)) {
                byEncoding.set(m.encoder.encoding, m);
            }
        }
        assert.ok(byEncoding.size > 0, 'no model uses a bundled encoding');

        for (const [encoding, m] of byEncoding) {
            const result = await tokenizer.count('token counting', m);
            assert.ok(result.count > 0, `${encoding} (${m.id}) produced no tokens`);
            assert.strictEqual(result.exact, true, `${encoding} (${m.id}) should be exact`);
        }
    });

    test('empty input is zero tokens and costs no round trip', async () => {
        const result = await tokenizer.count('', model('gpt-5.6-sol'));
        assert.deepStrictEqual(result, { count: 0, exact: true });
    });

    test('models with no public tokenizer are counted, but marked estimated', async () => {
        // Anthropic and xAI publish no tokenizer for a current model. Returning
        // a number is fine; presenting it as exact is not.
        for (const id of ['claude-opus-5', 'grok-4.5']) {
            const result = await tokenizer.count('some text to count', model(id));
            assert.ok(result.count > 0);
            assert.strictEqual(result.exact, false, `${id} must not claim exactness`);
        }
    });

    test('Claude 4.7+ counts higher than Claude 4.6 for the same text', async () => {
        // Anthropic changed tokenizer at Opus 4.7; the same text costs roughly
        // a third more. Inferring the tokenizer from the version number is
        // wrong (Sonnet 4.6 shipped later and uses the old one), so the split
        // is hardcoded — this guards that it stays applied.
        const text = 'The quick brown fox jumps over the lazy dog. '.repeat(20);
        const current = await tokenizer.count(text, model('claude-opus-4-7'));
        const legacy = await tokenizer.count(text, model('claude-opus-4-6'));
        assert.ok(
            current.count > legacy.count,
            `expected Opus 4.7 (${current.count}) to exceed Opus 4.6 (${legacy.count})`,
        );
    });

    test('Sonnet 4.6 uses the legacy tokenizer despite its version number', async () => {
        const text = 'x'.repeat(1000);
        const sonnet46 = await tokenizer.count(text, model('claude-sonnet-4-6'));
        const opus46 = await tokenizer.count(text, model('claude-opus-4-6'));
        assert.strictEqual(sonnet46.count, opus46.count);
    });

    test('a model whose tokenizer has not been downloaded still returns a count', async () => {
        // Degrading to an estimate keeps the extension usable offline; failing
        // the count would leave the status bar blank.
        const result = await tokenizer.count('some text', model('llama-3.3-70b'));
        assert.ok(result.count > 0);
        assert.strictEqual(result.exact, false);
    });

    test('isExact reflects what can be counted without a download', async () => {
        assert.strictEqual(await tokenizer.isExact(model('gpt-5.6-sol')), true);
        assert.strictEqual(await tokenizer.isExact(model('claude-opus-5')), false);
        assert.strictEqual(await tokenizer.isExact(model('llama-3.3-70b')), false);
    });

    test('concurrent counts are correlated to the right request', async () => {
        // Every response carries an id; mixing them up would attribute one
        // file's count to another.
        const inputs = Array.from({ length: 40 }, (_, i) => 'word '.repeat(i + 1));
        const results = await Promise.all(inputs.map(t => tokenizer.count(t, model('gpt-5.6-sol'))));

        for (let i = 1; i < results.length; i++) {
            assert.ok(
                results[i].count > results[i - 1].count,
                `result ${i} (${results[i].count}) should exceed ${i - 1} (${results[i - 1].count})`,
            );
        }
    });

    test('counting survives a disposed and re-created service', () => {
        tokenizer.dispose();
        tokenizer = new TokenizerService(WORKER, store, log);
        return tokenizer.count('after restart', model('gpt-5.6-sol')).then(result => {
            assert.ok(result.count > 0);
        });
    });

    test('counting after dispose falls back instead of hanging', async () => {
        // v1.3.0 captured a `reject` it never called, so a dead worker left
        // every pending count unresolved and froze the status bar forever.
        tokenizer.dispose();
        const result = await tokenizer.count('still answers', model('gpt-5.6-sol'));
        assert.ok(result.count > 0);
        assert.strictEqual(result.exact, false, 'a fallback count is an estimate');
    });

    test("a crashed worker's late exit does not discard its replacement", async () => {
        // A worker that throws asynchronously emits 'error', and its 'exit'
        // usually arrives a turn later — after the next count has already
        // spawned a replacement. The unguarded 'exit' handler then discarded the
        // replacement: its answer was rejected into an estimate, and its thread
        // was orphaned, still running after dispose(). When 'exit' lands in the
        // same turn instead, the unguarded handler records the crash twice, so
        // the second crash below trips the respawn budget: either way, the last
        // count fails without the guard.
        tokenizer.dispose();
        tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-async.js'), store, log);
        const gpt = model('gpt-5.6-sol');

        const warm = await tokenizer.count('warm', gpt);
        assert.strictEqual(warm.exact, true, 'the stand-in worker answers exactly');

        for (let round = 1; round <= 2; round++) {
            const crashed = await tokenizer.count('CRASH', gpt);
            assert.strictEqual(crashed.exact, false, `crash ${round} falls back to an estimate`);

            const after = await tokenizer.count('after', gpt);
            assert.strictEqual(after.exact, true, `the replacement's answer was thrown away after crash ${round}`);
            assert.strictEqual(after.count, 'after'.length);
        }
    });

    test('a crash while loading a downloaded vocabulary does not shelve it for the session', async () => {
        // Re-hydration records a vocabulary as unusable only if the worker it
        // spoke to is still in use. Comparing Worker objects could not see a
        // crash when there was no worker before the load — the first count of a
        // session, or the first after a crash — because both sides were
        // undefined, so a downloaded tokenizer stayed an estimate until reload.
        // The download command could not fix it: the file is on disk, so it
        // answers "already downloaded".
        const llama = seeded('llama-3.3-70b');
        assert.strictEqual(llama.encoder.kind, 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        const spawnLog = path.join(os.tmpdir(), `llm-tokenizer-spawns-${process.pid}-${testIndex}`);
        process.env.LLM_TOKENIZER_TEST_SPAWN_LOG = spawnLog;
        try {
            tokenizer.dispose();
            tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-first-start.js'), store, log);

            const first = await tokenizer.count('abc', llama);
            assert.strictEqual(first.exact, false, 'the count the crash interrupted falls back to an estimate');

            // The fixture merges "a"+"b", so "abc" is exactly two tokens.
            const second = await tokenizer.count('abc', llama);
            assert.strictEqual(second.exact, true, 'the downloaded tokenizer was shelved after one crash');
            assert.strictEqual(second.count, 2);
        } finally {
            delete process.env.LLM_TOKENIZER_TEST_SPAWN_LOG;
            await fs.rm(spawnLog, { force: true });
        }
    });

    test('a worker that dies as it loads is not respawned for every count', async () => {
        // Every request used to spawn a fresh worker, so a bundle that fails at
        // load cost one thread start per file — 50 spawns for 50 counts,
        // measured — and each one ended in the estimate anyway.
        const spawnLog = path.join(os.tmpdir(), `llm-tokenizer-spawns-${process.pid}-${testIndex}`);
        process.env.LLM_TOKENIZER_TEST_SPAWN_LOG = spawnLog;
        // Counts the errors logged: once the service has stopped respawning, a
        // count must not log a failure of its own, or a scan logs one per file.
        let errors = 0;
        const countingLog = {
            error: () => { errors++; },
            warn: () => undefined,
            info: () => undefined,
            debug: () => undefined,
            trace: () => undefined,
        } as unknown as vscode.LogOutputChannel;
        try {
            tokenizer.dispose();
            tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-load.js'), store, countingLog);

            for (let i = 0; i < 20; i++) {
                const result = await tokenizer.count(`file ${i}`, model('gpt-5.6-sol'));
                assert.strictEqual(result.exact, false, `count ${i} should fall back to an estimate`);
                assert.ok(result.count > 0);
            }

            const spawned = (await fs.readFile(spawnLog, 'utf8')).length;
            assert.strictEqual(spawned, 3, `the worker was started ${spawned} times for 20 counts`);
            // Two per crash: the worker's own error, and the count it failed.
            assert.ok(errors <= 6, `${errors} errors logged for 3 crashes and 20 counts`);
        } finally {
            delete process.env.LLM_TOKENIZER_TEST_SPAWN_LOG;
            await fs.rm(spawnLog, { force: true });
        }
    });

    test('a vocabulary loaded before a crash is re-sent to the replacement worker', async () => {
        // A dead worker forgets what it held, so the service must forget it
        // too. Otherwise it skips re-hydration and counts against a
        // replacement that has nothing loaded, and the model stays an estimate
        // for the rest of the session.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        tokenizer.dispose();
        tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-on-demand.js'), store, log);

        // The fixture merges "a"+"b", so "abc" is exactly two tokens.
        assert.deepStrictEqual(await tokenizer.count('abc', llama), { count: 2, exact: true });
        assert.strictEqual((await tokenizer.count('CRASH', model('gpt-5.6-sol'))).exact, false);
        assert.deepStrictEqual(
            await tokenizer.count('abc', llama),
            { count: 2, exact: true },
            'the replacement worker was never sent the vocabulary',
        );
    });

    test('re-hydration reads the vocabulary from disk again, and never downloads it', async () => {
        // The extension host no longer keeps a vocabulary once the worker has
        // it, so a crash takes the only loaded copy with it and re-hydration
        // reads the file again. One deleted in the meantime — "Clear
        // Downloaded Tokenizers" in another window — must leave an estimate,
        // not a download: nothing on the count path reads the setting that
        // turns downloads off. Nor may it still be reported as downloaded, or
        // the download command would refuse to fetch it.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        tokenizer.dispose();
        tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-on-demand.js'), store, log);
        // The fixture merges "a"+"b", so "abc" is exactly two tokens.
        assert.deepStrictEqual(await tokenizer.count('abc', llama), { count: 2, exact: true });

        const dir = vscode.Uri.joinPath(storageUri, llama.encoder.repo.replace(/[/\\]/g, '--'));
        await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, 'tokenizer.json'));
        const asked: string[] = [];
        const original = globalThis.fetch;
        globalThis.fetch = (url: string | URL | Request) => {
            asked.push(url instanceof Request ? url.url : url.toString());
            return Promise.reject(new Error('the test is offline'));
        };
        try {
            assert.strictEqual((await tokenizer.count('CRASH', model('gpt-5.6-sol'))).exact, false);

            const after = await tokenizer.count('abc', llama);
            assert.strictEqual(after.exact, false, 'counted exactly with a vocabulary no longer on disk');
            assert.deepStrictEqual(asked, [], 're-hydration downloaded the vocabulary');
            assert.strictEqual(await tokenizer.isExact(llama), false, 'a deleted vocabulary is still reported as downloaded');
        } finally {
            globalThis.fetch = original;
        }
    });

    test('a crash that trips the budget mid re-hydration does not shelve the vocabulary', async () => {
        // Re-hydration compares the crash epoch to tell a vocabulary that cannot
        // be used from a worker that is dying. It read the epoch after checking
        // the disk, so it missed a crash during that check — the first read of
        // a large tokenizer.json takes a quarter of a second. When that crash
        // tripped the budget, the load the budget refused was recorded as an
        // unusable vocabulary, and the model stayed an estimate after the
        // budget ran out.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        // The disk check is held open until the third crash has landed.
        let release = (): void => undefined;
        const held = new Promise<void>(resolve => { release = resolve; });
        const isDownloaded = store.isDownloaded.bind(store);
        store.isDownloaded = async spec => {
            await held;
            return isDownloaded(spec);
        };

        let now = 0;
        tokenizer.dispose();
        tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-on-demand.js'), store, log, () => now);
        const gpt = model('gpt-5.6-sol');

        for (let crash = 1; crash <= 2; crash++) {
            assert.strictEqual((await tokenizer.count('CRASH', gpt)).exact, false, `crash ${crash}`);
        }
        const during = tokenizer.count('abc', llama);
        assert.strictEqual((await tokenizer.count('CRASH', gpt)).exact, false, 'crash 3');
        release();
        assert.strictEqual((await during).exact, false, 'counted while the budget was tripped');

        now += 61_000;
        // The fixture merges "a"+"b", so "abc" is exactly two tokens.
        const after = await tokenizer.count('abc', llama);
        assert.strictEqual(after.exact, true, 'the vocabulary was shelved once the budget ran out');
        assert.strictEqual(after.count, 2);
    });

    test('a download the crash budget refused to load is loaded once the budget runs out', async () => {
        // A count while a download is in flight finds nothing on disk and
        // records the vocabulary as missing. When a crash in that same moment
        // tripped the budget, the finished download was refused, and the stale
        // "missing" outlived the budget: the model stayed an estimate.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        const { repo } = llama.encoder;

        // The count's disk check is held until the third crash, and the
        // download until after it; the download then lands the fixture where a
        // real one would write.
        let releaseCheck = (): void => undefined;
        let releaseDownload = (): void => undefined;
        const checkHeld = new Promise<void>(resolve => { releaseCheck = resolve; });
        const downloadHeld = new Promise<void>(resolve => { releaseDownload = resolve; });
        const isDownloaded = store.isDownloaded.bind(store);
        store.isDownloaded = async spec => {
            await checkHeld;
            return isDownloaded(spec);
        };
        const fetchAsset = store.fetch.bind(store);
        store.fetch = async (spec, token) => {
            await downloadHeld;
            await seedTokenizer(storageUri, repo);
            return fetchAsset(spec, token);
        };

        let now = 0;
        tokenizer.dispose();
        tokenizer = new TokenizerService(path.join(CRASHING_WORKERS, 'crash-on-demand.js'), store, log, () => now);
        const gpt = model('gpt-5.6-sol');

        for (let crash = 1; crash <= 2; crash++) {
            assert.strictEqual((await tokenizer.count('CRASH', gpt)).exact, false, `crash ${crash}`);
        }
        const download = tokenizer.ensureExact(llama);
        const during = tokenizer.count('abc', llama);
        assert.strictEqual((await tokenizer.count('CRASH', gpt)).exact, false, 'crash 3');
        releaseCheck();
        assert.strictEqual((await during).exact, false, 'counted mid-download');
        releaseDownload();
        assert.strictEqual(await download, false, 'the budget let the finished download load');

        now += 61_000;
        // The fixture merges "a"+"b", so "abc" is exactly two tokens.
        const after = await tokenizer.count('abc', llama);
        assert.strictEqual(after.exact, true, 'the downloaded vocabulary was never loaded');
        assert.strictEqual(after.count, 2);
    });

    test('an undownloaded model stays an estimate, and never fetches mid-count', async () => {
        const llama = model('llama-3.3-70b');
        assert.strictEqual(llama.encoder.kind, 'hf');

        const result = await tokenizer.count('text', llama);
        assert.strictEqual(result.exact, false);
        assert.ok(Number.isFinite(result.count) && result.count > 0);
        assert.strictEqual(
            await store.isDownloaded(llama.encoder),
            false,
            'counting must not trigger a download on its own',
        );
    });

    test('a downloaded tokenizer is used, and survives the worker restarting', async () => {
        // Seeded from a tiny fixture rather than the network: the earlier
        // version of this test never put a tokenizer in the store at all, so it
        // asserted that an estimate stayed an estimate and proved nothing about
        // the path it claimed to cover.
        const llama = seeded('llama-3.3-70b');
        assert.strictEqual(llama.encoder.kind, 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        // The fixture merges "a"+"b", so "abc" is exactly two tokens and no
        // character heuristic would land on that number.
        const first = await tokenizer.count('abc', llama);
        assert.strictEqual(first.exact, true, 'a seeded tokenizer should give an exact count');
        assert.strictEqual(first.count, 2);

        // The worker forgets its loaded tokenizers when it dies. Without
        // re-hydration every later count silently degrades to an estimate —
        // correctly labelled, but permanently.
        tokenizer.dispose();
        tokenizer = new TokenizerService(WORKER, store, log);

        const afterRestart = await tokenizer.count('abc', llama);
        assert.strictEqual(afterRestart.exact, true, 'exactness must survive a worker restart');
        assert.strictEqual(afterRestart.count, 2);
    });

    test('an explicit download overrides an earlier "not on disk" result', async () => {
        // Counting remembers which tokenizers are absent so it stops asking the
        // file system once per file. That memo must not outlive an actual
        // download, or the command would appear to succeed and change nothing.
        const llama = seeded('llama-3.3-70b');
        assert.strictEqual(llama.encoder.kind, 'hf');

        const before = await tokenizer.count('abc', llama);
        assert.strictEqual(before.exact, false);

        await seedTokenizer(storageUri, llama.encoder.repo);
        assert.strictEqual(await tokenizer.ensureExact(llama), true);

        const after = await tokenizer.count('abc', llama);
        assert.strictEqual(after.exact, true);
        assert.strictEqual(after.count, 2);
    });

    test('special tokens are not counted as file content', async () => {
        // Some tokenizers prepend a beginning-of-sequence token — Mistral's
        // does. Counting it made every file one token heavy, and the result was
        // still labelled exact. The fixture's vocabulary is identical to the
        // plain one, so the corrected count must match it exactly.
        const llama = seeded('llama-3.3-70b', 'tokenizer-bos');
        assert.strictEqual(llama.encoder.kind, 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo, 'tokenizer-bos');

        const result = await tokenizer.count('abc', llama);
        assert.strictEqual(result.exact, true);
        assert.strictEqual(result.count, 2, 'the BOS token must not be counted');

        // And an empty file is still zero, not one.
        assert.deepStrictEqual(await tokenizer.count('', llama), { count: 0, exact: true });
    });

    test('Kimi is estimated until its rank table is present, then exact', async () => {
        // Moonshot publishes a tiktoken rank table rather than a
        // tokenizer.json, so this is a different download path to the Hugging
        // Face one — and the whole family was estimated before it existed.
        const kimi = seeded('kimi-k3');
        assert.strictEqual(kimi.encoder.kind, 'tiktokenModel');

        const before = await tokenizer.count('Hello', kimi);
        assert.strictEqual(before.exact, false);

        await seedRankTable(storageUri, kimi.encoder.repo);
        assert.strictEqual(await tokenizer.ensureExact(kimi), true);

        // The fixture merges "He" and "lo", so "Hello" is exactly three.
        const after = await tokenizer.count('Hello', kimi);
        assert.strictEqual(after.exact, true);
        assert.strictEqual(after.count, 3);
    });

    test('every Kimi model shares one downloaded rank table', async () => {
        // The rank file is byte-identical across the family, so the registry
        // points them all at one repo: downloading once must serve them all.
        const kimis = MODELS.filter(m => m.provider === 'Moonshot').map(m => m.id);
        assert.ok(kimis.length >= 2, kimis.join(', '));
        const repos = kimis.map(id => {
            const m = model(id);
            assert.strictEqual(m.encoder.kind, 'tiktokenModel');
            return m.encoder.kind === 'tiktokenModel' ? m.encoder.repo : '';
        });
        assert.strictEqual(new Set(repos).size, 1, `expected one repo, got ${repos.join(', ')}`);

        await seedRankTable(storageUri, repos[0]);
        for (const id of kimis) {
            const result = await tokenizer.count('Hello', seeded(id));
            assert.strictEqual(result.exact, true, `${id} should be exact`);
            assert.strictEqual(result.count, 3, id);
        }
    });

    test('clearing downloaded tokenizers leaves the rest of global storage alone', async () => {
        // The store keeps its directories in globalStorageUri, which the whole
        // extension shares, and clearing used to delete that directory whole:
        // whatever else was kept there went with the tokenizers.
        const llama = seeded('llama-3.3-70b');
        const kimi = seeded('kimi-k3');
        assert.ok(llama.encoder.kind === 'hf' && kimi.encoder.kind === 'tiktokenModel');
        await seedTokenizer(storageUri, llama.encoder.repo);
        await seedRankTable(storageUri, kimi.encoder.repo);
        // A stray file in a tokenizer's directory must not keep it: Finder
        // leaves a .DS_Store in any folder it has shown.
        const llamaDir = vscode.Uri.joinPath(storageUri, llama.encoder.repo.replace(/[/\\]/g, '--'));
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(llamaDir, '.DS_Store'), new Uint8Array([0]));

        const sibling = vscode.Uri.joinPath(storageUri, 'claude-code-usage');
        await vscode.workspace.fs.createDirectory(sibling);
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(sibling, 'usage.sqlite'), new Uint8Array([1, 2, 3]));
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(storageUri, 'notes.txt'), new Uint8Array([4]));

        await store.clear();

        const left = (await vscode.workspace.fs.readDirectory(storageUri)).map(([name]) => name).sort();
        assert.deepStrictEqual(left, ['claude-code-usage', 'notes.txt']);
        assert.deepStrictEqual([...(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(sibling, 'usage.sqlite')))], [1, 2, 3]);
        assert.strictEqual(await store.isDownloaded(llama.encoder), false);
        assert.strictEqual(await store.isDownloaded(kimi.encoder), false);
    });

    test('forgetting loaded vocabularies reverts counts to estimates', async () => {
        // Clearing the store alone left the worker holding its parsed
        // tokenizer, so the download command afterwards said "already
        // downloaded" and did nothing, while the rank table stayed resident
        // until the window reloaded.
        const kimi = seeded('kimi-k3');
        assert.strictEqual(kimi.encoder.kind, 'tiktokenModel');
        await seedRankTable(storageUri, kimi.encoder.repo);
        assert.strictEqual(await tokenizer.ensureExact(kimi), true);
        assert.strictEqual((await tokenizer.count('Hello', kimi)).exact, true);

        await store.clear();
        await tokenizer.forgetLoaded();

        const after = await tokenizer.count('Hello', kimi);
        assert.strictEqual(after.exact, false, 'the worker should have forgotten it too');
        assert.strictEqual(await tokenizer.isExact(kimi), false);
    });

    test('a cached vocabulary is used only when it is the file the model names', async () => {
        // Cached from another commit, or by an older version that read the
        // main branch: never counted as exact, and downloaded again.
        const pinned = seeded('llama-3.3-70b');
        const registry = model('llama-3.3-70b');
        assert.ok(pinned.encoder.kind === 'hf' && registry.encoder.kind === 'hf');
        await seedTokenizer(storageUri, pinned.encoder.repo);
        assert.strictEqual(await store.isDownloaded(registry.encoder), false, 'a file the registry does not name was used');
        assert.strictEqual(await tokenizer.isExact(registry), false);
        assert.strictEqual(await store.isDownloaded(pinned.encoder), true);
    });

    test('the store hands over a vocabulary as text, and keeps none of it', async () => {
        // Parsing is the worker's: done on the extension host, whose thread
        // every extension in the window shares, it held that thread for up to a
        // third of a second on Gemma 3's tokenizer.json, and the store then kept
        // the parsed object for the rest of the session, beside the worker's own.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);

        const asset = await store.peek(llama.encoder);
        assert.ok(asset?.kind === 'hf', 'the seeded vocabulary was not read');
        assert.strictEqual(asset.tokenizerJSON, readFileSync(path.join(FIXTURES, 'tokenizer', 'tokenizer.json'), 'utf8'));
        assert.strictEqual(asset.tokenizerConfig, readFileSync(path.join(FIXTURES, 'tokenizer', 'tokenizer_config.json'), 'utf8'));

        // Read from disk every time, never from a copy: gone from disk, gone.
        const dir = vscode.Uri.joinPath(storageUri, llama.encoder.repo.replace(/[/\\]/g, '--'));
        await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, 'tokenizer.json'));
        assert.strictEqual(await store.peek(llama.encoder), undefined, 'the store answered from a copy it kept');
        assert.strictEqual(await store.isDownloaded(llama.encoder), false);
    });

    test('a tokenizer_config.json that is missing or does not parse costs the config, not the load', async () => {
        // Counting does not need it, and some tokenizer-only mirrors publish
        // none. The worker parses it now, so the leniency the store had when it
        // parsed it has to hold there.
        const llama = seeded('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        await seedTokenizer(storageUri, llama.encoder.repo);
        const config = vscode.Uri.joinPath(storageUri, llama.encoder.repo.replace(/[/\\]/g, '--'), 'tokenizer_config.json');

        await vscode.workspace.fs.writeFile(config, new TextEncoder().encode('{ "unk_token": '));
        // The fixture merges "a"+"b", so "abc" is exactly two tokens.
        assert.deepStrictEqual(await tokenizer.count('abc', llama), { count: 2, exact: true }, 'a damaged config cost the load');

        await vscode.workspace.fs.delete(config);
        tokenizer.dispose();
        tokenizer = new TokenizerService(WORKER, store, log);
        assert.deepStrictEqual(await tokenizer.count('abc', llama), { count: 2, exact: true }, 'a missing config cost the load');
    });

    test('a download is read at the commit the registry names, and refused when its file is not the one named', async () => {
        const llama = model('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        const fixture = path.join(FIXTURES, 'tokenizer', 'tokenizer.json');
        // Pinned as a download is kept: written out again once parsed.
        const spec = { ...llama.encoder, keptSha256: keptSha256(JSON.stringify(JSON.parse(readFileSync(fixture, 'utf8')))) };
        const asked: string[] = [];
        const original = globalThis.fetch;
        // The store asks with a URL string; the fixture of that name answers.
        globalThis.fetch = (url: string | URL | Request) => {
            const asking = url instanceof Request ? url.url : url.toString();
            asked.push(asking);
            const body = readFileSync(path.join(FIXTURES, 'tokenizer', path.basename(asking)));
            return Promise.resolve(new Response(body, { status: 200, headers: { 'content-length': String(body.length) } }));
        };
        try {
            await assert.rejects(
                store.fetch({ ...spec, keptSha256: '0'.repeat(64) }),
                (error: unknown) => error instanceof TokenizerDownloadError && /not the file this version names/.test(error.message),
            );
            // Nothing of it was kept.
            assert.strictEqual(await store.isDownloaded(spec), false);
            const fetched = await store.fetch(spec);
            assert.ok(fetched.kind === 'hf');
            // Handed over as the text it kept, for the worker to parse, rather
            // than as the object parsed here to work that text out.
            assert.strictEqual(fetched.tokenizerJSON, JSON.stringify(JSON.parse(readFileSync(fixture, 'utf8'))));
            const at = `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/`;
            assert.ok(asked.length > 0 && asked.every(u => u.startsWith(at)), asked.join(' '));
            // What it kept is what the hash is of: another window reads it back as the same file.
            assert.strictEqual(await new TokenizerStore(storageUri).isDownloaded(spec), true);
        } finally {
            globalThis.fetch = original;
        }
    });

    test('a vocabulary in a folder of its repo is read from that folder, and kept under the repo', async () => {
        // Qwen4 keeps its tokenizer.json in tokenizer-compat/; asked for at
        // the repo's root, Hugging Face answers 404.
        const llama = model('llama-3.3-70b');
        assert.ok(llama.encoder.kind === 'hf');
        const fixture = path.join(FIXTURES, 'tokenizer', 'tokenizer.json');
        const spec = {
            ...llama.encoder,
            subfolder: 'tokenizer-compat',
            keptSha256: keptSha256(JSON.stringify(JSON.parse(readFileSync(fixture, 'utf8')))),
        };
        const asked: string[] = [];
        const original = globalThis.fetch;
        globalThis.fetch = (url: string | URL | Request) => {
            const asking = url instanceof Request ? url.url : url.toString();
            asked.push(asking);
            const body = readFileSync(path.join(FIXTURES, 'tokenizer', path.basename(asking)));
            return Promise.resolve(new Response(body, { status: 200, headers: { 'content-length': String(body.length) } }));
        };
        try {
            assert.ok((await store.fetch(spec)).kind === 'hf');
            const at = `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/tokenizer-compat/`;
            assert.deepStrictEqual(asked.sort(), [`${at}tokenizer.json`, `${at}tokenizer_config.json`]);
            // Another window's store finds it where this one kept it.
            assert.strictEqual(await new TokenizerStore(storageUri).isDownloaded(spec), true);
        } finally {
            globalThis.fetch = original;
        }
    });

    test('a cache file is never left half-written', async () => {
        // A rank table parses line by line, so a torn write leaves a plausible
        // but short table that reads back as an exact tokenizer for as long as
        // it sits on disk. The write goes to a sibling and is renamed, so the
        // target either does not exist or is whole.
        const dir = vscode.Uri.joinPath(storageUri, 'atomic-write');
        await vscode.workspace.fs.createDirectory(dir);
        const target = vscode.Uri.joinPath(dir, 'tiktoken.model');

        await writeWhole(dir, 'tiktoken.model', 'IQ== 0\nIg== 1\n');
        assert.strictEqual(
            new TextDecoder().decode(await vscode.workspace.fs.readFile(target)),
            'IQ== 0\nIg== 1\n',
        );

        // Overwriting an existing file works, and leaves no scratch behind.
        await writeWhole(dir, 'tiktoken.model', 'IQ== 0\n');
        assert.strictEqual(
            new TextDecoder().decode(await vscode.workspace.fs.readFile(target)),
            'IQ== 0\n',
        );

        const left = (await vscode.workspace.fs.readDirectory(dir)).map(([name]) => name);
        assert.deepStrictEqual(left, ['tiktoken.model'], `scratch files left behind: ${left.join(', ')}`);
    });

    test('clearing the cache is not undone by a download already in flight', async () => {
        // The download resolves after the clear. It used to repopulate the
        // in-memory cache behind the "cleared" message, so counts stayed exact
        // and the download command reported "already downloaded".
        const kimi = seeded('kimi-k3');
        assert.strictEqual(kimi.encoder.kind, 'tiktokenModel');
        await seedRankTable(storageUri, kimi.encoder.repo);
        assert.strictEqual(await store.isDownloaded(kimi.encoder), true);

        await store.clear();

        assert.strictEqual(
            await store.isDownloaded(kimi.encoder),
            false,
            'the store still reports a tokenizer after being cleared',
        );
    });

    test('a check still reading when the cache is cleared does not undo the clear', async () => {
        // The store remembers which files matched their pins, so that asking
        // again reads nothing. A check that began before the clear finds the
        // file; recorded after the clear, that would report it downloaded for
        // the rest of the session.
        const kimi = seeded('kimi-k3');
        assert.ok(kimi.encoder.kind === 'tiktokenModel');
        await seedRankTable(storageUri, kimi.encoder.repo);

        const during = store.isDownloaded(kimi.encoder);
        await store.clear();
        await during; // Began before the clear, so whatever it answered is stale.

        assert.strictEqual(
            await store.isDownloaded(kimi.encoder),
            false,
            'a check begun before the clear restored what it cleared',
        );
    });

    test('text past the file cap is estimated, not tokenized', async () => {
        // The scan caps file size before reading, but an open editor hands over
        // a document that is already in memory, so nothing stopped a 30 MB file
        // reaching the tokenizer — 8.5 s and a 3.3 GB spike on the Hugging Face
        // backend, repeated on every debounced keystroke.
        const gpt = model('gpt-5.6-sol');
        const over = 'a'.repeat(MAX_TOKENIZED_FILE_BYTES + 1);

        const result = await tokenizer.count(over, gpt);
        assert.strictEqual(result.exact, false, 'an uncounted estimate must not claim to be exact');
        assert.ok(result.count > 0);

        // Just under the cap still goes to the worker and counts exactly.
        const under = await tokenizer.count('a'.repeat(1_000), gpt);
        assert.strictEqual(under.exact, true);
    });

    test('large input is counted without blocking the host', async () => {
        const big = 'lorem ipsum dolor sit amet '.repeat(20_000); // ~540 KB
        const started = Date.now();
        const result = await tokenizer.count(big, model('gpt-5.6-sol'));
        assert.ok(result.count > 100_000, `unexpectedly few tokens: ${result.count}`);
        assert.ok(Date.now() - started < 30_000, 'counting took implausibly long');
    });
});
