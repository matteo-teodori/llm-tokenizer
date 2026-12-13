/**
 * Encoder backends.
 *
 * Four backends, in descending order of trustworthiness:
 *
 *   1. `tiktoken`       OpenAI's own BPE, via `gpt-tokenizer`. Exact, bundled, fast.
 *   2. `hf`             the model's real `tokenizer.json`, fetched once from
 *                       Hugging Face and cached. Exact, but costs a download.
 *   3. `tiktokenModel`  a tiktoken rank table where the provider publishes one
 *                       instead of a tokenizer.json — Moonshot's Kimi family.
 *                       Also exact, also downloaded.
 *   4. `heuristic`      characters ÷ ratio. For models whose tokenizer is not
 *                       published (Claude, Grok, GPT-6 and a few others), and
 *                       for any other until its vocabulary is downloaded.
 *                       Always reported as an estimate.
 *
 * The encoders themselves run inside the worker; the host imports this module
 * only for the spec types and the `isDownloadable` / `supportsRankTables`
 * predicates it needs to decide what to offer.
 */

import * as path from 'path';

import type { PinnableTokenizer, TokenizersLibrary } from './unicode16';

/** How a model's tokens are counted, and how much you should trust the number. */
export type EncoderKind = 'tiktoken' | 'hf' | 'tiktokenModel' | 'heuristic';

/**
 * tiktoken encodings we ship. Must stay in sync with `ENCODINGS` in scripts/bundles.mjs.
 *
 * Only those a model in the registry uses, since each ships its own rank
 * tables: `cl100k_base` went with GPT-4 Turbo and GPT-3.5 Turbo, the last
 * models on it, and `p50k_base` and `r50k_base` are absent for the same
 * reason. gpt-oss counts with `o200k_base`: tiktoken's `o200k_harmony` is the
 * same tables with Harmony's special tokens added, and special tokens are
 * counted as text here (see ENCODE_LITERALLY), so it would ship them twice for
 * identical counts.
 */
export type TiktokenEncoding = 'o200k_base';

export interface TiktokenSpec {
    kind: 'tiktoken';
    encoding: TiktokenEncoding;
}

export interface HfSpec {
    kind: 'hf';
    /** Hugging Face repo holding a downloadable `tokenizer.json`. Must be ungated. */
    repo: string;
    /**
     * The folder in the repo that holds it, where that is not the root: Qwen4
     * keeps its own tiktoken table at the root and a tokenizer.json in
     * `tokenizer-compat/`. Hugging Face's loaders call it `subfolder` too.
     */
    subfolder?: string;
    /** The commit it is read at, and its file's hash: see `PinnedSource`. */
    revision: string;
    keptSha256: string;
    /**
     * Fallback used until the tokenizer has been downloaded, or if the download
     * fails. Keeps the extension useful offline instead of showing nothing.
     */
    fallback: HeuristicSpec;
}

/**
 * A model whose vocabulary ships as a tiktoken rank table rather than a
 * `tokenizer.json` — Moonshot's Kimi family. Downloaded and cached the same
 * way, and exact once present.
 */
export interface TiktokenModelSpec {
    kind: 'tiktokenModel';
    /** Hugging Face repo holding a downloadable `tiktoken.model`. Must be ungated. */
    repo: string;
    subfolder?: string;
    revision: string;
    keptSha256: string;
    fallback: HeuristicSpec;
}

/**
 * Where a downloaded vocabulary comes from: a repo, and a folder in it where
 * the file is not at the root, at one commit, never at whatever its main
 * branch holds now, so a change upstream never changes a count until the
 * registry moves to it. `keptSha256` is the SHA-256 of the
 * file as the store keeps it, and is checked on every download and every
 * read: tokenizer.json as `JSON.stringify` writes it out again once parsed,
 * which is not the published file's own hash, and tiktoken.model as it is.
 * `scripts/pin-tokenizers.mjs` works out both for a registry refresh.
 */
export type PinnedSource = Pick<HfSpec, 'repo' | 'subfolder' | 'revision' | 'keptSha256'>;

