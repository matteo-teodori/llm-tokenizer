/**
 * A downloaded tokenizer.json's patterns and NFC, read with the Unicode
 * tables of the Rust library it is written for, whatever the runtime's.
 *
 * Rust tokenizers 0.22.2 reads a pattern's `\p{…}` classes with Unicode
 * 16.0's tables (Oniguruma) and normalizes NFC with Unicode 9.0's (the
 * unicode-normalization-alignments crate). @huggingface/tokenizers compiles
 * the same patterns into JavaScript, which reads the runtime's own tables:
 * 15.1 in VS Code 1.105, 17.0 in 1.149. A character new in 16.0 or 17.0 can
 * then end a piece where Rust's does not, beside an apostrophe, a digit, a
 * punctuation mark or white space, and the count comes out a token off; and
 * the runtime's NFC composes and reorders marks added since 9.0, which Rust
 * leaves as they are.
 *
 * Measured against Rust 0.22.2 with the 19 tokenizer.json files the
 * registry downloads, over strings that put each code point whose class
 * moved into twenty contexts: in VS Code 1.105's runtime, 16 of them counted
 * up to 9,149 of 103,720 strings holding a character new in 16.0 a token
 * off, and under 17.0, as in 1.149's, up to 9,623 of 96,080 holding one new
 * in 17.0; the four that normalize with NFC counted 61 and 111 of 854
 * strings built around marks off, by up to 4 and 8 tokens. Pinned, none
 * counts any of them otherwise, in either runtime, and the 175 text files the
 * repository then held count as they did.
 *
 * So the patterns are pinned, as kimi.ts pins Kimi's: each class is spelled
 * out as 16.0's ranges, and inside `(?i:…)` an `s` or `k` also matches the
 * one character outside ASCII that case folding maps onto it (U+017F and
 * U+212A), as Oniguruma folds and the library does not. The pinned patterns
 * run only for text they could split otherwise, holding a code point the
 * runtime may class otherwise or one a pattern folds; where a step writes
 * one, for any text, and then each only for the pieces that hold one. Other
 * text keeps the library's own patterns, so no ordinary count can change.
 * Every Split runs on the regex the library compiled, not on the copy the
 * library makes of it for each piece (see builtSteps), and a pinned pattern
 * past the 20 KiB beyond which V8 compiles a regex without its
 * optimizations, as seven are, as regexes of its alternatives (see
 * alternation). The search for such a code point takes 2 to 4 ms for a
 * million code units from the first that could be one, and none for text of
 * Latin-1 alone (see CodePointSet). Measured over megabytes in Node 26 and
 * in VS Code 1.105's runtime, each count beside the library's own in one
 * process, text counts in at most 1.07 of its time, which fast-counting text
 * takes with a character near its start at or past the least a guard looks
 * for (U+017F, U+0295 or U+0897), from which the search reads it to its
 * end, and MiniMax M3's sections of a character or two. Text the runtime's
 * NFC changes is searched a second time, for the code points 9.0 does not
 * know (from U+0378 on): fast-counting text that both searches read to its
 * end takes up to 1.11, and up to 1.18 with such a code point on every line.
 * With DeepSeek V4 and Hy4, whose pre-tokenizers split several times, all
 * but the fastest-counting text counts in 0.71 to 0.98. Pinning adds 4 to
 * 16 ms, once, to the 85 to 510 that loading a vocabulary takes, or about
 * 23 with Hy4 in VS Code 1.105's runtime, where a collection of what loading
 * left falls then; and the first text a twin takes up to 13 ms more, as V8
 * compiles the twin. NFC runs only for text the runtime's NFC changes,
 * between the code points 9.0 does not know and a later version may reorder
 * or compose, each of which NFC under 9.0's tables treats as a starter that
 * neither reorders nor composes, and which it searches for as for such a
 * code point.
 *
 * Only those two. Anything else in a tokenizer.json that reads Unicode
 * tables keeps the library's reading: a ByteLevel step splitting with its own
 * regex, a pre-tokenizer such as Whitespace or Punctuation, a normalizer that
 * is not a lone NFC (NFKC, NFD, lowercasing, NFC inside a Sequence), a
 * pattern pinPattern leaves as it is, NFC beside an added token it would no
 * longer find, and Oniguruma's multi-character folds (ß for ss, ﬁ for fi),
 * which the library does not make either. No vocabulary in the registry has
 * any of them.
 */

import { CLASSES_16, NFC_BARRIERS, UNSETTLED } from './unicodeTables';

const BACKSLASH = '\\';

type Range = readonly [number, number];

/** `a-b,c,…` in hex, as unicodeTables.ts writes ranges. */
function parseRanges(text: string): Range[] {
    if (!text) {
        return [];
    }
    return text.split(',').map(item => {
        const [a, b = a] = item.split('-').map(hex => parseInt(hex, 16));
        return [a, b] as const;
    });
}

function union(lists: readonly (readonly Range[])[]): Range[] {
    const all = lists.flat().sort((x, y) => x[0] - y[0]);
    const out: [number, number][] = [];
    for (const [a, b] of all) {
        const last = out[out.length - 1];
        if (last && a <= last[1] + 1) {
            last[1] = Math.max(last[1], b);
        } else {
            out.push([a, b]);
        }
    }
    return out;
}

