/**
 * Moonshot's Kimi tokenizer.
 *
 * Moonshot publishes `tiktoken.model` — a plain BPE rank table — plus a Python
 * `tokenization_kimi.py`, and no `tokenizer.json`. The Hugging Face loader
 * cannot read that, which is why the whole Kimi family was estimated rather
 * than counted.
 *
 * The rank table is fed to the same byte-pair engine that drives the OpenAI
 * encodings, with Moonshot's own pre-tokenizer pattern translated to
 * JavaScript. Counts were checked against the reference implementation
 * (`tiktoken` with Moonshot's `pat_str`) across Latin, Han, Kana, Hangul,
 * Cyrillic, emoji, contractions and real source files: identical throughout.
 */

// Published entry points, not reaches into internals: the package's exports
// map exposes every module under "./*". TypeScript is told where their types
// live via `paths` in tsconfig.json, because this project resolves modules the
// classic way and that does not read exports maps.
import { BytePairEncodingCore } from 'gpt-tokenizer/BytePairEncodingCore';
import {
    UNICODE_16_LETTER_RANGES,
    UNICODE_16_NUMBER_RANGES,
    UNICODE_16_O200K_LOWER_RANGES,
    UNICODE_16_O200K_UPPER_RANGES,
    UNICODE_17_TO_16_GUARD_RANGES,
} from 'gpt-tokenizer/encodingParams/unicode16Data';

/** The character classes Moonshot's pattern reads. */
interface Classes {
    han: string;
    letter: string;
    number: string;
    /** `\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}`, before Han is taken out. */
    upper: string;
    /** `\p{Ll}\p{Lm}\p{Lo}\p{M}`, before Han is taken out. */
    lower: string;
}

/** As the runtime's own Unicode tables have them. */
const RUNTIME: Classes = {
    han: String.raw`\p{Script=Han}`,
    letter: String.raw`\p{L}`,
    number: String.raw`\p{N}`,
    upper: String.raw`\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}`,
    lower: String.raw`\p{Ll}\p{Lm}\p{Lo}\p{M}`,
};

/**
 * As Unicode 16.0's tables have them, which are `tiktoken` 0.14.0's: probed
 * code point by code point, each of these classes matches what tiktoken's
 * matches, and nothing else. The letter, number, upper and lower ranges are
 * the ones gpt-tokenizer pins its own OpenAI patterns to, o200k's upper and
 * lower being Kimi's before Han is taken out. The Han ranges are the script's
 * in Unicode 16.0.0's Scripts.txt.
 */
const UNICODE_16: Classes = {
    han: String.raw`\u2E80-\u2E99\u2E9B-\u2EF3\u2F00-\u2FD5\u3005\u3007\u3021-\u3029\u3038-\u303B\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFA6D\uFA70-\uFAD9\u{16FE2}-\u{16FE3}\u{16FF0}-\u{16FF1}\u{20000}-\u{2A6DF}\u{2A700}-\u{2B739}\u{2B740}-\u{2B81D}\u{2B820}-\u{2CEA1}\u{2CEB0}-\u{2EBE0}\u{2EBF0}-\u{2EE5D}\u{2F800}-\u{2FA1D}\u{30000}-\u{3134A}\u{31350}-\u{323AF}`,
    letter: UNICODE_16_LETTER_RANGES,
    number: UNICODE_16_NUMBER_RANGES,
    upper: UNICODE_16_O200K_UPPER_RANGES,
    lower: UNICODE_16_O200K_LOWER_RANGES,
};

/**
 * Moonshot's pre-tokenizer, translated from the pattern in
 * `tokenization_kimi.py`.
 *
 * Four constructs there have no JavaScript equivalent as written:
 *
 *   `[A&&[^B]]`  set intersection with a negation — expressed here as the
 *                difference `[[A]--[B]]`, which needs the `v` flag;
 *   `\p{Han}`    Han is a *Script*, not a General_Category, so JavaScript
 *                needs `\p{Script=Han}`;
 *   `(?i:x|y)`   JavaScript has no inline group flags, so the alternatives are
 *                spelled out in every case they match: `'s` in three, as
 *                `ſ` (U+017F) folds to `s`;
 *   `\s`         Rust's `\s` is `\p{White_Space}`; JavaScript's is a different
 *                set that excludes U+0085 and includes U+FEFF. Those two code
 *                points are the whole difference, and spelling the property out
 *                closes it — `\S` likewise becomes `[^\p{White_Space}]`.
 *
 * The split decides which pieces the merges run over, so a translation that is
 * merely close would produce counts that are merely close.
 */