export interface HeuristicSpec {
    kind: 'heuristic';
    /**
     * Characters per token, for English prose and code.
     *
     * Each constant records where its figure comes from at its definition in
     * `models.ts` — most are measured on a related published vocabulary, and
     * Grok's is openly uncalibrated because no current Grok tokenizer exists
     * to measure against. The bare figures passed to `hf()` there are
     * placeholders shown until a download completes, and its docstring says
     * so. This used to cite a `docs/calibration.md` that was never written,
     * which read as provenance the ratios did not have.
     *
     * Note the unit: `length` is UTF-16 code units, so the ratio is only
     * meaningful for Latin-script text. See `heuristicEncoder`.
     */
    charsPerToken: number;
}

export type EncoderSpec = TiktokenSpec | HfSpec | TiktokenModelSpec | HeuristicSpec;

/** Specs whose vocabulary is fetched once and cached, rather than bundled. */
export type DownloadableSpec = HfSpec | TiktokenModelSpec;

export function isDownloadable(spec: EncoderSpec): spec is DownloadableSpec {
    return spec.kind === 'hf' || spec.kind === 'tiktokenModel';
}

/**
 * How much a model's counts can be trusted, as three states rather than two.
 *
 * Callers used to ask about a specific kind — `=== 'hf'` for "downloadable",
 * `=== 'heuristic'` for "not exact" — and both stopped being true as kinds were
 * added: the first shipped a download path Kimi could never reach, the second
 * labelled Kimi "exact" with nothing on disk. Deciding it here means a new kind
 * is a compile error rather than a wrong label.
 */
export type Accuracy = 'exact' | 'after-download' | 'estimated';

export function accuracyOf(spec: EncoderSpec): Accuracy {
    switch (spec.kind) {
        case 'tiktoken': return 'exact';
        case 'hf':
        case 'tiktokenModel': return 'after-download';
        case 'heuristic': return 'estimated';
    }
}

/** A loaded, ready-to-use encoder. */
export interface Encoder {
    readonly kind: EncoderKind;
    /** True when the count is exact rather than estimated. */
    readonly exact: boolean;
    count(text: string): number;
}

// ─────────────────────────────────────────────────────────────────────────────
// tiktoken (bundled, exact, 15–27 MB/s)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Each encoding is built into its own file under `out/encodings/` (see
 * `build.mjs`) and required by path at runtime, on the first count for a
 * model that uses it.
 *
 * This matters: the rank tables are constructed at module load, which costs
 * o200k_base 65 to 70 ms and 15 MB of heap, and a worker counting only
 * downloaded vocabularies or estimates never needs them. Measured with
 * gpt-tokenizer 4.1.2 in VS Code 1.105's and 1.149's runtimes, which then
 * counted this repository's files one by one at 15 and 27 MB/s.
 */
type GptTokenizerModule = {
    countTokens(text: string, options?: { disallowedSpecial?: ReadonlySet<string> }): number;
};

/**
 * Passed as `disallowedSpecial` so special-token literals are encoded as text.
 *
 * `gpt-tokenizer` disallows every special token by default and *throws* on
 * input containing one, rather than encoding it. A file holding the literal
 * `<|endoftext|>` — a prompt template, a tokenizer_config.json, a fine-tuning
 * dataset, this project's own tests — therefore failed to count, and the
 * failure was invisible: the worker reported an error, the service fell back to
 * `length / 3.8`, and because the scan folds `exact &&=` across every file, one
 * such file relabelled an entire exact workspace as an estimate.
 *
 * An empty set has it count the literal as the text it is: special tokens
 * belong to chat templating, not to the contents of a file. Kimi's backend
 * does the same, as Moonshot's rank table holds no special tokens. A
 * tokenizer.json differs: the Rust library it is written for matches its added
 * tokens wherever they occur, so `<|endoftext|>` is one token for Qwen and
 * `<|begin_of_text|>` one for Llama, and the `hf` backend counts them as that
 * library does. Shared and frozen — it is read on every count.
 */
const ENCODE_LITERALLY: ReadonlySet<string> = new Set<string>();

const tiktokenCache = new Map<TiktokenEncoding, Encoder>();

function loadTiktokenModule(encoding: TiktokenEncoding): GptTokenizerModule {
    // Built with __dirname rather than a bare template literal: esbuild expands
    // `require(`./encodings/${x}.js`)` into a directory glob at build time and
    // then fails to resolve it. An absolute path is opaque to the bundler and
    // resolved normally at runtime.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(path.join(__dirname, 'encodings', `${encoding}.js`)) as GptTokenizerModule;
}