/**
 * Every code point not in `ranges`, surrogates too: a `u` regex reads a lone
 * surrogate as a code point, which the library's own `\P{…}` matches.
 */
function complement(ranges: readonly Range[]): Range[] {
    const out: Range[] = [];
    let next = 0;
    for (const [a, b] of ranges) {
        if (next < a) {
            out.push([next, a - 1]);
        }
        next = b + 1;
    }
    if (next <= 0x10ffff) {
        out.push([next, 0x10ffff]);
    }
    return out;
}

const SUBCLASSES = {
    L: ['Lu', 'Ll', 'Lt', 'Lm', 'Lo'],
    M: ['Mn', 'Mc', 'Me'],
    N: ['Nd', 'Nl', 'No'],
    P: ['Pc', 'Pd', 'Ps', 'Pe', 'Pi', 'Pf', 'Po'],
    S: ['Sm', 'Sc', 'Sk', 'So'],
} as const;

/**
 * The subclasses each name a pattern may use stands for, keyed as Oniguruma
 * matches names: case, spaces, underscores and hyphens aside.
 */
const NAMES: Readonly<Record<string, readonly string[]>> = (() => {
    const { L, M, N, P, S } = SUBCLASSES;
    const names: Record<string, readonly string[]> = {
        l: L, letter: L, lc: ['Lu', 'Ll', 'Lt'], casedletter: ['Lu', 'Ll', 'Lt'],
        uppercaseletter: ['Lu'], lowercaseletter: ['Ll'], titlecaseletter: ['Lt'], modifierletter: ['Lm'], otherletter: ['Lo'],
        m: M, mark: M, combiningmark: M, nonspacingmark: ['Mn'], spacingmark: ['Mc'], enclosingmark: ['Me'],
        n: N, number: N, decimalnumber: ['Nd'], letternumber: ['Nl'], othernumber: ['No'],
        p: P, punctuation: P, connectorpunctuation: ['Pc'], dashpunctuation: ['Pd'], openpunctuation: ['Ps'],
        closepunctuation: ['Pe'], initialpunctuation: ['Pi'], finalpunctuation: ['Pf'], otherpunctuation: ['Po'],
        s: S, symbol: S, mathsymbol: ['Sm'], currencysymbol: ['Sc'], modifiersymbol: ['Sk'], othersymbol: ['So'],
        han: ['Han'], hani: ['Han'],
    };
    for (const sub of [...L, ...M, ...N, ...P, ...S]) {
        names[sub.toLowerCase()] = [sub];
    }
    return names;
})();

const classCache = new Map<string, Range[]>();

/** Unicode 16.0's ranges for a class name, or undefined for one this cannot pin. */
function classRanges(name: string): Range[] | undefined {
    const subclasses = NAMES[name.toLowerCase().replace(/[\s_-]/g, '')];
    if (!subclasses) {
        return undefined;
    }
    const key = subclasses.join();
    let ranges = classCache.get(key);
    if (!ranges) {
        ranges = union(subclasses.map(sub => parseRanges(CLASSES_16[sub])));
        classCache.set(key, ranges);
    }
    return ranges;
}

/** Code points no letter, mark, number, punctuation or symbol: separators, controls, format and private-use characters, surrogates, unassigned. */
const UNCLASSED = complement(union(Object.values(SUBCLASSES).flat().map(sub => parseRanges(CLASSES_16[sub]))));

/** A pattern this cannot pin: it is then left as it is. */
class Unpinnable extends Error {}

/**
 * Whether a class body writes `cp` as an escape wherever it stands: ASCII
 * other than letters and digits, and every unclassed code point. classBody
 * escapes an ASCII letter or digit as well where it opens the body.
 */
function escaped(cp: number): boolean {
    if (cp < 0x80) {
        return !/[A-Za-z0-9]/.test(String.fromCharCode(cp));
    }
    let lo = 0;
    let hi = UNCLASSED.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp < UNCLASSED[mid][0]) {
            hi = mid - 1;
        } else if (cp > UNCLASSED[mid][1]) {
            lo = mid + 1;
        } else {
            return true;
        }
    }
    return false;
}

/**
 * Ranges as the inside of a character class. Letters, marks, numbers,
 * punctuation and symbols outside ASCII are written as themselves, and so
 * are ASCII letters and digits but one opening the body; the rest as
 * Oniguruma's `\x{…}`, which the library turns into JavaScript's code point
 * escape. The pattern's source is then a fifth of what escapes alone make,
 * and fewer pass the 20 KiB beyond which V8 compiles a regex without its
 * optimizations.
 */
function classBody(ranges: readonly Range[]): string {
    // The first is an escape too where it is a letter or a digit: bare, after
    // an escape the class copies, as `\0` or `\x4`, it would be read as part
    // of that escape.
    let first = true;
    const char = (cp: number): string => {
        const bare = !escaped(cp) && !(first && cp < 0x80);
        first = false;
        return bare ? String.fromCodePoint(cp) : `${BACKSLASH}x{${cp.toString(16)}}`;
    };
    return ranges.map(([a, b]) => (a === b ? char(a) : b === a + 1 ? char(a) + char(b) : `${char(a)}-${char(b)}`)).join('');
}