function pattern({ han, letter, number, upper, lower }: Classes): string {
    const upperish = `[[${upper}]--[${han}]]`;
    const lowerish = `[[${lower}]--[${han}]]`;
    const contractions = String.raw`(?:'[sS\u017F]|'[tT]|'[rR][eE]|'[vV][eE]|'[mM]|'[lL][lL]|'[dD])?`;
    return [
        `[${han}]+`,
        String.raw`[^\r\n${letter}${number}]?${upperish}*${lowerish}+${contractions}`,
        String.raw`[^\r\n${letter}${number}]?${upperish}+${lowerish}*${contractions}`,
        `[${number}]{1,3}`,
        String.raw` ?[^\p{White_Space}${letter}${number}]+[\r\n]*`,
        String.raw`\p{White_Space}*[\r\n]+`,
        String.raw`\p{White_Space}+(?![^\p{White_Space}])`,
        String.raw`\p{White_Space}+`,
    ].join('|');
}

const UNICODE_16_PATTERN = pattern(UNICODE_16);
const RUNTIME_PATTERN = pattern(RUNTIME);

/**
 * The code points whose class in Unicode 15.1, VS Code 1.105's, is not the
 * one 16.0 gives them in any of the classes the pattern reads, the astral ones
 * by their high surrogates, as gpt-tokenizer writes its guard for 17.0: 4,433
 * code points, every one of them new in 16.0, found by testing each code point
 * in 1.105's runtime against tiktoken's classes.
 */
const UNICODE_15_1_TO_16_GUARD_RANGES = String.raw`\u0897\u1C89-\u1C8A\uA7CB-\uA7CD\uA7DA-\uA7DC\uD801\uD803-\uD807\uD80D-\uD810\uD818\uD81B\uD823\uD833\uD839`;

/**
 * Text in which a code point may stand in a class other than the one Unicode
 * 16.0 gives it. Under 17.0, gpt-tokenizer's guard for its own patterns,
 * which holds the code points 17.0 classes otherwise and the high surrogates
 * of the astral ones, and with them, tested over every code point in 1.149's
 * runtime, each whose Han script differs. Under 15.1, the guard above. Under
 * any other version, anything not ASCII, whose classes no version has moved.
 */
const UNSETTLED =
    process.versions.unicode === '17.0'
        ? new RegExp(`[${UNICODE_17_TO_16_GUARD_RANGES}]`)
        : process.versions.unicode === '15.1'
          ? new RegExp(`[${UNICODE_15_1_TO_16_GUARD_RANGES}]`)
          : /\P{ASCII}/u;

/**
 * Moonshot's pattern as `tiktoken` reads it, with Unicode 16.0's classes, on
 * any runtime. JavaScript reads `\p{…}` from the runtime's own tables, 15.1 in
 * VS Code 1.105 and 17.0 in 1.149, which put 4,433 and 4,700 code points in
 * other classes, nearly all Egyptian hieroglyphs (new in 16.0) and CJK
 * Extension J (new in 17.0): next to an apostrophe or a punctuation mark, such
 * a code point split apart from where Moonshot's tokenizer splits it.
 *
 * With 16.0's classes spelled out, splitting took 1.3 times as long in 1.105
 * and 1.8 times in 1.149. So `match` and `matchAll`, which the engine splits
 * with, use the runtime's own classes for text in which no code point can
 * stand elsewhere, as gpt-tokenizer splits its OpenAI ones, and anything else
 * this regex does, it does with 16.0's. Counting this repository's files with
 * Kimi's table then took as long as with the runtime's classes alone, in both.
 */
class KimiSplit extends RegExp {
    private readonly runtime = new RegExp(RUNTIME_PATTERN, 'gv');

    constructor() {
        super(UNICODE_16_PATTERN, 'gv');
    }

    override [Symbol.match](text: string): RegExpMatchArray | null {
        if (UNSETTLED.test(text)) {
            return super[Symbol.match](text);
        }
        this.runtime.lastIndex = this.lastIndex;
        const result = this.runtime[Symbol.match](text);
        this.lastIndex = this.runtime.lastIndex;
        return result;
    }