function tiktokenEncoder(encoding: TiktokenEncoding): Encoder {
    const cached = tiktokenCache.get(encoding);
    if (cached) {
        return cached;
    }

    const mod = loadTiktokenModule(encoding);
    const encoder: Encoder = {
        kind: 'tiktoken',
        exact: true,
        // `countTokens` counts without materialising the token array, which
        // matters when walking a whole workspace.
        count: text => mod.countTokens(text, { disallowedSpecial: ENCODE_LITERALLY }),
    };

    tiktokenCache.set(encoding, encoder);
    return encoder;
}

// ─────────────────────────────────────────────────────────────────────────────
// Hugging Face tokenizer.json (downloaded once, exact, ~5 MB/s)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `@huggingface/tokenizers` — the tokenizer implementation on its own, with no
 * dependencies.
 *
 * The obvious alternative, `@huggingface/transformers`, contains the same
 * tokenizer code but depends on onnxruntime-node: 215 MB of native binaries
 * that a token counter never runs. Keeping it out of the bundle required an
 * esbuild plugin stubbing the inference stack, which worked but was
 * load-bearing — one upstream import-path change and the VSIX would silently
 * grow by two orders of magnitude. Verified equivalent: identical counts on
 * Llama 3, Qwen 3, DeepSeek, Mistral and Gemma, including CJK and emoji.
 *
 * It reads a pattern's `\p{…}` classes from the runtime's own Unicode
 * tables, 15.1 in VS Code 1.105 and 17.0 in 1.149, and normalizes with the
 * runtime's NFC, where the Rust library every tokenizer.json is written for
 * reads 16.0's classes and 9.0's NFC: unicode16.ts has the patterns of its
 * Split steps and an NFC normalizer read them as Rust does, which is all of
 * a tokenizer.json that reads Unicode tables in every vocabulary the registry
 * names. What it leaves to the library, it lists.
 */
/**
 * `encode` returns an encoding object, not an array — reading `.length` on it
 * yields `undefined`, which is exactly the kind of silently-wrong number this
 * release exists to remove. The count is `ids.length`.
 *
 * Those ids include the special tokens the tokenizer's post-processor adds:
 * `encode` adds them unless it is passed `add_special_tokens: false`, and this
 * library honours the option. `hfEncoder` takes them off by subtracting what
 * the empty string encodes to instead, which comes to the same count: every
 * post-processor the library implements adds the same tokens whatever the
 * input. Measured with the 17 Hugging Face vocabularies the registry named at
 * 2.2.0, over this repository's own files, the two never differed.
 */
interface HfEncoding {
    ids: number[];
    tokens: string[];
}

type HfTokenizer = PinnableTokenizer & { encode(text: string): HfEncoding };

type TokenizersModule = TokenizersLibrary & {
    Tokenizer: new (tokenizerJSON: unknown, tokenizerConfig: unknown) => HfTokenizer;
};

let library: TokenizersModule | undefined;

function loadTokenizerLibrary(): TokenizersModule {
    if (!library) {
        // Deferred so a workspace using only OpenAI models never loads it.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        library = require('@huggingface/tokenizers') as TokenizersModule;
    }
    return library;
}

/**
 * unicode16.ts's pinning, deferred like the library. Should it throw, the
 * tokenizer keeps the library's own reading, as before.
 */
function pinUnicode(lib: TokenizersModule, tokenizer: HfTokenizer, json: TokenizerJSON): void {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { pinToRustUnicode } = require('./unicode16') as typeof import('./unicode16');
        pinToRustUnicode(lib, tokenizer, json);
    } catch {
        // The library's own reading, as before.
    }
}

/** `tokenizer.json` + `tokenizer_config.json`, as text. */
export interface HfTokenizerFiles {
    kind: 'hf';
    /** As the store keeps it: the text whose hash `keptSha256` is. */
    tokenizerJSON: string;
    /** `{}` where the repo publishes none, as some tokenizer-only mirrors do. */
    tokenizerConfig: string;
}

/** A raw `tiktoken.model` rank table, as fetched from the Hub. */
export interface TiktokenModelFile {
    kind: 'tiktokenModel';
    rankFile: string;
}