/** A pattern pinned to Unicode 16.0, and what text it can split otherwise. */
export interface PinnedPattern {
    pattern: string;
    /** Whether it reads a class: text holding a code point the runtime classes otherwise can split otherwise. */
    readsClasses: boolean;
    /** The characters outside ASCII it folds onto an `s` or a `k`: text holding one can split otherwise. */
    folds: number[];
}

/**
 * An Oniguruma pattern, as a tokenizer.json writes it, with every `\p{…}` and
 * `\P{…}` spelled out as Unicode 16.0's ranges, and an `s` or `k` inside
 * `(?i:…)` given the character outside ASCII case folding maps onto it.
 * Undefined where the pattern holds anything else whose meaning depends on
 * Unicode tables (`\w`, `\d`, `\b` and the like, POSIX brackets, other
 * properties), anything inside a fold but ASCII characters and caseless
 * escapes, a class among them, or what this does not follow: inline flags,
 * comments and other kinds of group, `\k` and `\g`, a trailing backslash, an
 * unterminated class. Such a pattern is left as it is. Oniguruma's
 * multi-character folds are made in neither case: inside `(?i:…)` it matches
 * ß with `ss` and ﬁ with `fi`, as neither this nor the library does.
 */
export function pinPattern(source: string): PinnedPattern | undefined {
    try {
        return new PatternPinner(source).pin();
    } catch (error) {
        if (error instanceof Unpinnable) {
            return undefined;
        }
        throw error;
    }
}

/** Group openings copied as they are: non-capturing, named and atomic groups, and lookarounds. */
const GROUP_OPENING = /^\(\?(?:<[=!]|<[A-Za-z_][A-Za-z0-9_]*>|[:=!>])/;

/** Escapes copied whole: code points, braced or not, and control characters. */
const ESCAPE_UNIT = /^\\(?:[xuo]\{[^}]*\}|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|c[A-Za-z])/;

/** Escapes whose meaning depends on Unicode tables, or which this does not follow. */
const REFUSED_ESCAPES = 'wWbBdDhHRXyYKgGkpP';

/** Escapes kept inside `(?i:…)`, where case cannot reach them; any other ASCII but letters and digits is too. */
const CASELESS_ESCAPES = 'sStnrfvaeAzZ';

class PatternPinner {
    private readsClasses = false;
    private readonly folds = new Set<number>();

    constructor(private readonly src: string) {}

    pin(): PinnedPattern {
        let out = '';
        const enclosing: boolean[] = [];
        let fold = false;
        for (let i = 0; i < this.src.length; ) {
            const ch = this.charAt(i);
            if (ch === BACKSLASH) {
                if (fold) {
                    const escape = this.caselessEscape(i);
                    out += escape;
                    i += escape.length;
                    continue;
                }
                const property = this.property(i);
                if (property) {
                    out += `[${classBody(property.ranges)}]`;
                    i += property.length;
                    continue;
                }
                const escape = this.escape(i);
                out += escape;
                i += escape.length;
                continue;
            }
            if (ch === '[') {
                if (fold) {
                    throw new Unpinnable('a class inside (?i:…)');
                }
                const cls = this.characterClass(i);
                out += cls.text;
                i = cls.end;
                continue;
            }
            if (ch === '(') {
                enclosing.push(fold);
                if (this.src.startsWith('(?i:', i)) {
                    fold = true;
                    out += '(?i:';
                    i += 4;
                    continue;
                }
                const opening = this.src.startsWith('(?', i) ? GROUP_OPENING.exec(this.src.slice(i))?.[0] : '(';
                if (!opening) {
                    throw new Unpinnable('inline flags, a comment or another kind of group');
                }
                out += opening;
                i += opening.length;
                continue;
            }
            if (ch === ')') {
                fold = enclosing.pop() ?? false;
                out += ch;
                i++;
                continue;
            }
            if (fold && (ch === 's' || ch === 'S' || ch === 'k' || ch === 'K')) {
                const other = ch === 's' || ch === 'S' ? 0x17f : 0x212a;
                out += `[${ch.toLowerCase()}${ch.toUpperCase()}${BACKSLASH}x{${other.toString(16)}}]`;
                this.folds.add(other);
                i++;
                continue;
            }
            if (fold && (ch.codePointAt(0) ?? 0) > 0x7f) {
                throw new Unpinnable('a character outside ASCII inside (?i:…)');
            }
            out += ch;
            i += ch.length;
        }
        return { pattern: out, readsClasses: this.readsClasses, folds: [...this.folds].sort((a, b) => a - b) };
    }

    private charAt(i: number): string {
        return String.fromCodePoint(this.src.codePointAt(i) ?? 0);
    }

