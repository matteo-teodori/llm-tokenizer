/**
 * The model registry (December 2026).
 *
 * Every id here was checked against a live first-party source. v1.3.0 shipped
 * ids its providers never used — `grok-4.2` and `grok-4.1-fast` are not xAI's
 * (its are `grok-4.20` and `grok-4-1-fast-*`), and the whole Anthropic block
 * used a `claude-4.7-opus` id format that Anthropic does not use — so ids are
 * no longer written from memory.
 *
 * `contextLimit` is the **usable input** limit, not the advertised window. A
 * token counter exists to answer "does this fit", and GPT-5.6 advertises
 * 1,050,000 while capping input at 922,000; warning at 80% of the larger
 * number would be worse than not warning at all.
 *
 * Anything removed needs an entry in MODEL_ALIASES so existing users are
 * migrated rather than silently reset. A model its provider deprecates stays
 * until the date it shuts down, and goes at the first refresh after it.
 */

import type { PinnedSource } from './encoders';
import type { ModelInfo } from './registry';

// ─────────────────────────────────────────────────────────────────────────────
// Heuristic ratios
//
// Characters per token: for the models whose own tokenizer is unpublished, and
// as the estimate a downloadable model shows until its vocabulary arrives. Each
// constant records where its figure comes from; the bare figures passed to
// `hf()` below are placeholders, explained there.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Claude 4.7 and later, Haiku 5.5 included. Anthropic changed tokenizer with
 * Opus 4.7, and its rule goes by generation: "Claude 4.7 and later models … use
 * a newer tokenizer", while "Claude Sonnet 4.6 and earlier models use the
 * previous tokenizer". The same text comes to about 30% more tokens on the
 * newer one, up to 35% depending on content, which is why this and
 * CLAUDE_LEGACY differ so much. 2.5 is Anthropic's own figure: 1M tokens is
 * "roughly 555k words or 2.5M Unicode characters on the current tokenizer".
 */
const CLAUDE_CURRENT = 2.5;

/**
 * Claude up to and including the 4.6 generation. Anthropic's own figures put
 * it between 3.25 (the newer tokenizer's 2.5 with its typical 30% more tokens)
 * and 3.38 (1M tokens held "about 750k words" before 4.7, against 555k words,
 * or 2.5M characters, now), and 3.3 lies between. 3.4, the figure before
 * 2.1.2, implied a 36% gap: past the 35% Anthropic gives as the most.
 */
const CLAUDE_LEGACY = 3.3;

/**
 * Grok. Uncalibrated: xAI publishes no tokenizer for any current model
 * (`xai-org` on Hugging Face stops at grok-1/grok-2) and the only exact path
 * is their server-side /v1/tokenize-text endpoint.
 */
const GROK = 3.7;

// GPT6_UNMAPPED and the four after it are measured, each on the published
// vocabulary closest to the models it stands in for, with the bundled
// gpt-tokenizer or @huggingface/tokenizers (each Hugging Face count less its
// empty-string baseline, as hfEncoder does). The corpus is this repository's
// own TypeScript, JSON, YAML, .mjs and Markdown at e706b82, test fixtures and
// the lockfile excluded: 51 files and 433,335 UTF-16 units. Each ratio is
// rounded down to one decimal, which puts the corpus total 0.1 to 1.5% high.
// Single files still stray either way: on this corpus 13 to 23 of the 51 come
// out low, the worst by up to a third.

/**
 * The GPT-6 models. Estimated, deliberately, even though every other OpenAI
 * model here is exact.
 *
 * OpenAI's own tokenizer library is the source of truth for which encoding a
 * model uses, and `MODEL_PREFIX_TO_ENCODING` in tiktoken has no `gpt-6` entry —
 * it stops at `gpt-5`, and tiktoken's own lookup raises KeyError for every
 * GPT-6 id — while none of the GPT-6 documentation pages names an encoding.
 * Claiming o200k_base here would be a guess dressed as an exact count, which is
 * the one thing this file exists to prevent.
 *
 * The ratio is measured rather than assumed: o200k_base gives 4.132
 * chars/token on the corpus described above. Move these entries to a
 * `tiktoken` encoder the moment tiktoken ships a gpt-6 mapping.
 */
const GPT6_UNMAPPED = 4.1;

/**
 * Gemini releases that Google's SDK does not yet map to a Gemma vocabulary.
 * Every release it does map uses one, and Gemma 4's measures 3.652 (Gemma 3's
 * 3.655). Also the estimate every downloadable Gemini and Gemma model shows
 * until its vocabulary arrives.
 */
const GEMINI_UNMAPPED = 3.6;

/**
 * Qwen's API models with no open counterpart (4-Max, 3.7 and 3.6-Plus): the
 * open Qwen3.6 vocabulary, which 3.8 and 4 keep, measures 3.803, and Qwen4's
 * own tiktoken table 3.802. Also the estimate every downloadable Qwen model
 * shows until its vocabulary arrives.
 */
const QWEN_CLOSED = 3.8;

/** GLM-5-Turbo: the vocabulary every published GLM-5 model shares measures 4.128. */
const GLM_UNPUBLISHED = 4.1;

/**
 * MiniMax M4, until its weights ship: M3's vocabulary, its published
 * relative, measures 4.114.
 */
const MINIMAX_UNPUBLISHED = 4.1;

/**
 * Only used until Kimi's rank table has been downloaded. A placeholder, like
 * the bare figures passed to `hf()`: the table itself measures 4.155.
 */
const KIMI = 3.6;

// ─────────────────────────────────────────────────────────────────────────────
// Hugging Face tokenizer sources
//
// Meta's Llama repos (meta-llama/), its Muse Spark Open repos and Google's
// Gemma 3 repos are gated (HTTP 401 without an account), so ungated mirrors are
// used. Muse Glimmer's repo and Google's Gemma 4 repos are not gated, which is
// why HF.museGlimmer, HF.gemma4 and HF.gemma4Large point at them directly.
// Every repo below was checked to serve its vocabulary anonymously:
// tokenizer.json, or tiktoken.model for Kimi.
//
// Each is read at the commit its main branch was at on 2026-10-20
// (HF.museSparkOpen: on 2026-10-25; HF.gemma4, HF.gemma4Large and
// HF.mistralLarge4: on 2026-11-12; HF.hy4 and HF.qwen4: on 2026-12-06), and
// checked by hash (see PinnedSource).
// The hashes quoted in the notes below are of the files as published, which
// is how files were compared; `keptSha256` is not.
// ─────────────────────────────────────────────────────────────────────────────