/**
 * A downloaded vocabulary.
 *
 * One type so the store, the worker protocol and the service all have a single
 * path for "fetch this model's vocabulary and hand it to the worker", whatever
 * shape the provider happens to publish.
 *
 * Text in both shapes, parsed only in the worker. The store used to parse
 * tokenizer.json on the extension host, whose thread every extension in the
 * window shares, and then post the parsed object, which took about as long to
 * copy across as to parse: measured with Gemma 3's in VS Code 1.105's runtime,
 * loading it held that thread for 150 to 320 ms at a stretch, where reading
 * and posting the text holds it for 34 to 41. The worker builds its tokenizer
 * from its own copy either way.
 */
export type TokenizerAsset = HfTokenizerFiles | TiktokenModelFile;

const hfCache = new Map<string, Encoder>();

export function hfEncoder(repo: string, files: HfTokenizerFiles): Encoder {
    const cached = hfCache.get(repo);
    if (cached) {
        return cached;
    }

    const lib = loadTokenizerLibrary();
    const json = dropBeforeMerging(JSON.parse(files.tokenizerJSON) as TokenizerJSON);
    const tokenizer = new lib.Tokenizer(json, parseConfig(files.tokenizerConfig));
    pinUnicode(lib, tokenizer, json);

    /**
     * Tokens this tokenizer adds regardless of input.
     *
     * Some tokenizers carry a `TemplateProcessing` post-processor that prepends
     * a beginning-of-sequence token — Mistral's does, so every file came back
     * one token heavy, and it was labelled exact. Those tokens belong to chat
     * templating, not to the contents of a file, so the constant is measured
     * once here and subtracted. Measured: Mistral Large 3 and Llama 3.3 add
     * one token to the empty string (Llama's ByteLevel is followed by a
     * TemplateProcessing step); Qwen 3.6 and DeepSeek V4 use a plain ByteLevel
     * post-processor and add none.
     */
    const specialTokenBaseline = tokenizer.encode('').ids.length;

    const encoder: Encoder = {
        kind: 'hf',
        exact: true,
        count: text => Math.max(0, tokenizer.encode(text).ids.length - specialTokenBaseline),
    };

    hfCache.set(repo, encoder);
    return encoder;
}

/**
 * `tokenizer_config.json`, or an empty one where it does not parse: counting
 * does not need it, so a damaged one must not cost the load.
 */
function parseConfig(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return {};
    }
}

/** The parts of a parsed `tokenizer.json` that `bytesDroppedBeforeMerging` reads. */
interface TokenizerJSON {
    model?: ModelJSON;
    pre_tokenizer?: PreTokenizerJSON | null;
}

interface ModelJSON {
    type?: string;
    unk_token?: string | null;
    byte_fallback?: boolean;
    ignore_merges?: boolean;
    continuing_subword_prefix?: string | null;
    end_of_word_suffix?: string | null;
    vocab?: Record<string, number> | unknown[];
    merges?: unknown[];
}

interface PreTokenizerJSON {
    type: string;
    pretokenizers?: PreTokenizerJSON[];
}

/**
 * The character ByteLevel stands each byte for: GPT-2's `bytes_to_unicode`.
 * Printable Latin-1 bytes stand for themselves and the other 68 for U+0100
 * onwards, in byte order, so CR (0x0D) is `č`, U+010D.
 */
const BYTE_LEVEL_SYMBOLS: readonly string[] = (() => {
    const printable = (byte: number): boolean =>
        (byte >= 0x21 && byte <= 0x7e) || (byte >= 0xa1 && byte <= 0xac) || byte >= 0xae;
    let next = 0x100;
    return Array.from({ length: 256 }, (_, byte) => String.fromCharCode(printable(byte) ? byte : next++));
})();

/** Every step of a pre-tokenizer, with its Sequences flattened. */
function preTokenizerSteps(step: PreTokenizerJSON | null | undefined): PreTokenizerJSON[] {
    if (!step) {
        return [];
    }
    return step.type === 'Sequence' ? (step.pretokenizers ?? []).flatMap(preTokenizerSteps) : [step];
}

/**
 * Whether this library builds a BPE from `model`: one whose type says so, or,
 * where the type is missing, one its `create_tokenizer_model` takes for a BPE,
 * a vocabulary object beside `merges`, `continuing_subword_prefix` and
 * `unk_token`. Rust reads such a model as a BPE too.
 */
function isBPE(model: ModelJSON): boolean {
    if (model.type !== undefined) {
        return model.type === 'BPE';
    }
    return (
        !!model.vocab &&
        !Array.isArray(model.vocab) &&
        ['merges', 'continuing_subword_prefix', 'unk_token'].every(key => Object.hasOwn(model, key))
    );
}