    /** A `\p{…}` or `\P{…}` at `i`: its ranges, complemented where negated. */
    private property(i: number): { ranges: Range[]; length: number } | undefined {
        const match = /^\\([pP])\{(\^?)([^}]*)\}/.exec(this.src.slice(i));
        if (!match) {
            return undefined;
        }
        const ranges = classRanges(match[3]);
        if (!ranges) {
            throw new Unpinnable(`the property ${match[0]}`);
        }
        this.readsClasses = true;
        const negated = (match[1] === 'P') !== (match[2] === '^');
        return { ranges: negated ? complement(ranges) : ranges, length: match[0].length };
    }

    /** Any other escape at `i`, copied whole, or refused where it reads Unicode tables. */
    private escape(i: number): string {
        const unit = ESCAPE_UNIT.exec(this.src.slice(i));
        if (unit) {
            return unit[0];
        }
        if (i + 1 >= this.src.length) {
            throw new Unpinnable('a trailing backslash');
        }
        const next = this.charAt(i + 1);
        if (REFUSED_ESCAPES.includes(next)) {
            throw new Unpinnable(`the escape ${BACKSLASH}${next}`);
        }
        return BACKSLASH + next;
    }

    /** An escape at `i` inside `(?i:…)`, copied where case cannot reach it, or refused. */
    private caselessEscape(i: number): string {
        const next = this.src[i + 1] ?? '';
        const code = next.charCodeAt(0);
        if (next && (CASELESS_ESCAPES.includes(next) || (code < 0x80 && !/[0-9A-Za-z]/.test(next)))) {
            return BACKSLASH + next;
        }
        throw new Unpinnable(`the escape ${BACKSLASH}${next} inside (?i:…)`);
    }

    /**
     * The class at `i`, each run of properties in it written out where it
     * stands as the ranges they unite: a `-` beside one then reads as it did,
     * a literal at either end, an error between, as the library has it.
     */
    private characterClass(start: number): { text: string; end: number } {
        let i = start + 1;
        let text = '[';
        if (this.src[i] === '^') {
            text += '^';
            i++;
        }
        if (this.src[i] === ']') {
            text += `${BACKSLASH}]`;
            i++;
        }
        let run: Range[][] = [];
        for (;;) {
            if (i >= this.src.length) {
                throw new Unpinnable('an unterminated class');
            }
            const ch = this.charAt(i);
            if (ch === BACKSLASH) {
                const property = this.property(i);
                if (property) {
                    run.push(property.ranges);
                    i += property.length;
                    continue;
                }
            }
            if (run.length > 0) {
                text += classBody(union(run));
                run = [];
            }
            if (ch === BACKSLASH) {
                const escape = this.escape(i);
                text += escape;
                i += escape.length;
                continue;
            }
            if (ch === '[') {
                if (/^\[[:.=]/.test(this.src.slice(i))) {
                    throw new Unpinnable('a POSIX bracket');
                }
                const nested = this.characterClass(i);
                text += nested.text;
                i = nested.end;
                continue;
            }
            if (ch === ']') {
                return { text: `${text}]`, end: i + 1 };
            }
            text += ch;
            i += ch.length;
        }
    }
}

/** The parts of a parsed tokenizer.json read here. */
export interface StepJSON {
    type?: string;
    pattern?: { Regex?: string; String?: string };
    pretokenizers?: StepJSON[];
    /** What Metaspace writes for a space, and the library's own name for it. */
    replacement?: string;
    str_rep?: string;
    /** What Replace writes for a match. */
    content?: string;
}

interface AddedTokenJSON {
    content?: string;
    special?: boolean;
    normalized?: boolean;
}

export interface TokenizerJSONParts {
    pre_tokenizer?: StepJSON | null;
    normalizer?: { type?: string } | null;
    added_tokens?: AddedTokenJSON[];
}

/** A pre-tokenizer config's steps in order, its Sequences flattened: the library applies each to every piece the one before left. */
function stepsOf(step: StepJSON): StepJSON[] {
    return step.type === 'Sequence' && Array.isArray(step.pretokenizers) ? step.pretokenizers.flatMap(stepsOf) : [step];
}

/** The characters outside ASCII that ByteLevel writes for bytes, GPT-2's: U+00A1 to U+0143 but U+00AD. */
const BYTE_LEVEL_WRITES = String.fromCodePoint(...Array.from({ length: 0x144 - 0xa1 }, (_, i) => 0xa1 + i).filter(c => c !== 0xad));

/** What `step` writes into the text that was not there: Metaspace its replacement, Replace its content, ByteLevel a character for each byte. */
function writtenBy(step: StepJSON): string {
    switch (step.type) {
        case 'Metaspace':
            return `${step.replacement ?? ''}${step.str_rep ?? ''}`;
        case 'Replace':
            return step.content ?? '';
        case 'ByteLevel':
            return BYTE_LEVEL_WRITES;
        default:
            return '';
    }
}

/** A step with its pattern pinned, and what text it can split otherwise than the step as written. */
interface PinnedStep {
    config: StepJSON;
    readsClasses: boolean;
    folds: number[];
}

/** `step` with its pattern pinned, or undefined where pinning would change nothing. */
function pinStep(step: StepJSON): PinnedStep | undefined {
    if (typeof step.pattern?.Regex !== 'string') {
        return undefined;
    }
    const pinned = pinPattern(step.pattern.Regex);
    if (!pinned || (!pinned.readsClasses && pinned.folds.length === 0)) {
        return undefined;
    }
    return { config: { ...step, pattern: { Regex: pinned.pattern } }, readsClasses: pinned.readsClasses, folds: pinned.folds };
}

/** Where a CodePointSet's bitset ends, 32 KiB at most: past planes 0 to 3, beyond which only tags, variation selectors and private use are assigned. */
const BITSET_END = 0x40000;