const HF = {
    llama3: {
        repo: 'unsloth/Llama-3.3-70B-Instruct',
        revision: '99cd0d2c829e92a67c844f9144c2509632e5c87f',
        keptSha256: '64ce3fe0bc608dcff769edf7e3ae10397917e34e6999a2f6e7a30435c00aa96f',
    },
    llama4: {
        repo: 'unsloth/Llama-4-Scout-17B-16E-Instruct',
        revision: 'afd8e498c87bda51c7ea8ec68ea2f7c066e6340b',
        keptSha256: '94ae86a218eaf9a716216a3e22460afddf23115a8be3f5ab47385f6f650b2af4',
    },
    gemma3: {
        repo: 'unsloth/gemma-3-4b-it',
        revision: 'bf46152c47f5dd20b896357cb51abc4c03b8ee8c',
        keptSha256: '8ef59ebecae680b6ab1ebc65c3855238032d55dea31d27968a6eacf458144ee9',
    },
    /**
     * Gemma 4's checkpoints no longer share one file. On 30 October and 3
     * November Google took out the merges of each small checkpoint's glitch
     * tokens, those its training hardly saw, each its own: 210 for 12B, 219
     * for E4B, 233 for E2B ("Remediate … glitch tokens in tokenizer.json").
     * The vocabulary and the added tokens are unchanged, so only text that
     * holds one of those tokens counts otherwise: 'AWSJavaScriptSDK' is one
     * token in the old file and three in E4B's.
     *
     * This is E4B's file (sha256 91d9cf86…), and the one Google's SDK counts
     * Gemini 3.1 Pro and Flash-Lite with: it maps both to `gemma4`, which it
     * loads from google/gemma-4-E4B-it at its main branch
     * (googleapis/python-genai, google/genai/_local_tokenizer_loader.py).
     */
    gemma4: {
        repo: 'google/gemma-4-E4B-it',
        revision: '4ecc2ba63bcac23ba4a767fc87025b1450f84c9c',
        keptSha256: '44d47cc526abfbd2ab10cde993bd0a76cf4857c99ef99bc886f3a4b607a293ca',
    },
    /**
     * 31B and 26B-A4B, the Gemma 4 models the Gemini API serves, keep the file
     * all five checkpoints shared before (sha256 cc8d3a0c…), byte for byte.
     */
    gemma4Large: {
        repo: 'google/gemma-4-31B-it',
        revision: '842da3794eaa0b77d5f08bae87a17459d91ff475',
        keptSha256: '4453a86456cdf02b3c8f79091ffda7ca017619ff5da495b9eda12141d5793962',
    },
    /**
     * DeepSeek V4 Pro's vocabulary. The path is the retired V4 Flash's repo,
     * kept so existing downloads stay valid: its tokenizer.json is
     * byte-identical (sha256 8f9f37ca…) to deepseek-ai/DeepSeek-V4-Pro-0813,
     * the snapshot the API serves for deepseek-v4-pro.
     */
    deepseek: {
        repo: 'deepseek-ai/DeepSeek-V4-Flash',
        revision: '60d8d70770c6776ff598c94bb586a859a38244f1',
        keptSha256: '3ad46a8c78edf140516eb696f948ae6e7c3522ec64993b219833145e2e9951d0',
    },
    /**
     * V4.1 Flash keeps V4's vocabulary and merges but repurposes nine of its
     * added-token slots: it gains `<｜System｜>` (one token here, five under V4)
     * and `<｜deepseek_image｜>`, and loses V4's `<｜image｜>`, `<｜image2｜>`
     * and table tokens. So its file differs (sha256 c90dfa01…) and it cannot
     * share V4 Pro's repo.
     *
     * Since 2026-10-17 the API has served the DeepSeek-V4.1-Flash-1017
     * snapshot under `deepseek-flash`. Its repo serves this same file, so the
     * pin still counts it, and keeping the path keeps existing downloads
     * valid.
     */
    deepseek41: {
        repo: 'deepseek-ai/DeepSeek-V4.1-Flash',
        revision: '314113f8a7dadb388215396ba5fbee2c610a04d6',
        keptSha256: 'd61b8c48a04783579ecd50467a4a8eaa511b1d32e596209e18234c02fc0f393c',
    },
    qwen: {
        repo: 'Qwen/Qwen3.6-27B',
        revision: '6a9e13bd6fc8f0983b9b99948120bc37f49c13e9',
        keptSha256: '8fc3b6de02de5a8e21d3867aba335e2d9a3c2263201f55daaed1feab3541bea4',
    },
    /**
     * Qwen 3.8's files differ from 3.6's. The vocabulary and merges are the
     * same; 3.8 adds seven audio and TTS special tokens, which is enough for the
     * files to hash differently (0997f410… against 3.6's 5f9e4d49…), so the 3.6
     * entries keep their own repo. Within 3.8 one download covers the family:
     * Qwen3.8-27B, Qwen3.8-Flash-Next and Qwen3.8-2.4T-A95B serve the same
     * tokenizer.json.
     */
    qwen38: {
        repo: 'Qwen/Qwen3.8-27B',
        revision: '1d4bf0f2ff6012fd82039f2fa52739d0dd7c60c0',
        keptSha256: 'ae50d65939a34a089eaf1e541c15c8a7d866079a5fe9a1d35454e0aa88577753',
    },
    /**
     * Qwen4's own tokenizer reads a tiktoken table at the repo's root, which
     * needs Qwen's Python; the tokenizer.json in tokenizer-compat/ is there
     * "for backward compatibility" (sha256 acfb8b5f…). It has the table's
     * vocabulary and Qwen's split, and no NFC normaliser, as Qwen's own has
     * none: measured against Qwen's tokenizer over this repository's files
     * and 200 edge strings, the ids are the same everywhere except around a
     * literal special-token string, one token here where Qwen's encoder reads
     * message content as text (`<|endoftext|>`, seven). Its vocabulary and
     * merges are Qwen3.8's, but HF.qwen38 normalises to NFC.
     */
    qwen4: {
        repo: 'Qwen/Qwen4-35B-A3B',
        subfolder: 'tokenizer-compat',
        revision: '849378c8db0d4537b7c6731738147378729d8920',
        keptSha256: 'ee146ec809f412fa69faa612fb81e0dcb0d9aa23e4276591ee1b51cce70ded05',
    },
    /**
     * Large 4's open weights, published on 2026-10-29 (sha256 23a44435…). Its
     * split pattern groups digits in threes from the right, by a lookahead:
     * checked against Hugging Face's Rust tokenizers on 117 files and 30
     * strings of digits, scripts and whitespace, the bundled library counts
     * every one alike.
     */
    mistralLarge4: {
        repo: 'mistralai/Mistral-Large-4-1T-A52B',
        revision: 'af26e7869af601441d5cdf75a1272469ddc3d059',
        keptSha256: '5f250790d1267bee988378a7645f4753d2717615f8082964222197517083c6fd',
    },
    mistral: {
        repo: 'mistralai/Mistral-Large-3-675B-Instruct-2512',
        revision: '383ffea2c7d60dfd44ca960e8e691709d4fdb9cd',
        keptSha256: '9950b2af6f163d483c78e421669f0db942e73ae7d978d08c6d113c1b62fd105d',
    },
    /**
     * Medium 3.5 and Small 4 share one tokenizer.json (sha256 2ba5b333…) that
     * is not Large 3's (57757562…). See the Mistral section for why that
     * matters.
     */
    mistralMedium35: {
        repo: 'mistralai/Mistral-Medium-3.5-128B',
        revision: '22b2b868a15677cfa6061277ed2f653d1349a9ab',
        keptSha256: '6cae75a689708819a8c395da8541eb8f3918131291df99474539a3209d32cd9c',
    },
    /**
     * One repo for the whole GLM-5 line. Verified by hash: GLM-5, 5.1, 5.2, 5.3
     * and 5.3-Flash serve a byte-identical tokenizer.json (sha256 19e77364…),
     * and their tokenizer_config.json files differ only in model_max_length,
     * so a single download covers them all, GLM-5.4 too (see the Zhipu
     * section).
     */
    glm: {
        repo: 'zai-org/GLM-5.2',
        revision: 'cf457fa734ab149ffef225f80893eb38c6ff5cdc',
        keptSha256: 'f73933d2e4b633ce5a75f049a68b339790c52b966025e895aae0a0eda67d5cda',
    },
    minimax: {
        repo: 'MiniMaxAI/MiniMax-M3',
        revision: 'f0e1c1e04d40177e4673a22097036854f536e9c0',
        keptSha256: '344bf7982f214f550119e613df190e03f9fc992b2c81c9782648b837386f637e',
    },
    /**
     * V2.6 is published as -RL and -MOPD checkpoints of Pro and Flash, and all
     * four serve a byte-identical tokenizer.json (sha256 ff15eb92…), so one
     * download covers both V2.6 models.
     */
    mimo26: {
        repo: 'XiaomiMiMo/MiMo-V2.6-Pro-RL',
        revision: 'b61f21852680ee02a29e946e18cf8697f4844061',
        keptSha256: 'dfcb73957bcaa76926f674d9d5cf7e5b2b5765bd005684e45d24d5031fc3ae22',
    },
    hunyuan: {
        repo: 'tencent/Hy3',
        revision: 'a960ebc3da325ba167f069f76c41eb62c9280d22',
        keptSha256: '813f61e338a0d897442fa2c408a08cde88c2d4fd5066f56fcf82cc60085f23ec',
    },
    /**
     * Hy4 and Hy4 flash serve a byte-identical tokenizer.json (sha256
     * 2e3f3d22…), so one download covers both. It is not Hy4 preview's
     * (ff67615d…): the vocabulary and merges are the same, but 21 of the 832
     * added tokens are given other uses, the image and video tokens among them.
     */
    hy4: {
        repo: 'tencent/Hy4',
        revision: 'd5189e504c89ca3bcf58a2d1b58e5a9f2ecdbe3d',
        keptSha256: '1642736ad2a0c86fd95290191fc4122786ca37798c88acec47b952c6018e58bc',
    },
    /**
     * The Llama placeholder suits Meta's open-weight models: on the corpus
     * above Muse Glimmer measures 4.155 chars/token, as Muse Spark Open does,
     * and Llama 3.3 4.137.
     */
    museGlimmer: {
        repo: 'meta-models/Muse-Glimmer-30B',
        revision: 'a4e59da52a7bc87ae7251dd5545c0dd437c44b68',
        keptSha256: 'ab880a16a72b1c8941d6438044d40d435b0241bbee110c0534d9394464b421b1',
    },
    /**
     * Meta's own repo, meta-models/Muse-Spark-Open-816B-A42B, is gated
     * (manual approval). unsloth's BF16 and NVFP4 mirrors, Intel's INT4 and
     * AMD's MXFP4 serve one byte-identical tokenizer.json (sha256 ac2f41ef…),
     * and mlx-community's is the same JSON laid out differently. It is not
     * Muse Glimmer's file (c9dbee66…): the vocabulary and merges are the same,
     * but it has 1,818 added tokens to Glimmer's 2,048 and adds no
     * beginning-of-sequence token, so it cannot share Glimmer's repo.
     */
    museSparkOpen: {
        repo: 'unsloth/Muse-Spark-Open-816B-A42B',
        revision: '49cade7b0c6ed297f0434229ac67eea5f9ae1220',
        keptSha256: '6a7e6338e04d9da061f470c0c27f7d9f79e83e09a550a67b734bbb371cb4069c',
    },
    /**
     * Moonshot publishes `tiktoken.model` rather than a `tokenizer.json`.
     *
     * One repo serves the whole family: the rank file is byte-identical across
     * K3, K3.1 Pro (published on 2026-11-02), K2.7-Code, K2.6 and K2.5
     * (verified by hash), so pointing them all at one repo means a single
     * download covers every Kimi model.
     */
    kimi: {
        repo: 'moonshotai/Kimi-K3',
        revision: 'f831ab66814297da540d832a5235f8e904f29d06',
        keptSha256: 'b6c497a7469b33ced9c38afb1ad6e47f03f5e5dc05f15930799210ec050c5103',
    },
} as const satisfies Record<string, PinnedSource>;