    override [Symbol.matchAll](text: string): RegExpStringIterator<RegExpMatchArray> {
        if (UNSETTLED.test(text)) {
            return super[Symbol.matchAll](text);
        }
        this.runtime.lastIndex = this.lastIndex;
        return this.runtime[Symbol.matchAll](text);
    }
}

/** The compiled pre-tokenizer, a new one each call, exported so it can be tested. */
export function splitRegex(): RegExp {
    return new KimiSplit();
}

/** Rank tables are large; parsing one takes a moment, so each is kept. */
const cache = new Map<string, BytePairEncodingCore>();

/**
 * Parse a `tiktoken.model` file: one `<base64 token> <rank>` per line.
 *
 * The result is indexed by rank. A token whose bytes are not valid UTF-8 — 1172
 * of them in Kimi's table, mostly lone continuation bytes — is kept as a byte
 * array, which is the shape the engine expects for exactly this case.
 *
 * Decoded with `ignoreBOM: true`, so a token that starts with a byte-order
 * mark keeps it. Two of Kimi's do: U+FEFF (rank 31384) and U+FEFF twice (rank
 * 124251). With the mark stripped they were keyed "" and "\uFEFF". The engine
 * has looked byte ranges up with the mark kept since gpt-tokenizer 4.0.2, so
 * with those keys a run of U+FEFF counted one token per mark, where Moonshot's
 * tokenizer pairs them. With the mark kept, counts match `tiktoken` with
 * Moonshot's pattern wherever U+FEFF falls (alone, repeated, at the start,
 * middle and end of a word, after a newline): 77 strings, none off. On
 * gpt-tokenizer 4.0.0, which stripped the mark on lookup too, 41 of the 77
 * counted low, about one token per mark, and neither keeping the mark nor
 * keeping such tokens as bytes helped: 48 and 71 were wrong.
 */
export function parseRankFile(text: string): (string | number[])[] {
    const ranks: (string | number[])[] = [];
    const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

    for (const line of text.split('\n')) {
        const space = line.indexOf(' ');
        if (space <= 0) {
            continue;
        }

        const rank = Number(line.slice(space + 1));
        if (!Number.isInteger(rank) || rank < 0) {
            continue;
        }

        const bytes = Uint8Array.from(Buffer.from(line.slice(0, space), 'base64'));
        try {
            ranks[rank] = strict.decode(bytes);
        } catch {
            ranks[rank] = Array.from(bytes);
        }
    }

    if (ranks.length === 0) {
        throw new Error('the rank file contained no usable entries');
    }

    // A table that parsed is not yet a table that is whole. Ranks are dense in
    // every published tiktoken vocabulary, so a gap means lines were lost or
    // reordered — and a table missing entries still encodes, just into more
    // tokens than the model would use, silently and while labelled exact.
    // `Object.keys` counts only the slots actually assigned, so a hole shows up
    // as a shortfall against the highest rank seen. Downloads are written whole
    // (see tokenizerStore), so this catches corruption on disk rather than a
    // torn write.
    const filled = Object.keys(ranks).length;
    if (filled !== ranks.length) {
        throw new Error(
            `the rank file is missing ${ranks.length - filled} of ${ranks.length} ranks`,
        );
    }

    return ranks;
}

/** Build (or reuse) the encoder for a repo's rank table. */
export function kimiCore(repo: string, rankFile: string): BytePairEncodingCore {
    const existing = cache.get(repo);
    if (existing) {
        return existing;
    }

    const core = new BytePairEncodingCore({
        bytePairRankDecoder: parseRankFile(rankFile),
        tokenSplitRegex: splitRegex(),
    });

    cache.set(repo, core);
    return core;
}

/** Release a parsed rank table. */
export function evictKimiCore(repo: string): void {
    cache.delete(repo);
}

/**
 * Count tokens without materialising them.
 *
 * `countNative`, not `encodeNative`: despite the name the latter returns a
 * fully built `number[]`, so iterating it still allocates one number per token.
 * Measured on a 1.4 MB input that is ~60 MB of heap for an array read once for
 * its length — and files up to 10 MB reach here during a scan.
 */
export function countWithCore(core: BytePairEncodingCore, text: string): number {
    return core.countNative(text, new Set());
}