/**
 * Code points, which indexIn finds in a text reading it a code unit at a
 * time from the first that could start one, found by a regex search (the
 * first not below the least of them, or not below U+D800 where that is
 * lower), passing over the others below it and looking up the rest in a
 * bitset: 2 to 4 ms for a million code units, up to 7 for code points past
 * it, where a `u` regex class of the same ranges takes up to 2.3 times as
 * long for a guard's and up to 9 times as long for the 772 ranges of
 * NFC_BARRIERS. The search, a class without `u`, takes about 0.6 ms, and
 * none for text of Latin-1 alone, which V8 keeps a byte to a character,
 * where the least is past it.
 */
export class CodePointSet {
    private readonly bits: Uint32Array;
    /** The ranges past BITSET_END. */
    private readonly beyond: Range[];
    /** The code units passed over: below the least code point, and below any surrogate. */
    private readonly below: number;
    /** The search for the first code unit not passed over. */
    private readonly skip: RegExp;

    constructor(ranges: readonly Range[]) {
        const sorted = union([ranges]);
        const within = sorted.filter(([a]) => a < BITSET_END);
        const end = Math.min(BITSET_END, (within[within.length - 1]?.[1] ?? -1) + 1);
        this.bits = new Uint32Array((end + 31) >>> 5);
        for (const [a, b] of sorted) {
            for (let c = a, last = Math.min(b, end - 1); c <= last; ) {
                if ((c & 31) === 0 && c + 31 <= last) {
                    this.bits[c >>> 5] = 0xffffffff;
                    c += 32;
                } else {
                    this.bits[c >>> 5] |= 1 << (c & 31);
                    c++;
                }
            }
        }
        this.beyond = sorted.filter(([, b]) => b >= BITSET_END).map(([a, b]) => [Math.max(a, BITSET_END), b] as const);
        this.below = Math.min(sorted[0]?.[0] ?? Infinity, 0xd800);
        this.skip = this.below > 0 ? new RegExp(`[^${BACKSLASH}0-${BACKSLASH}u${(this.below - 1).toString(16).padStart(4, '0')}]`, 'g') : /[^]/g;
    }

    /** Whether `text` holds one of the code points, a lone surrogate read as one, as a `u` regex reads it. */
    test(text: string): boolean {
        return this.indexIn(text) >= 0;
    }

    /**
     * Where the first of the code points in `text` stands, from `from` on, the
     * start of a code point; where a `u` regex of them would first match, or
     * -1.
     */
    indexIn(text: string, from = 0): number {
        const { bits, beyond, below, skip } = this;
        if (bits.length === 0 && beyond.length === 0) {
            return -1;
        }
        skip.lastIndex = from;
        const first = skip.exec(text);
        if (first === null) {
            return -1;
        }
        const end = bits.length << 5;
        for (let i = first.index, length = text.length; i < length; i++) {
            let c = text.charCodeAt(i);
            if (c < below) {
                continue;
            }
            if (c < 0xdc00 && c >= 0xd800 && i + 1 < length) {
                const low = text.charCodeAt(i + 1);
                if ((low & 0xfc00) === 0xdc00) {
                    c = 0x10000 + ((c & 0x3ff) << 10) + (low & 0x3ff);
                    i++;
                }
            }
            if (c < end ? (bits[c >>> 5] & (1 << (c & 31))) !== 0 : inRanges(beyond, c)) {
                return c > 0xffff ? i - 1 : i;
            }
        }
        return -1;
    }
}

/**
 * Whether `c` is in one of `ranges`: a function apart from
 * CodePointSet.indexIn, where a closure reading `c` makes each code unit
 * take a tenth to a half longer.
 */
function inRanges(ranges: readonly Range[], c: number): boolean {
    for (const [a, b] of ranges) {
        if (a <= c && c <= b) {
            return true;
        }
    }
    return false;
}

/**
 * Text that a pinned pattern can split otherwise than the library's own,
 * under a runtime of Unicode `version`: where it reads classes, text holding
 * a code point that version classes otherwise than 16.0, from the tables, or
 * anything outside ASCII under a version they do not cover; and text holding
 * one of the characters it `folds`.
 */
export function unsettledIn(version: string | undefined, folds: readonly number[] = [0x17f, 0x212a], readsClasses = true): CodePointSet {
    let ranges: readonly Range[] = [];
    if (readsClasses && version !== '16.0') {
        ranges = version !== undefined && UNSETTLED[version] !== undefined ? parseRanges(UNSETTLED[version]) : [[0x80, 0x10ffff]];
    }
    return new CodePointSet(union([ranges, folds.map(c => [c, c] as const)]));
}

const NFC_BARRIER = new CodePointSet(parseRanges(NFC_BARRIERS));

/**
 * NFC as Unicode 9.0's tables compute it: the runtime's NFC, run between the
 * code points 9.0 does not know, unless they are starters that compose with
 * nothing in any version the tables cover; each of those is kept as it is.
 * Normalization never reaches across a starter that composes with nothing,
 * which each of them is to 9.0, and runs between them the same in either
 * version: Unicode does not change what it has assigned. Text the runtime's
 * NFC leaves as it is needs no looking for them: every part of a normalized
 * text is normalized too.
 */