/** A `tiktokenModel` encoder with the estimate used until it is downloaded. */
function rankTable(source: PinnedSource, charsPerToken: number): ModelInfo['encoder'] {
    return { kind: 'tiktokenModel', ...source, fallback: { kind: 'heuristic', charsPerToken } };
}

/**
 * An `hf` encoder with the estimate shown until the download completes.
 *
 * Where that estimate is a bare figure, it is a placeholder rather than a
 * calibration. Each sits below what its family's vocabulary measures on the
 * corpus above (Llama 3.3 4.137, Llama 4, Muse Glimmer and Muse Spark Open
 * 4.155, DeepSeek 3.931, Mistral Large 4 4.049, Tekken 3.855, GLM-5 4.128,
 * MiniMax 4.114, MiMo 4.058, Hy 3.950 and 3.993), so a count shown before the
 * download leans high.
 */
function hf(source: PinnedSource, charsPerToken: number): ModelInfo['encoder'] {
    return { kind: 'hf', ...source, fallback: { kind: 'heuristic', charsPerToken } };
}

/**
 * The model a user gets before they choose one.
 *
 * Deliberately not `MODELS[0]`: the registry is ordered roughly newest-first,
 * and the newest OpenAI models are the GPT-6 family, which has no published
 * tokenizer yet. A token counter's default should be one it can
 * count *exactly*, so this is the newest exact model instead. It is also the value `scripts/sync-manifest.mjs`
 * writes into the settings dropdown, so the manifest and the code cannot drift.
 */
export const DEFAULT_MODEL_ID = 'gpt-5.6-sol';