/**
 * Bytes UTF-8 produces that a byte-level BPE has no symbol for, which Hugging
 * Face's Rust tokenizers drops before merging and this library after.
 *
 * With no `unk_token` and no `byte_fallback`, neither emits a token for such a
 * byte. But Rust leaves it out of the piece before merging, so the symbols
 * either side of it become neighbours and can merge, while this library
 * merges with it still in place and skips it afterwards (`BPE.encode`), so
 * they cannot. Tencent's Hy3, in the registry until December 2026, had no
 * symbol for CR: `\r\n\r\n` came out as two tokens where Rust gives one, `;\r\n` as two where Rust gives one, and CRLF
 * copies of this repository's 172 text files as 875,837 tokens against
 * Rust's 817,733 (+7.1%), 166 of the files off, the worst by 23.5%.
 *
 * Empty unless the model is a BPE behind a ByteLevel pre-tokenizer with none
 * of `unk_token` (both put it in the byte's place), `byte_fallback`,
 * `ignore_merges`, `continuing_subword_prefix` or `end_of_word_suffix`: the
 * emulation below was measured exact only without them. With `ignore_merges`
 * it is not, measured on a fixture: this library looks a piece up whole
 * before merging it, so with CR gone `a\r\n` matched a token `aĊ` and counted
 * one where Rust, looking up the piece with CR still in it, counts two.
 *
 * Only bytes UTF-8 produces: TextEncoder, which ByteLevel encodes with,
 * yields no 0xC0, 0xC1 or 0xF5–0xFF for any code point or lone surrogate.
 * Measured on the 20 vocabularies the registry pinned in December 2026: only
 * Hy3's lacked any symbol, 14 of them, CR's, 0xC0's, 0xC1's and 0xF5's to
 * 0xFF's, so its list was CR alone. The 19 left lack none: the step is kept
 * for the next vocabulary that does.
 */
export function bytesDroppedBeforeMerging(tokenizer: TokenizerJSON): number[] {
    const model = tokenizer.model;
    if (
        !model ||
        !isBPE(model) ||
        model.unk_token != null ||
        model.byte_fallback === true ||
        model.ignore_merges === true ||
        !!model.continuing_subword_prefix ||
        !!model.end_of_word_suffix ||
        !preTokenizerSteps(tokenizer.pre_tokenizer).some(step => step.type === 'ByteLevel')
    ) {
        return [];
    }
    const vocab = model.vocab ?? {};
    const inUTF8 = (byte: number): boolean => byte < 0xc0 || (byte > 0xc1 && byte < 0xf5);
    return BYTE_LEVEL_SYMBOLS.flatMap((symbol, byte) => (inUTF8(byte) && !Object.hasOwn(vocab, symbol) ? [byte] : []));
}

/**
 * `tokenizer` with a last pre-tokenizer step for each byte
 * `bytesDroppedBeforeMerging` finds, taking its symbol out of every piece, so
 * that this library's BPE merges the piece Rust's does. Measured with Hy3
 * against Rust tokenizers 0.22.2 on Node 22 and 24: the same count for each
 * of the 172 files, their CRLF copies and 3,685 edge strings, 2,776 of them
 * with a CR in them: lone and doubled, in CRLF runs, beside every control
 * character, U+FEFF and U+0085 and a literal `č`, in and around added-token
 * literals, and random mixes of them.
 *
 * Taking CR out of the text before encoding is not the same: Hy3's split
 * pattern matches `[\r\n]`, so a lone CR ends a piece and, gone, joins two.
 * That counted 289 of those 3,685 strings differently, `a\rb` as one token
 * where Rust counts two.
 *
 * Hy3's one step added 1 to 6% to the CPU time of counting the 172 files or
 * their five largest, on Node 22 and 24; one for each of the 14 bytes its
 * vocabulary lacks, those UTF-8 never produces included, added about 40%.
 *
 * Rust has no `Replace` pre-tokenizer and refuses a file with one, and this
 * library's README does not list it, though its factory builds it and its
 * types name it (`ReplacePreTokenizer`): so the step goes into the object
 * handed to the library, never into the stored file, whose `keptSha256`
 * stays the published one's. A version without it throws `Unknown
 * PreTokenizer type` when the tokenizer is built, and the model shows an
 * estimate rather than a wrong count. One that kept it but no longer read its
 * `String` pattern would only warn, and one whose step replaced nothing would
 * not even do that: both count as before, which the unit test with a
 * vocabulary lacking CR is there to notice. One that drops the byte before
 * merging itself counts the same with the step.
 */