export function nfcAsUnicode9(text: string): string {
    const normalized = text.normalize('NFC');
    let at = normalized === text ? -1 : NFC_BARRIER.indexIn(text);
    if (at < 0) {
        return normalized;
    }
    let out = '';
    let start = 0;
    while (at >= 0) {
        const after = at + ((text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1);
        out += text.slice(start, at).normalize('NFC') + text.slice(at, after);
        start = after;
        at = NFC_BARRIER.indexIn(text, start);
    }
    return out + text.slice(start).normalize('NFC');
}

/** What this module reads of @huggingface/tokenizers. */
export interface TokenizersLibrary {
    PreTokenizer: abstract new () => PreTokenizerLike;
    Normalizer: abstract new (config: unknown) => NormalizerLike;
    SequencePreTokenizer: new (config: unknown) => PreTokenizerLike;
    /** Steps a registry vocabulary may have, built as the library's own factory builds them. */
    SplitPreTokenizer?: new (config: unknown) => SplitLike;
    ByteLevelPreTokenizer?: new (config: unknown) => PreTokenizerLike;
    ReplacePreTokenizer?: new (config: unknown) => PreTokenizerLike;
}

export interface PreTokenizerLike {
    pre_tokenize_text(text: string, options?: unknown): string[];
    /** Each of `text`'s pieces through pre_tokenize_text, flattened. */
    pre_tokenize(text: string | string[], options?: unknown): string[];
}

/** The library's Split: its config, and the regex it compiled from the pattern. */
export interface SplitLike extends PreTokenizerLike {
    config: { invert?: boolean; behavior?: string };
    pattern: RegExp | null;
}

export interface NormalizerLike {
    normalize(text: string): string;
}

export interface PinnableTokenizer {
    pre_tokenizer: PreTokenizerLike | null;
    normalizer: NormalizerLike | null;
}

/** What splitByMatches and matchesOf read of a global, Unicode regex: a RegExp, or an alternation of several. */
export interface Matcher {
    lastIndex: number;
    exec(text: string): RegExpExecArray | null;
}

/** The longest source V8 compiles a regex from with its optimizations. */
const V8_OPTIMIZED_SOURCE = 20 * 1024;

/**
 * A global, Unicode `regex` past V8_OPTIMIZED_SOURCE as its top-level
 * alternatives, gathered in order into as few regexes as keep each within
 * it (an alternative past it alone makes a regex of its own, past it too),
 * read as `regex` reads them: at the first position where any matches, the
 * first that matches there. It does so searching from any lastIndex but one
 * inside a surrogate pair, which splitByMatches and matchesOf never leave:
 * from there V8 tries the pair's start first, for each regex on its own.
 * Undefined where `regex` is within it already, is sticky, holds a
 * backreference, which a part would number otherwise, or has a single
 * alternative.
 */
export function alternation(regex: RegExp): Matcher | undefined {
    const { source, flags } = regex;
    const alternatives = flags.includes('g') && flags.includes('u') && !flags.includes('y') ? alternativesOf(source) : undefined;
    if (!alternatives) {
        return undefined;
    }
    const parts: string[] = [];
    for (const alternative of alternatives) {
        if (parts.length > 0 && parts[parts.length - 1].length + 1 + alternative.length <= V8_OPTIMIZED_SOURCE) {
            parts[parts.length - 1] += `|${alternative}`;
        } else {
            parts.push(alternative);
        }
    }
    return parts.length > 1 ? new Alternation(parts.map(part => new RegExp(part, flags))) : undefined;
}

/**
 * The alternatives of a `u` regex's `source` at its top level: split at each
 * `|` outside groups and classes and not escaped. Undefined where it holds a
 * backreference, which reads a group by its number or name in the whole.
 */
export function alternativesOf(source: string): string[] | undefined {
    const alternatives: string[] = [];
    let depth = 0;
    let inClass = false;
    let start = 0;
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === BACKSLASH) {
            if (/[1-9k]/.test(source[i + 1] ?? '')) {
                return undefined;
            }
            i++;
        } else if (inClass) {
            inClass = ch !== ']';
        } else if (ch === '[') {
            inClass = true;
        } else if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
        } else if (ch === '|' && depth === 0) {
            alternatives.push(source.slice(start, i));
            start = i + 1;
        }
    }
    alternatives.push(source.slice(start));
    return alternatives;
}

/** Regexes read as the alternation of their sources, as alternation gives them. */
class Alternation implements Matcher {
    lastIndex = 0;
    private readonly sticky: RegExp[];
    /** Each part's first match in `text` at or after `from`, or null where there is none. */
    private readonly next: (RegExpExecArray | null | undefined)[] = [];
    private readonly from: number[] = [];
    private text: string | undefined;

    constructor(private readonly parts: readonly RegExp[]) {
        this.sticky = parts.map(part => new RegExp(part.source, `${part.flags}y`));
    }

    exec(text: string): RegExpExecArray | null {
        try {
            return this.search(text);
        } catch (error) {
            // A part that throws, as one out of V8's backtracking stack does,
            // ends the search too.
            this.reset();
            throw error;
        }
    }