export const MODELS: ModelInfo[] = [
    // ─────────────────────────────────────────────────────────────────────────
    // OpenAI — exact, offline. tiktoken is OpenAI's own tokenizer.
    // ─────────────────────────────────────────────────────────────────────────
    // The GPT-6 models are the OpenAI entries that are *not* exact — see
    // GPT6_UNMAPPED. GPT-6.2 came out on 2026-11-17 as Sol and Astra; its
    // healthcare and law variants are left out, as GPT-6 Rosalind was.
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-6-astra', label: 'GPT-6 Astra', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'heuristic', charsPerToken: GPT6_UNMAPPED } },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    // GPT-5.5, 5.4, 5.2 and 5.1 publish only a window (1,050,000 or 400,000) and
    // a 128,000 max output — no separate input cap. Every OpenAI model that does
    // publish one sets it to exactly window minus max output (922,000 for
    // GPT-5.6 and GPT-6, 272,000 for GPT-5, GPT-5.3 Codex and GPT-5.4 mini), so
    // these four carry that derived figure rather than the larger window: a
    // "does it fit" warning should err early, not late.
    { id: 'gpt-5.5', label: 'GPT-5.5', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.4', label: 'GPT-5.4', provider: 'OpenAI', contextLimit: 922_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', provider: 'OpenAI', contextLimit: 272_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', provider: 'OpenAI', contextLimit: 272_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.2', label: 'GPT-5.2', provider: 'OpenAI', contextLimit: 272_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-5.1', label: 'GPT-5.1', provider: 'OpenAI', contextLimit: 272_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    // Deprecated, and still served until (api/docs/deprecations, read
    // 2026-12-06): gpt-5 and o3 2026-12-11 (OpenAI's replacement is
    // gpt-6.2-sol), gpt-4o, gpt-4o-mini and gpt-4.1 2027-01-14 (gpt-6-luna),
    // gpt-5.1 and gpt-5.3-codex 2027-04-01 (gpt-6.2-sol; it named gpt-6-sol on
    // 2026-11-12, and gpt-5.6-sol for gpt-5 and o3). Each stays until then,
    // and goes, with an alias to its replacement, at the first refresh after
    // its date, every alias that names it re-pointed: `o3-pro` names o3, and
    // OpenAI names gpt-6.2-sol for both. The models OpenAI shut down on
    // 2026-10-23, o4-mini, GPT-4 Turbo and GPT-3.5 Turbo among them, alias to
    // the substitutes it named then.
    //
    // gpt-4.1, gpt-4o, gpt-4o-mini and o3 publish no input cap either, yet keep
    // their whole window. The rule above carries the caps OpenAI publishes for
    // some GPT-5 and GPT-6 models over to their siblings; these four are an
    // older generation that never had one, and the rule would put o3 at
    // 100,000, half its window, flagging prompts that leave ample room for the
    // answer. All four are gone by 2027-01-14.
    { id: 'gpt-5', label: 'GPT-5', provider: 'OpenAI', contextLimit: 272_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-4.1', label: 'GPT-4.1', provider: 'OpenAI', contextLimit: 1_047_576, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-4o', label: 'GPT-4o', provider: 'OpenAI', contextLimit: 128_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-4o-mini', label: 'GPT-4o mini', provider: 'OpenAI', contextLimit: 128_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'o3', label: 'o3', provider: 'OpenAI', contextLimit: 200_000, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    // The open-weight models use the Harmony response format, and tiktoken
    // gives them o200k_harmony: o200k_base's split pattern and ranks with
    // Harmony's special tokens added. Special tokens are counted as text here
    // (see ENCODE_LITERALLY in encoders.ts), so the two count any text alike,
    // and these use o200k_base rather than ship its tables a second time.
    { id: 'gpt-oss-120b', label: 'gpt-oss-120b', provider: 'OpenAI', contextLimit: 131_072, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },
    { id: 'gpt-oss-20b', label: 'gpt-oss-20b', provider: 'OpenAI', contextLimit: 131_072, encoder: { kind: 'tiktoken', encoding: 'o200k_base' } },

    // ─────────────────────────────────────────────────────────────────────────
    // Anthropic — estimated. Anthropic has published no tokenizer since Claude
    // 3: its archived @anthropic-ai/tokenizer package says that "as of the
    // Claude 3 models, this algorithm is no longer accurate". Its own guidance,
    // in the claude-api skill it publishes
    // (github.com/anthropics/skills, skills/claude-api/shared/token-counting.md),
    // is not to use tiktoken, which "undercounts Claude tokens by ~15-20% on
    // typical text, and by much more on code or non-English input". The only
    // exact route is their /v1/messages/count_tokens endpoint, which needs an
    // API key.
    // ─────────────────────────────────────────────────────────────────────────
    // Fable 5.2 has "the same tokenizer as Opus 4.8" (the Claude API's models
    // reference, read 2026-11-12). Haiku 5.5 moved to the current tokenizer —
    // Anthropic's model page says the same text counts ~30% more than on Haiku
    // 4.5 — so it shares CLAUDE_CURRENT with the 4.7-and-later models rather
    // than Haiku 4.5's ratio.
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-opus-5', label: 'Claude Opus 5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-fable-5', label: 'Claude Fable 5', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', provider: 'Anthropic', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_CURRENT } },
    // On the API both run with 1M by default ("For every model with a
    // 1M-token context window, 1M is the default", build-with-claude/
    // context-windows). Claude Code differs: "Opus 4.6 and Sonnet 4.6 reach 1M
    // only through their [1m] variant", and without it "compact at the 200K
    // boundary" (code.claude.com/docs/en/model-config). Every other model here
    // has one window in Claude Code: "No effect when opus already resolves to
    // Opus 4.7 or later with its native 1M window". Both read 2026-10-10.
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', provider: 'Anthropic', contextLimit: 1_000_000, claudeCodeBaseContext: 200_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_LEGACY } },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', provider: 'Anthropic', contextLimit: 1_000_000, claudeCodeBaseContext: 200_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_LEGACY } },
    // Deprecated: Anthropic retires it on 2027-01-22 and suggests
    // claude-opus-5-5 in its place (the Claude API's models reference, read
    // 2026-12-06). It stays until then, and goes, aliased there, after.
    { id: 'claude-opus-4-5', label: 'Claude Opus 4.5', provider: 'Anthropic', contextLimit: 200_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_LEGACY } },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', provider: 'Anthropic', contextLimit: 200_000, encoder: { kind: 'heuristic', charsPerToken: CLAUDE_LEGACY } },

    // ─────────────────────────────────────────────────────────────────────────
    // Google — exact where Google's own SDK maps the model to a Gemma
    // vocabulary, estimated otherwise. Text only: the local tokenizer cannot
    // account for image or audio input.
    // ─────────────────────────────────────────────────────────────────────────
    // gemini-3.5-flash and gemini-3.7-flash are not shut down, but Google
    // routes their requests to gemini-3.6-flash and gemini-3.8-flash, so they
    // are aliased to those below, as 2.5 Pro and 2.5 Flash are to 3.8 Flash and
    // 3.5 Flash-Lite, where Google has routed them since 2026-12-01. Gemini 4
    // Argon, deprecated on 2026-12-01, is routed to 4 Carbon from 2026-12-15,
    // and 3.1 Flash-Lite shuts down on 2027-05-07
    // (aistudio.google.com/docs/deprecations, read 2026-12-06): each stays
    // until then, and goes, aliased to its replacement, at the first refresh
    // after. Gemini 4's windows are input and output together, with no
    // separate input cap (aistudio.google.com/docs/models), and the SDK maps
    // none of them to a vocabulary. These are the Gemini API's dates: Google
    // Cloud retires some sooner (3.6 Flash on 2026-11-19).
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', provider: 'Google', contextLimit: 1_048_576, encoder: { kind: 'heuristic', charsPerToken: GEMINI_UNMAPPED } },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (preview)', provider: 'Google', contextLimit: 1_048_576, encoder: hf(HF.gemma4, GEMINI_UNMAPPED) },
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', provider: 'Google', contextLimit: 1_048_576, encoder: hf(HF.gemma4, GEMINI_UNMAPPED) },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (preview)', provider: 'Google', contextLimit: 1_048_576, encoder: hf(HF.gemma3, GEMINI_UNMAPPED) },
    { id: 'gemma-4-31b-it', label: 'Gemma 4 31B Instruct', provider: 'Google', contextLimit: 262_144, encoder: hf(HF.gemma4Large, GEMINI_UNMAPPED) },
    // Served by the Gemini API alongside 31B since 2026-04-02, with 31B's
    // tokenizer.json byte for byte (see HF.gemma4Large).
    { id: 'gemma-4-26b-a4b-it', label: 'Gemma 4 26B A4B Instruct', provider: 'Google', contextLimit: 262_144, encoder: hf(HF.gemma4Large, GEMINI_UNMAPPED) },
    { id: 'gemma-4-e4b-it', label: 'Gemma 4 E4B Instruct', provider: 'Google', contextLimit: 131_072, encoder: hf(HF.gemma4, GEMINI_UNMAPPED) },

    // ─────────────────────────────────────────────────────────────────────────
    // xAI — estimated. No public tokenizer exists for any current Grok model.
    // Note grok-4.7, 4.6 and 4.5 have a *smaller* window than the older 4.3.
    // ─────────────────────────────────────────────────────────────────────────
    { id: 'grok-4.7', label: 'Grok 4.7', provider: 'xAI', contextLimit: 500_000, encoder: { kind: 'heuristic', charsPerToken: GROK } },
    { id: 'grok-4.6', label: 'Grok 4.6', provider: 'xAI', contextLimit: 500_000, encoder: { kind: 'heuristic', charsPerToken: GROK } },
    { id: 'grok-4.5', label: 'Grok 4.5', provider: 'xAI', contextLimit: 500_000, encoder: { kind: 'heuristic', charsPerToken: GROK } },
    { id: 'grok-4.3', label: 'Grok 4.3', provider: 'xAI', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: GROK } },
    { id: 'grok-4.20', label: 'Grok 4.20', provider: 'xAI', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: GROK } },

    // ─────────────────────────────────────────────────────────────────────────
    // DeepSeek — exact. Reasoning is a mode of the model, not a separate one, so
    // the old R1/V3 entries are gone. V4.1 Flash replaced V4 Flash on
    // 2026-09-10 under the id `deepseek-flash`; the old id is only routed to it.
    // DeepSeek's API reference gives both models a context_window of 1048576,
    // input and output together, with no separate input cap.
    // ─────────────────────────────────────────────────────────────────────────
    { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', provider: 'DeepSeek', contextLimit: 1_048_576, encoder: hf(HF.deepseek41, 3.3) },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', provider: 'DeepSeek', contextLimit: 1_048_576, encoder: hf(HF.deepseek, 3.3) },

    // ─────────────────────────────────────────────────────────────────────────
    // Meta — exact. Llama 3+ uses a tiktoken-style BPE, which is why the old
    // cl100k proxy happened to be accurate here (measured: +0.2%).
    // ─────────────────────────────────────────────────────────────────────────
    // Meta's hosted models (Muse Spark 1.1 to 1.3, Muse Ember, and the Muse
    // Wonder preview) publish no tokenizer, and Meta's token-counting guide
    // says to count through its API since "Tokenizers differ per model", so
    // they are deliberately absent. Muse Spark Open, released on 2026-10-15, is Muse
    // Spark's open weights with "additional safety post-training": no Meta API
    // serves it, and nothing says the hosted versions share its file, so it
    // does not stand in for them. It and Muse Glimmer count exactly.
    { id: 'muse-spark-open-816b-a42b', label: 'Muse Spark Open 816B-A42B', provider: 'Meta', contextLimit: 1_048_576, encoder: hf(HF.museSparkOpen, 3.8) },
    { id: 'muse-glimmer-30b', label: 'Muse Glimmer 30B', provider: 'Meta', contextLimit: 131_072, encoder: hf(HF.museGlimmer, 3.8) },
    { id: 'llama-4-scout', label: 'Llama 4 Scout', provider: 'Meta', contextLimit: 10_485_760, encoder: hf(HF.llama4, 3.8) },
    { id: 'llama-4-maverick', label: 'Llama 4 Maverick', provider: 'Meta', contextLimit: 1_048_576, encoder: hf(HF.llama4, 3.8) },
    { id: 'llama-3.3-70b', label: 'Llama 3.3 70B Instruct', provider: 'Meta', contextLimit: 131_072, encoder: hf(HF.llama3, 3.8) },
    { id: 'llama-3.1-8b', label: 'Llama 3.1 8B Instruct', provider: 'Meta', contextLimit: 131_072, encoder: hf(HF.llama3, 3.8) },

    // ─────────────────────────────────────────────────────────────────────────
    // Mistral — exact. Tekken is denser than cl100k on code: the old cl100k
    // proxy undercounted the TypeScript in the ratio corpus by 7.5%, and one
    // file by 21%.
    // ─────────────────────────────────────────────────────────────────────────
    // The ids are the strings Mistral's API actually accepts, which are not the
    // marketing names: Large 3 predates the major-minor convention and kept a
    // date suffix, Medium 3.5 and Large 4 use the hyphenated major-minor form
    // (never a dot), and Small 4 is date-suffixed too. "256k" on the docs means
    // 262,144 — the model cards serve with `--max-model-len 262144` — not
    // 256,000, and Large 4's "1M" is 1,048,576, its own config's
    // max_position_embeddings.
    //
    // Large 4 left preview on 2026-11-05, its open weights out since 10-29,
    // and counts with its own file. Large 3 and Medium 3.5 were deprecated on
    // 2026-10-31 and retire on 2027-04-30, Large 4 the replacement Mistral
    // names for both (docs.mistral.ai/models, read 2026-11-12): they stay until
    // then.
    //
    // Large 3 has its own file; Medium 3.5 and Small 4 share another. The two
    // vocabularies differ only in reserved slots 36 and 37, so ordinary text
    // encodes identically, but those slots are control strings: measured,
    // `[MODEL_SETTINGS]` is 1 token under Medium 3.5's own file and 6 under
    // Large 3's. Large 3's tokenizer also prepends a BOS token, which
    // `hfEncoder` already measures and subtracts.
    { id: 'mistral-large-4-0', label: 'Mistral Large 4', provider: 'Mistral', contextLimit: 1_048_576, encoder: hf(HF.mistralLarge4, 3.0) },
    { id: 'mistral-large-2512', label: 'Mistral Large 3', provider: 'Mistral', contextLimit: 262_144, encoder: hf(HF.mistral, 3.0) },
    { id: 'mistral-medium-3-5', label: 'Mistral Medium 3.5', provider: 'Mistral', contextLimit: 262_144, encoder: hf(HF.mistralMedium35, 3.0) },
    { id: 'mistral-small-2603', label: 'Mistral Small 4', provider: 'Mistral', contextLimit: 262_144, encoder: hf(HF.mistralMedium35, 3.0) },

    // ─────────────────────────────────────────────────────────────────────────
    // Alibaba Qwen — exact for the open-weight models and for the two API models
    // Qwen's own model cards call "the official version based on" an open
    // checkpoint (Qwen3.8-Max on 2.4T-A95B, Qwen3.8-Flash on Flash-Next, both
    // sharing HF.qwen38). The 3.7 and 3.6 API models have no open counterpart,
    // and of Qwen4-Max Qwen says only that the open Qwen4 series "shares the
    // architecture and training techniques": they are estimated, with a ratio
    // measured on the open vocabulary.
    // ─────────────────────────────────────────────────────────────────────────
    // Model Studio publishes "Context Window" and "Max Input Length" as separate
    // fields, and these are the latter: 991,808 rather than the advertised
    // 1,000,000, and 260,096 rather than 262,144. The registry records what a
    // prompt may actually contain. (The open-weight 3.8 checkpoints are 256K
    // natively — max_position_embeddings 262144 — and their model cards
    // document the extension to 1M that Alibaba serves.) For qwen4-35b-a3b
    // every page prints "991K", as QwenCloud prints Qwen4-Max's and Qwen3.8
    // 27B's documented 991,808, out of the same 1,000,000 window.
    // qwen4-max-preview, retired on 2026-11-25 and routed to qwen4-max, was
    // never listed here.
    { id: 'qwen4-max', label: 'Qwen4-Max', provider: 'Alibaba', contextLimit: 991_808, encoder: { kind: 'heuristic', charsPerToken: QWEN_CLOSED } },
    { id: 'qwen4-35b-a3b', label: 'Qwen4 35B-A3B', provider: 'Alibaba', contextLimit: 991_808, encoder: hf(HF.qwen4, QWEN_CLOSED) },
    { id: 'qwen3.8-max', label: 'Qwen3.8-Max', provider: 'Alibaba', contextLimit: 991_808, encoder: hf(HF.qwen38, QWEN_CLOSED) },
    { id: 'qwen3.8-flash', label: 'Qwen3.8-Flash', provider: 'Alibaba', contextLimit: 991_808, encoder: hf(HF.qwen38, QWEN_CLOSED) },
    { id: 'qwen3.8-2.4t-a95b', label: 'Qwen3.8 2.4T-A95B', provider: 'Alibaba', contextLimit: 991_808, encoder: hf(HF.qwen38, QWEN_CLOSED) },
    { id: 'qwen3.8-27b', label: 'Qwen3.8 27B', provider: 'Alibaba', contextLimit: 991_808, encoder: hf(HF.qwen38, QWEN_CLOSED) },
    { id: 'qwen3.7-max', label: 'Qwen3.7-Max', provider: 'Alibaba', contextLimit: 991_808, encoder: { kind: 'heuristic', charsPerToken: QWEN_CLOSED } },
    { id: 'qwen3.7-plus', label: 'Qwen3.7-Plus', provider: 'Alibaba', contextLimit: 991_808, encoder: { kind: 'heuristic', charsPerToken: QWEN_CLOSED } },
    { id: 'qwen3.7-flash', label: 'Qwen3.7-Flash', provider: 'Alibaba', contextLimit: 991_808, encoder: { kind: 'heuristic', charsPerToken: QWEN_CLOSED } },
    { id: 'qwen3.6-plus', label: 'Qwen3.6-Plus', provider: 'Alibaba', contextLimit: 991_808, encoder: { kind: 'heuristic', charsPerToken: QWEN_CLOSED } },
    { id: 'qwen3.6-27b', label: 'Qwen3.6 27B', provider: 'Alibaba', contextLimit: 260_096, encoder: hf(HF.qwen, QWEN_CLOSED) },
    { id: 'qwen3.6-35b-a3b', label: 'Qwen3.6 35B-A3B', provider: 'Alibaba', contextLimit: 260_096, encoder: hf(HF.qwen, QWEN_CLOSED) },

    // ─────────────────────────────────────────────────────────────────────────
    // Zhipu GLM — exact, except GLM-5-Turbo.
    // ─────────────────────────────────────────────────────────────────────────
    // Z.ai publishes a single "Context Window" per model and no separate input
    // cap, so these are the advertised windows — the same basis as glm-5.2.
    //
    // GLM-5.4 (API from 2026-12-02) publishes no weights, but Zhipu says
    // first-hand what it is built from: "we adapted an already pre-trained base
    // model into a Loop Transformer through continued training", and "GLM-5.4
    // loops 28 layers of the GLM-5 base model for two iterations"
    // (docs.z.ai/guides/llm/glm-5.4, read 2026-12-06). So it counts with the
    // GLM-5 vocabulary, and its "1M", with "text parameters ... consistent
    // with GLM-5.3", is GLM-5.3's window.
    //
    // GLM-5.3-FlashX is GLM-5.3-Flash served faster: Zhipu documents both under
    // one model code line, "text parameters consistent with GLM-5.3", so it
    // takes Flash's vocabulary and window. GLM-5-Turbo is the reverse case:
    // Zhipu calls it separately optimised from the training phase, names no
    // shared base, and publishes no tokenizer to hash, so it is estimated with
    // the GLM-5 vocabulary's measured ratio, GLM_UNPUBLISHED. Every published
    // GLM-5 file is byte-identical, so a shared vocabulary is likely, but
    // likely is not exact. Zhipu's /paas/v4/tokenizer endpoint accepts it, so
    // with an API key the ratio could be checked against the model itself.
    { id: 'glm-5.4', label: 'GLM-5.4', provider: 'Zhipu', contextLimit: 1_048_576, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5.3', label: 'GLM-5.3', provider: 'Zhipu', contextLimit: 1_048_576, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', provider: 'Zhipu', contextLimit: 1_048_576, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5.3-flashx', label: 'GLM-5.3-FlashX', provider: 'Zhipu', contextLimit: 1_048_576, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5.2', label: 'GLM-5.2', provider: 'Zhipu', contextLimit: 1_048_576, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5.1', label: 'GLM-5.1', provider: 'Zhipu', contextLimit: 200_000, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5', label: 'GLM-5', provider: 'Zhipu', contextLimit: 200_000, encoder: hf(HF.glm, 3.6) },
    { id: 'glm-5-turbo', label: 'GLM-5-Turbo', provider: 'Zhipu', contextLimit: 200_000, encoder: { kind: 'heuristic', charsPerToken: GLM_UNPUBLISHED } },

    // ─────────────────────────────────────────────────────────────────────────
    // MiniMax — exact, except M4 until its weights ship.
    // ─────────────────────────────────────────────────────────────────────────
    // The ids are mixed case because MiniMax's API documents only that form —
    // its OpenAPI enum, its list-models example and every `model=` in its docs
    // say `MiniMax-M3`. Lowercase appears only in a tool-call parser flag, a
    // container name and URLs, never as a model value. The lowercase ids this
    // registry used since 1.0 alias forward.
    //
    // M3.1 Flash left preview on 2026-10-19 as an open-weight model, and
    // MiniMax serves requests for the retired `MiniMax-M3.1-Flash-Preview` with
    // it. Its tokenizer.json is M3's byte for byte (sha256 bb1f1626…), so it
    // shares HF.minimax.
    //
    // M2.7, M2.5, M2.1 and M2 are retired: M2.7 and M2.5 closed to new users
    // on 2026-10-19, when MiniMax began routing its plans' requests for them
    // to M3.1 Flash, and retired on 2026-11-18 (platform.minimax.io/docs/faq/
    // models, read 2026-11-27), so they are aliased there.
    //
    // M4 came out on 2026-12-03, "open-weight" by MiniMax's own account, but
    // no weights are out yet: huggingface.co/MiniMaxAI has no M4 repo
    // (2026-12-06). It is estimated with M3's measured ratio,
    // MINIMAX_UNPUBLISHED, until they ship.
    { id: 'MiniMax-M4', label: 'MiniMax M4', provider: 'MiniMax', contextLimit: 1_000_000, encoder: { kind: 'heuristic', charsPerToken: MINIMAX_UNPUBLISHED } },
    { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash', provider: 'MiniMax', contextLimit: 1_000_000, encoder: hf(HF.minimax, 3.6) },
    { id: 'MiniMax-M3', label: 'MiniMax M3', provider: 'MiniMax', contextLimit: 1_000_000, encoder: hf(HF.minimax, 3.6) },

    // ─────────────────────────────────────────────────────────────────────────
    // Moonshot Kimi — exact. Moonshot publishes a tiktoken rank table rather
    // than a tokenizer.json, which is why these were estimated until 2.1.
    // ─────────────────────────────────────────────────────────────────────────
    // Moonshot closed the K2 series to new users on 2026-10-31 and plans to
    // retire it by the end of December 2026 (platform.kimi.ai/docs/pricing/
    // chat): it stays until then, and goes at the first refresh after, aliased
    // to K3.1 Pro, which Moonshot's notice links the migration to (its FAQ
    // also tells how to switch to K3, which counts the same).
    { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', provider: 'Moonshot', contextLimit: 1_048_576, encoder: rankTable(HF.kimi, KIMI) },
    { id: 'kimi-k3', label: 'Kimi K3', provider: 'Moonshot', contextLimit: 1_048_576, encoder: rankTable(HF.kimi, KIMI) },
    { id: 'kimi-k2.7-code', label: 'Kimi K2.7 Code', provider: 'Moonshot', contextLimit: 262_144, encoder: rankTable(HF.kimi, KIMI) },
    { id: 'kimi-k2.6', label: 'Kimi K2.6', provider: 'Moonshot', contextLimit: 262_144, encoder: rankTable(HF.kimi, KIMI) },

    // ─────────────────────────────────────────────────────────────────────────
    // Xiaomi MiMo / Tencent Hy — exact.
    // ─────────────────────────────────────────────────────────────────────────
    // Xiaomi routed mimo-v2.5-pro to mimo-v2.6-pro, and mimo-v2.5 to
    // mimo-v2.6-flash, from 2026-10-14, and retired both names on 2026-10-21
    // (mimo.mi.com/docs/updates/deprecate), so both are aliased below. The V2
    // series went offline on 2026-06-30.
    { id: 'mimo-v2.6-pro', label: 'MiMo V2.6 Pro', provider: 'Xiaomi', contextLimit: 1_048_576, encoder: hf(HF.mimo26, 3.6) },
    { id: 'mimo-v2.6-flash', label: 'MiMo V2.6 Flash', provider: 'Xiaomi', contextLimit: 1_048_576, encoder: hf(HF.mimo26, 3.6) },

    // `hunyuan-hy3` was never a Tencent id — it appears on none of their model
    // tables, on either the international or the China site. The real ids are
    // `hy4`, `hy4-flash` and `hy3`, and Tencent publishes a "Maximum Input
    // (Tokens)" column separately from the context window: 960k for both Hy4
    // models and 192k for Hy3, where k is 1024 (the China docs write Hy4's
    // window as "1024k", and 960k + 64k of output closes exactly to it).
    // "Hy4 flash" is Tencent's own spelling, on both sites.
    //
    // Hy4 left preview on 2026-11-04 with image understanding added. Tencent
    // took hy4-preview offline on 2026-12-07 and switched its requests to hy4
    // (cloud.tencent.com/announce/detail/2559), so it is aliased there. Hy3
    // goes offline on 2026-12-30, Beijing time, its calls switched to Hy4
    // flash: it stays until then, and goes, aliased there, at the first
    // refresh after.
    { id: 'hy4', label: 'Hy4', provider: 'Tencent', contextLimit: 983_040, encoder: hf(HF.hy4, 3.6) },
    { id: 'hy4-flash', label: 'Hy4 flash', provider: 'Tencent', contextLimit: 983_040, encoder: hf(HF.hy4, 3.6) },
    { id: 'hy3', label: 'Hy3', provider: 'Tencent', contextLimit: 196_608, encoder: hf(HF.hunyuan, 3.6) },
];

/**
 * Ids the registry does not list, mapped to the nearest model it does: old ids
 * from v1.x and from later refreshes, and providers' own aliases of listed
 * models (`mistral-small-latest`, `mistral-large-4`, `gpt-5.6`).
 *
 * Most of the old ids no longer exist: some were renamed (the whole Anthropic
 * block, the MiniMax case), some were retired by their provider, and some
 * never existed at all. Where a provider names the model that replaces one it
 * retired, or routes the old id's requests to it, the alias points at that
 * model, even when another listed model shares the retired one's vocabulary:
 * the count is for the model the user calls next. A few are still served but
 * were curated out as an older generation or a superseded variant:
 * gemini-2.5-flash-lite, the GLM-4 models, and OpenAI's o3-pro ahead of its
 * shutdown. A saved choice is migrated on first run rather than silently reset
 * to the default, with a one-time notice unless only the case changed.
 * `findModel` follows a single hop, so when a target is itself retired, every
 * alias pointing at it is re-pointed in the same change.
 */
export const MODEL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
    // Anthropic: v1.3.0 invented a `claude-<major>.<minor>-<tier>` format.
    'claude-4.7-opus': 'claude-opus-4-7',
    'claude-4.6-opus': 'claude-opus-4-6',
    'claude-4.6-sonnet': 'claude-sonnet-4-6',
    'claude-4.5-opus': 'claude-opus-4-5',
    'claude-4.5-sonnet': 'claude-sonnet-5-5',
    'claude-4.5-haiku': 'claude-haiku-4-5',
    // Retired Claude models, each to the model Anthropic suggests in its place,
    // the newest of its line (the Claude API's models reference, read
    // 2026-11-12; Sonnet 4.5, retired on 2026-11-30, read 2026-12-06).
    'claude-sonnet-4-5': 'claude-sonnet-5-5',
    'claude-3.7-sonnet': 'claude-sonnet-5-5',
    'claude-3.5-sonnet': 'claude-sonnet-5-5',
    'claude-3-opus': 'claude-opus-5-5',
    'claude-3-haiku': 'claude-haiku-5-5',

    // OpenAI: shut down on 2026-10-23, each to the substitute OpenAI's
    // deprecations page names for it. o3-pro is served until 2026-12-11, and
    // goes to o3 until then.
    'gpt-4': 'gpt-5.6-sol',
    'gpt-4-turbo': 'gpt-5.6-sol',
    'gpt-3.5-turbo': 'gpt-5.6-terra',
    o1: 'gpt-5.6-sol',
    'o3-mini': 'gpt-5.6-sol',
    'o4-mini': 'gpt-5.6-terra',
    'o3-pro': 'o3',
    // OpenAI's own: "The `gpt-5.6` alias routes requests to GPT-5.6 Sol."
    'gpt-5.6': 'gpt-5.6-sol',

    // Google: v1.3.0 dropped the `-preview` suffix, so the ids 404'd.
    'gemini-3.1-pro': 'gemini-3.1-pro-preview',
    'gemini-3-flash': 'gemini-3-flash-preview',
    'gemini-3-pro': 'gemini-3.1-pro-preview',
    'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite',
    // Routed by Google to their successors, which count as estimates.
    'gemini-3.5-flash': 'gemini-3.6-flash',
    'gemini-3.7-flash': 'gemini-3.8-flash',
    'gemini-2.5-pro': 'gemini-3.8-flash',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    // Shut down. Google names gemini-3.6-flash in 2.0 Flash's place. Its
    // deprecation page no longer lists 1.5 Pro, which goes where the 2.5 Pro
    // it was aliased to goes, so that a choice migrated before goes there too.
    'gemini-2.0-flash': 'gemini-3.6-flash',
    'gemini-1.5-pro': 'gemini-3.8-flash',

    // xAI: grok-4.2 is no xAI id, and was taken for grok-4.20. grok-4-fast
    // and grok-4-1-fast are, and grok-4.1-fast is v1.3.0's spelling of the
    // latter: xAI retired both families on 2026-05-15 and serves their
    // requests with grok-4.3, as it does grok-3's
    // (docs.grok.com/developers/migration/may-15-retirement). It served
    // grok-code-fast-1's with grok-build-0.1, which reached its end of life
    // on 2026-11-19 with no replacement named: both go to Grok 4.7, the model
    // xAI's models page gives "for everything else, including code".
    'grok-4.2': 'grok-4.20',
    'grok-4-fast': 'grok-4.3',
    'grok-4-1-fast': 'grok-4.3',
    'grok-4.1-fast': 'grok-4.3',
    'grok-3': 'grok-4.3',
    'grok-build-0.1': 'grok-4.7',
    'grok-code-fast-1': 'grok-4.7',

    // DeepSeek: reasoning folded into V4, and V4 Flash retired in favour of
    // V4.1 Flash on 2026-09-10 (DeepSeek routes the old id to it).
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v3.2': 'deepseek-flash',
    'deepseek-v3.1': 'deepseek-flash',
    'deepseek-v3': 'deepseek-flash',
    'deepseek-r1': 'deepseek-v4-pro',

    // Meta / Mistral / Alibaba: stale generations.
    'llama-3.3': 'llama-3.3-70b',
    'llama-3.2': 'llama-3.1-8b',
    codellama: 'llama-3.1-8b',
    'mistral-large': 'mistral-large-2512',
    'qwen3.5': 'qwen3.6-27b',
    qwen3: 'qwen3.6-27b',
    'qwq-32b': 'qwen3.6-27b',
    'qwen-2.5-coder': 'qwen3.6-27b',

    // Mistral: the registry carried the marketing names, which the API does not
    // accept. `mistral-medium-3` and the `-latest` aliases are Mistral's own
    // documented aliases and resolve to the same rows.
    'mistral-large-3': 'mistral-large-2512',
    'mistral-large-latest': 'mistral-large-2512',
    'mistral-medium-3.5': 'mistral-medium-3-5',
    'mistral-medium-3': 'mistral-medium-3-5',
    'mistral-medium-latest': 'mistral-medium-3-5',
    'mistral-small-4': 'mistral-small-2603',
    'mistral-small-latest': 'mistral-small-2603',
    // `mistral-large-4` is Mistral's documented floating major alias, as
    // `mistral-medium-3` is for Medium 3.5.
    'mistral-large-4': 'mistral-large-4-0',

    // MiniMax: the API documents mixed-case ids only. M3.1 Flash serves its
    // retired preview's name, took the plans' requests for M2.7 and M2.5
    // before they retired, and takes the retired M2.1 and M2 with them.
    'minimax-m3': 'MiniMax-M3',
    'MiniMax-M2.7': 'MiniMax-M3.1-Flash',
    'minimax-m2.7': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.5': 'MiniMax-M3.1-Flash',
    'minimax-m2.5': 'MiniMax-M3.1-Flash',
    'MiniMax-M3.1-Flash-Preview': 'MiniMax-M3.1-Flash',
    'MiniMax-M2.1': 'MiniMax-M3.1-Flash',
    'minimax-m2.1': 'MiniMax-M3.1-Flash',
    'MiniMax-M2': 'MiniMax-M3.1-Flash',
    'minimax-m2': 'MiniMax-M3.1-Flash',

    // Tencent: `hunyuan-hy3` never existed as an API id, and Tencent switched
    // the retired preview's requests to Hy4.
    'hunyuan-hy3': 'hy3',
    'hy4-preview': 'hy4',

    // Xiaomi: the V2 series is offline, and V2.5 is routed to V2.6, Pro to Pro.
    'mimo-v2-flash': 'mimo-v2.6-flash',
    'mimo-v2.5': 'mimo-v2.6-flash',
    'mimo-v2.5-pro': 'mimo-v2.6-pro',

    // Zhipu / Moonshot. Moonshot named K3 when it retired K2.5 in August.
    'glm-4.7': 'glm-5',
    'glm-4.6': 'glm-5',
    'glm-4.5': 'glm-5',
    'kimi-k2.5': 'kimi-k3',
});