function dropBeforeMerging(tokenizer: TokenizerJSON): TokenizerJSON {
    const pre = tokenizer.pre_tokenizer;
    const bytes = bytesDroppedBeforeMerging(tokenizer);
    if (!pre || bytes.length === 0) {
        return tokenizer;
    }
    const removals = bytes.map(byte => ({ type: 'Replace', pattern: { String: BYTE_LEVEL_SYMBOLS[byte] }, content: '' }));
    return { ...tokenizer, pre_tokenizer: { type: 'Sequence', pretokenizers: [pre, ...removals] } };
}

// ─────────────────────────────────────────────────────────────────────────────
// tiktoken rank tables (downloaded once, exact)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether this runtime can compile the Kimi pre-tokenizer.
 *
 * The pattern needs the `v` flag for set difference, which arrived in V8 11.6.
 * Every VS Code the extension supports should have it, but `engines` allows
 * 1.105 and the suite runs against much newer builds, so this is checked rather
 * than assumed: on an older host Kimi quietly stays an estimate instead of
 * every count failing.
 */
let setNotation: boolean | undefined;

export function supportsRankTables(): boolean {
    if (setNotation === undefined) {
        try {
            new RegExp(String.raw`[[\p{L}]--[\p{Script=Han}]]`, 'v');
            setNotation = true;
        } catch {
            setNotation = false;
        }
    }
    return setNotation;
}

const rankCache = new Map<string, Encoder>();

export function tiktokenModelEncoder(repo: string, file: TiktokenModelFile): Encoder {
    const cached = rankCache.get(repo);
    if (cached) {
        return cached;
    }

    // Deferred like the others: a workspace that never selects a Kimi model
    // never parses a 2.7 MB rank table.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { kimiCore, countWithCore } = require('./kimi') as typeof import('./kimi');
    const core = kimiCore(repo, file.rankFile);

    const encoder: Encoder = {
        kind: 'tiktokenModel',
        exact: true,
        count: text => countWithCore(core, text),
    };

    rankCache.set(repo, encoder);
    return encoder;
}

/**
 * Free the memory held by a downloaded vocabulary: from 13 MB of heap for
 * Kimi's rank table to about 130 MB for Gemma 3's tokenizer.json, measured.
 */
export function evictDownloadedEncoder(repo: string): void {
    hfCache.delete(repo);
    rankCache.delete(repo);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('./kimi') as typeof import('./kimi')).evictKimiCore(repo);
}

// ─────────────────────────────────────────────────────────────────────────────
// Heuristic (no tokenizer published, or none downloaded yet)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Characters ÷ ratio: for models with no published tokenizer, and for any other
 * until its vocabulary is downloaded.
 *
 * Known limitation, recorded rather than silently carried: `length` counts
 * UTF-16 code units and the measured ratios come from English prose and code, so
 * the further the input is from that, the worse the estimate. A BMP CJK
 * character is one code unit but costs roughly one token, so Chinese and
 * Japanese are under-counted substantially; an emoji is two code units and is
 * counted as if it were two characters of English. Correcting this means
 * re-calibrating every ratio against real corpora per script, which is a
 * measurement exercise, not a code change — so the number stays as it is and
 * keeps its `≈`.
 */
export function heuristicEncoder(charsPerToken: number): Encoder {
    return {
        kind: 'heuristic',
        exact: false,
        count: text => Math.ceil(text.length / charsPerToken),
    };
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolve a spec to the encoder it has without a download.
 *
 * A downloadable spec degrades to its own fallback rather than failing the
 * count: its exact encoder is built by the worker from the vocabulary the
 * host hands it, which owns the download and the on-disk cache, and kept
 * there.
 */
export function resolveEncoder(spec: EncoderSpec): Encoder {
    switch (spec.kind) {
        case 'tiktoken':
            return tiktokenEncoder(spec.encoding);
        case 'heuristic':
            return heuristicEncoder(spec.charsPerToken);
        case 'hf':
        case 'tiktokenModel':
            return heuristicEncoder(spec.fallback.charsPerToken);
    }
}