    private search(text: string): RegExpExecArray | null {
        const at = this.lastIndex;
        // A pre-tokenizer's matches nearly all start where the one before
        // ended: each part is tried there first, in order.
        for (const part of this.sticky) {
            part.lastIndex = at;
            const match = part.exec(text);
            if (match !== null) {
                this.lastIndex = match.index + match[0].length;
                return match;
            }
        }
        // Otherwise the first of the parts' next matches, each found once
        // and kept until the search passes it; none from the end of the
        // text, the one position left there, which each was just tried at.
        let first: RegExpExecArray | null = null;
        if (at < text.length) {
            if (text !== this.text) {
                this.text = text;
                this.next.length = 0;
                this.from.length = 0;
            }
            for (let i = 0; i < this.parts.length; i++) {
                let next = this.next[i];
                if (next === undefined || this.from[i] > at || (next !== null && next.index < at)) {
                    const part = this.parts[i];
                    part.lastIndex = at;
                    next = part.exec(text);
                    this.next[i] = next;
                    this.from[i] = at;
                }
                if (next !== null && (first === null || next.index < first.index)) {
                    first = next;
                }
            }
        }
        if (first === null) {
            this.reset();
            return null;
        }
        this.lastIndex = first.index + first[0].length;
        return first;
    }

    /** The search is over: the next starts afresh, and none holds the text, which each match holds too. */
    private reset(): void {
        this.lastIndex = 0;
        this.text = undefined;
        this.next.length = 0;
        this.from.length = 0;
    }
}

/** Where a search goes on after an empty match at `index`: past the code point there, as a Unicode regex moves. */
function pastEmpty(text: string, index: number): number {
    return index + ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
}

/**
 * What the library's regex_split makes of `text` with a global, Unicode
 * `pattern`: the text between its matches and the matches but empty ones,
 * found as text.matchAll finds them, moving past an empty match by a code
 * point. matchAll copies the regex before it starts, in time that grows with
 * its source: under 1 µs for the library's own patterns, about 19 µs for
 * the longest of their pinned twins in Node 26 and 47 µs in VS Code 1.105's
 * runtime, for every piece. `exec` runs on the regex itself.
 */
export function splitByMatches(text: string, pattern: Matcher): string[] {
    const pieces: string[] = [];
    let prev = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        const found = match[0];
        if (prev < match.index) {
            pieces.push(text.slice(prev, match.index));
        }
        if (found.length > 0) {
            pieces.push(found);
        } else {
            pattern.lastIndex = pastEmpty(text, match.index);
        }
        prev = match.index + found.length;
    }
    if (prev < text.length) {
        pieces.push(text.slice(prev));
    }
    return pieces;
}

/** What the library's inverted Split makes of `text` with a global, Unicode `pattern`: the matches but empty ones, as text.match finds them. */
export function matchesOf(text: string, pattern: Matcher): string[] {
    const found: string[] = [];
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match[0].length > 0) {
            found.push(match[0]);
        } else {
            pattern.lastIndex = pastEmpty(text, match.index);
        }
    }
    return found;
}

/**
 * A pre-tokenizer of `steps`, each built by the library on its own: a Split
 * the library would run through regex_split, which copies its regex for every
 * piece and, after full collections, compiles each copy again, runs through
 * splitByMatches on the regex the library compiled, in parts where it is
 * past 20 KiB (see alternation). With `pinned`, each step that pins anything
 * has its pinned twin beside it. Without a `guard`, where the pre-tokenizer
 * takes only text found to hold a code point some twin reads otherwise, each
 * twin takes every piece its step is given, unsearched: a twin splits text
 * that holds none of its own as the library's pattern does. With one, where
 * it takes every text, a twin takes only the pieces its guard finds one in,
 * the library's own pattern the rest.
 */
function builtSteps(
    lib: TokenizersLibrary,
    steps: readonly StepJSON[],
    pinned?: readonly (PinnedStep | undefined)[],
    guard?: (twin: PinnedStep) => CodePointSet,
): PreTokenizerLike {
    // Split, ByteLevel and Replace are built as the library's factory builds
    // them; any other step as a Sequence of one, which the factory builds it in.
    const exported: Record<string, (new (config: unknown) => PreTokenizerLike) | undefined> = {
        Split: lib.SplitPreTokenizer,
        ByteLevel: lib.ByteLevelPreTokenizer,
        Replace: lib.ReplacePreTokenizer,
    };
    const alone = (config: StepJSON): PreTokenizerLike => {
        const Step = config.type === undefined ? undefined : exported[config.type];
        return Step ? new Step(config) : new lib.SequencePreTokenizer({ type: 'Sequence', pretokenizers: [config] });
    };
    /** A Split as the library runs it, on the regex the library compiled or its alternation: through splitByMatches, or inverted through matchesOf. */
    class Matches extends lib.PreTokenizer {
        constructor(
            private readonly pattern: Matcher,
            private readonly inverted: boolean,
        ) {
            super();
        }

        override pre_tokenize_text(text: string): string[] {
            return this.inverted ? matchesOf(text, this.pattern) : splitByMatches(text, this.pattern);
        }
    }
    /**
     * `config` as the library builds it, but a Split it would run through
     * regex_split as Matches, and an inverted one as Matches where its regex
     * is past V8_OPTIMIZED_SOURCE: text.match copies no regex.
     */
    const built = (config: StepJSON): PreTokenizerLike => {
        const step = alone(config);
        if (lib.SplitPreTokenizer && step instanceof lib.SplitPreTokenizer) {
            const { pattern, config: split } = step;
            if (pattern?.global && pattern.unicode) {
                const parts = alternation(pattern);
                if (split.invert) {
                    return parts ? new Matches(parts, true) : step;
                }
                if (split.behavior?.toLowerCase() !== 'removed') {
                    return new Matches(parts ?? pattern, false);
                }
            }
        }
        return step;
    };
    class GuardedStep extends lib.PreTokenizer {
        constructor(
            private readonly own: PreTokenizerLike,
            private readonly twin: PreTokenizerLike,
            /** Undefined where the pre-tokenizer has searched the text: the twin takes every piece. */
            private readonly unsettled: CodePointSet | undefined,
        ) {
            super();
        }

        override pre_tokenize_text(text: string, options?: unknown): string[] {
            if (this.unsettled?.test(text) ?? true) {
                try {
                    return this.twin.pre_tokenize_text(text, options);
                } catch (error) {
                    // V8's backtracking stack, which a twin past 20 KiB run
                    // whole, as one alternation cannot part is and a
                    // removing Split's is, the library running it, can run
                    // out of on a shorter run than the library's own pattern
                    // does, two thirds as long of lowercase letters: the
                    // piece keeps that reading.
                    if (!(error instanceof RangeError)) {
                        throw error;
                    }
                }
            }
            return this.own.pre_tokenize_text(text, options);
        }
    }
    class Steps extends lib.PreTokenizer {
        constructor(private readonly steps: readonly PreTokenizerLike[]) {
            super();
        }

        override pre_tokenize_text(text: string, options?: unknown): string[] {
            return this.steps.reduce<string[]>((pieces, step) => step.pre_tokenize(pieces, options), [text]);
        }
    }
    return new Steps(
        steps.map((step, i) => {
            const twin = pinned?.[i];
            if (!twin) {
                return built(step);
            }
            return new GuardedStep(built(step), built(twin.config), guard?.(twin));
        }),
    );
}

/** What `build` makes, made on first need and kept; null where it throws. */
function onFirstNeed<T>(build: () => T): () => T | null {
    let made: T | null | undefined;
    return () => {
        if (made === undefined) {
            try {
                made = build();
            } catch {
                made = null;
            }
        }
        return made;
    };
}

/**
 * Has `tokenizer`, built from `json`, read its patterns with Unicode 16.0's
 * classes and its NFC with Unicode 9.0's, as Rust tokenizers does, where the
 * runtime's tables would read them otherwise, through the library's public
 * `pre_tokenizer` and `normalizer`. The pre-tokenizer is replaced by its
 * steps as builtSteps builds them: with the twins of those that pin, for text
 * holding a code point some twin reads otherwise, and as they are for any
 * other, each built on first need; where that fails, text keeps the
 * original. Where a step writes a character a later twin reads otherwise, as
 * Metaspace could its replacement, every text takes the twins, each step
 * that pins searching its pieces. An NFC normalizer is replaced by NFC as
 * 9.0's tables compute it.
 *
 * NFC is left as it is where an added token the normalizer reads holds a
 * code point NFC under 9.0's tables may treat otherwise than the runtime's:
 * the library normalized those tokens with the runtime's NFC when it built
 * the tokenizer, and text normalized otherwise would no longer find them.
 *
 * `version` is the Unicode version of the runtime's tables.
 */
export function pinToRustUnicode(lib: TokenizersLibrary, tokenizer: PinnableTokenizer, json: TokenizerJSONParts, version: string | undefined = process.versions.unicode): void {
    const runtimeOwn = tokenizer.pre_tokenizer;
    if (runtimeOwn && json.pre_tokenizer) {
        const original: PreTokenizerLike = runtimeOwn;
        const steps = stepsOf(json.pre_tokenizer);
        const pinned = steps.map(pinStep);
        const pinning = pinned.filter((step): step is PinnedStep => step !== undefined);
        if (pinning.length > 0) {
            const unsettled = unsettledIn(version, [...new Set(pinning.flatMap(step => step.folds))], pinning.some(step => step.readsClasses));
            const written = steps.slice(0, pinned.findLastIndex(step => step !== undefined)).map(writtenBy).join('');
            const everyText = unsettled.test(written);
            const own = onFirstNeed(() => builtSteps(lib, steps));
            const twins = onFirstNeed(() => builtSteps(lib, steps, pinned, everyText ? twin => unsettledIn(version, twin.folds, twin.readsClasses) : undefined));
            class Unicode16PreTokenizer extends lib.PreTokenizer {
                override pre_tokenize_text(text: string, options?: unknown): string[] {
                    const chosen = everyText || unsettled.test(text) ? twins() : own();
                    return (chosen ?? original).pre_tokenize_text(text, options);
                }
            }
            tokenizer.pre_tokenizer = new Unicode16PreTokenizer();
        }
    }
    const readsAddedTokens = (json.added_tokens ?? []).some(
        token => (token.normalized ?? !token.special) && typeof token.content === 'string' && NFC_BARRIER.test(token.content),
    );
    if (tokenizer.normalizer && json.normalizer?.type === 'NFC' && !readsAddedTokens) {
        class Unicode9Nfc extends lib.Normalizer {
            override normalize(text: string): string {
                return nfcAsUnicode9(text);
            }
        }
        tokenizer.normalizer = new Unicode9Nfc(json.normalizer);
    }
}
