import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import { evictDownloadedEncoder, hfEncoder } from '../../src/tokenizer/encoders';
import {
    alternation,
    alternativesOf,
    CodePointSet,
    type Matcher,
    matchesOf,
    nfcAsUnicode9,
    pinPattern,
    pinToRustUnicode,
    type PreTokenizerLike,
    type SplitLike,
    splitByMatches,
    type StepJSON,
    type TokenizersLibrary,
    unsettledIn,
} from '../../src/tokenizer/unicode16';
import { CLASSES_16, UNSETTLED } from '../../src/tokenizer/unicodeTables';

const FIXTURES = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'tokenizer-unicode');

/** Text from code points, so that none of these strings hides an escape. */
const cp = (...points: number[]): string => String.fromCodePoint(...points);

/** Text as a failure message can show it: every character outside ASCII as U+XXXX. */
const shown = (text: string): string => [...text].map(ch => (ch.charCodeAt(0) < 0x80 ? ch : `<U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}>`)).join('');

// Code points whose class moved, as UnicodeData.txt has them.
const NEW_IN_17 = { Ll: 0xa7cf, Mn: 0x1acf, Nd: [0x11de0, 0x11de1], Po: 0x10ed0, Sc: 0x20c1 };
const NEW_IN_16 = { Ll: 0x1c8a, Mn: 0x0897, Nd: [0x10d40, 0x10d41], Po: 0x1b4e, So: 0x2427 };
const LONG_S = 0x17f;
const KELVIN = 0x212a;

function fixtureEncoder(repo: string, file: string, edit?: (json: Record<string, unknown>) => void) {
    const json = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), 'utf8')) as Record<string, unknown>;
    edit?.(json);
    return hfEncoder(repo, { kind: 'hf', tokenizerJSON: JSON.stringify(json), tokenizerConfig: '{}' });
}

function assertCounts(encoder: { count(text: string): number }, expected: [string, number][]): void {
    for (const [text, count] of expected) {
        assert.strictEqual(encoder.count(text), count, shown(text));
    }
}

suite('Hugging Face tokenizers: Unicode as the Rust library reads it', () => {
    // Each fixture is a registry vocabulary's own pipeline with a model that
    // shows it: one [UNK] for each piece, or one token for each byte. The
    // counts are Rust tokenizers 0.22.2's for the same file; see the fixtures'
    // README. On its own, the library counted the rows with 17.0's new
    // characters otherwise under Unicode 17.0, those with 16.0's under 15.1,
    // and under either the two with U+017F after a word and three of the six
    // NFC ones; the rest are controls.
    const repo = 'test/unicode';

    teardown(() => evictDownloadedEncoder(repo));

    test("split where the model does around characters Unicode 16.0 or 17.0 added: Llama 4's pattern", () => {
        assertCounts(fixtureEncoder(repo, 'pieces-llama4.json'), [
            [`ab${cp(NEW_IN_17.Ll)}`, 2],
            [`ab${cp(NEW_IN_16.Ll)}`, 1],
            [`a${cp(NEW_IN_17.Mn)}b`, 2],
            [`a${cp(NEW_IN_16.Mn)}b`, 1],
            [`1${cp(...NEW_IN_17.Nd)}`, 2],
            [`1${cp(...NEW_IN_16.Nd)}`, 1],
            ["it's", 1],
        ]);
    });

    test("split where the model does around characters Unicode 16.0 or 17.0 added: DeepSeek V4's pattern", () => {
        assertCounts(fixtureEncoder(repo, 'pieces-deepseek-v4.json'), [
            [`a${cp(NEW_IN_17.Po)}.`, 3],
            [`a${cp(NEW_IN_16.Po)}.`, 2],
            [`x${cp(NEW_IN_17.Sc)}!`, 3],
            [`x${cp(NEW_IN_16.So)}!`, 2],
            [`ab${cp(NEW_IN_17.Ll)}`, 2],
            [`ab${cp(NEW_IN_16.Ll)}`, 1],
            ['a.b, c!', 5],
        ]);
    });

    test('fold U+017F onto s inside (?i:…), as Oniguruma does, and U+212A onto nothing these patterns name', () => {
        assertCounts(fixtureEncoder(repo, 'pieces-llama4.json'), [
            [`it'${cp(LONG_S)}`, 1],
            [`IT'${cp(LONG_S)}`, 1],
            [`it'${cp(KELVIN)}`, 2],
        ]);
    });

    test('normalize with NFC as Unicode 9.0 does', () => {
        // One token for each byte the normalized text has: Rust's NFC knows
        // neither Dives Akuru's two-part vowel nor U+1ABF's combining class,
        // both from Unicode 13.0, so it composes neither.
        assertCounts(fixtureEncoder(repo, 'bytes-nfc-qwen3.6.json'), [
            [cp(0x11935, 0x11930), 8],
            [cp(0x65, 0x301), 2],
            [cp(0x65, 0x301, 0x11935, 0x11930, 0x61, 0x308), 12],
            [cp(0x61, 0x1abf, 0x301), 6],
            [cp(0x1abf, 0x65, 0x301), 5],
            [cp(0x65, 0x301, 0x1abf), 5],
        ]);
    });

    test("leave NFC as the library has it where an added token holds a code point 9.0's NFC may read otherwise", () => {
        // The library normalized the token with the runtime's NFC when it
        // built the tokenizer, so text normalized as 9.0 does would no longer
        // find it: x, the token, y, as Rust has it, rather than 10 bytes.
        const encoder = fixtureEncoder(repo, 'bytes-nfc-qwen3.6.json', json => {
            json.added_tokens = [{ id: 256, content: cp(0x11935, 0x11930), single_word: false, lstrip: false, rstrip: false, normalized: true, special: false }];
        });
        assertCounts(encoder, [[`x${cp(0x11935, 0x11930)}y`, 3]]);
    });
});

/** A Split on `pattern`, through the library, as the tokenizer would build it. */
function splitter(pattern: string): (text: string) => string[] {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SplitPreTokenizer } = require('@huggingface/tokenizers') as { SplitPreTokenizer: new (config: unknown) => PreTokenizerLike };
    const split = new SplitPreTokenizer({ type: 'Split', pattern: { Regex: pattern }, behavior: 'Isolated', invert: false });
    return text => split.pre_tokenize_text(text);
}

function pinned(source: string): string {
    const result = pinPattern(source);
    assert.ok(result, `${source} pins`);
    return result.pattern;
}

suite('pinPattern', () => {
    // Every split here is the one Rust tokenizers 0.22.2's Split makes with
    // the pattern as written, but of text holding a lone surrogate, which
    // Rust's cannot: that one is the library's own.
    test("reads every property with Unicode 16.0's classes, whatever the runtime's", () => {
        const letters = splitter(pinned(String.raw`\p{L}+`));
        assert.deepStrictEqual(letters(`ab${cp(NEW_IN_16.Ll)}${cp(NEW_IN_17.Ll)}`).map(shown), [shown(`ab${cp(NEW_IN_16.Ll)}`), shown(cp(NEW_IN_17.Ll))]);

        const notLetters = splitter(pinned(String.raw`\P{L}+`));
        assert.deepStrictEqual(notLetters(`ab${cp(NEW_IN_17.Ll)}1`).map(shown), ['ab', shown(`${cp(NEW_IN_17.Ll)}1`)]);
        assert.strictEqual(pinned(String.raw`\p{^L}`), pinned(String.raw`\P{L}`));
        assert.strictEqual(pinned(String.raw`\P{^L}`), pinned(String.raw`\p{L}`));

        const rest = splitter(pinned(String.raw`[^\s\p{L}\p{N}]+`));
        // 17.0's new letter and digit are neither to 16.0; 16.0's new digit
        // is one, so it stays with the text between matches.
        assert.deepStrictEqual(rest(`a${cp(NEW_IN_17.Ll, NEW_IN_17.Nd[0])}!b ${cp(NEW_IN_16.Nd[0])}`).map(shown), [
            'a',
            shown(`${cp(NEW_IN_17.Ll, NEW_IN_17.Nd[0])}!`),
            shown(`b ${cp(NEW_IN_16.Nd[0])}`),
        ]);

        const han = splitter(pinned(String.raw`\p{Han}+`));
        // U+323B0 opens CJK Extension J, Han from Unicode 17.0.
        assert.deepStrictEqual(han(`a${cp(0x4e2d, 0x323b0)}`).map(shown), ['a', shown(cp(0x4e2d)), shown(cp(0x323b0))]);
    });

    test("reads a lone surrogate as the library's own pattern does, as no letter or number", () => {
        // Rust's text holds none; the library's can, cut by code units.
        const text = `a${cp(0xd800)}b1${cp(0xdc00)}2`;
        for (const source of [String.raw`\P{N}+`, String.raw`[^\P{N}]+|\p{L}+`]) {
            assert.deepStrictEqual(splitter(pinned(source))(text).map(shown), splitter(source)(text).map(shown), source);
        }
        assert.deepStrictEqual(splitter(pinned(String.raw`\P{N}+`))(text).map(shown), [shown(`a${cp(0xd800)}b`), '1', shown(cp(0xdc00)), '2']);
    });

    test("takes every code point 16.0 puts in a class and none beside, at each end of its ranges, negated or not", () => {
        // Each range's first and last code point, and those just before and
        // after it, which the class leaves out; and U+0000 and U+10FFFF,
        // which none of these holds.
        const classes: [string, string[]][] = [
            ['L', ['Lu', 'Ll', 'Lt', 'Lm', 'Lo']],
            ['M', ['Mn', 'Mc', 'Me']],
            ['N', ['Nd', 'Nl', 'No']],
            ['P', ['Pc', 'Pd', 'Ps', 'Pe', 'Pi', 'Pf', 'Po']],
            ['S', ['Sm', 'Sc', 'Sk', 'So']],
            ['Lt', ['Lt']],
            ['Han', ['Han']],
        ];
        for (const [name, subclasses] of classes) {
            const ranges: [number, number][] = [];
            for (const [a, b] of subclasses
                .flatMap(sub => CLASSES_16[sub].split(','))
                .map(item => item.split('-').map(hex => parseInt(hex, 16)))
                .map(([a, b = a]) => [a, b] as const)
                .sort((x, y) => x[0] - y[0])) {
                const last = ranges[ranges.length - 1];
                if (last && a <= last[1] + 1) {
                    last[1] = Math.max(last[1], b);
                } else {
                    ranges.push([a, b]);
                }
            }
            for (const negated of [false, true]) {
                const property = `${'\\'}${negated ? 'P' : 'p'}{${name}}`;
                const { pattern } = new library.SplitPreTokenizer({ type: 'Split', pattern: { Regex: pinned(property) }, behavior: 'Isolated', invert: false });
                assert.ok(pattern, property);
                const member = new RegExp(`^${pattern.source}$`, 'u');
                const wrong: string[] = [];
                const expect = (point: number, inside: boolean): void => {
                    if (member.test(String.fromCodePoint(point)) !== (inside !== negated)) {
                        wrong.push(`U+${point.toString(16).toUpperCase()}`);
                    }
                };
                for (const [a, b] of ranges) {
                    expect(a, true);
                    expect(b, true);
                    expect(a - 1, false);
                    expect(b + 1, false);
                }
                expect(0, false);
                expect(0x10ffff, false);
                assert.deepStrictEqual(wrong.slice(0, 5), [], `${property}: ${wrong.length} code points read otherwise`);
            }
        }
    });

    test('takes the names Oniguruma takes, loosely written', () => {
        const lowercase = pinned(String.raw`\p{Ll}`);
        for (const name of ['Lowercase_Letter', 'lowercase letter', 'LOWERCASE-LETTER', 'll']) {
            assert.strictEqual(pinned(String.raw`\p{${name}}`), lowercase, name);
        }
        assert.strictEqual(pinned(String.raw`\p{Letter}`), pinned(String.raw`\p{L}`));
        assert.strictEqual(pinned(String.raw`\p{Hani}`), pinned(String.raw`\p{Han}`));
    });

    test('reads each name as the class JavaScript gives it', () => {
        // A character of each subclass, none of which has moved since
        // Unicode 6.0, read by each name the pinned way and the runtime's.
        const samples = ['A', 'a', cp(0x1c5), cp(0x2b0), cp(0x5d0), cp(0x300), cp(0x903), cp(0x20dd), '1', cp(0x2160), cp(0xbd), '_', '-', '(', ')', cp(0xab), cp(0xbb), '!', '+', '$', '^', cp(0xa9), cp(0x4e00), ' '];
        const names = [
            ...['L', 'Letter', 'LC', 'Cased_Letter', 'Lu', 'Uppercase_Letter', 'Ll', 'Lowercase_Letter', 'Lt', 'Titlecase_Letter', 'Lm', 'Modifier_Letter', 'Lo', 'Other_Letter'],
            ...['M', 'Mark', 'Combining_Mark', 'Mn', 'Nonspacing_Mark', 'Mc', 'Spacing_Mark', 'Me', 'Enclosing_Mark'],
            ...['N', 'Number', 'Nd', 'Decimal_Number', 'Nl', 'Letter_Number', 'No', 'Other_Number'],
            ...['P', 'Punctuation', 'Pc', 'Connector_Punctuation', 'Pd', 'Dash_Punctuation', 'Ps', 'Open_Punctuation', 'Pe', 'Close_Punctuation'],
            ...['Pi', 'Initial_Punctuation', 'Pf', 'Final_Punctuation', 'Po', 'Other_Punctuation'],
            ...['S', 'Symbol', 'Sm', 'Math_Symbol', 'Sc', 'Currency_Symbol', 'Sk', 'Modifier_Symbol', 'So', 'Other_Symbol', 'Han', 'Hani'],
        ];
        for (const name of names) {
            const { pattern } = new library.SplitPreTokenizer({ type: 'Split', pattern: { Regex: pinned(String.raw`\p{${name}}`) }, behavior: 'Isolated', invert: false });
            assert.ok(pattern, name);
            const pinnedClass = new RegExp(`^(?:${pattern.source})$`, 'u');
            const runtimeClass = new RegExp(String.raw`^\p{${name.startsWith('Han') ? `Script=${name}` : name}}$`, 'u');
            const read = (member: RegExp): string => samples.filter(sample => member.test(sample)).map(shown).join(' ');
            assert.strictEqual(read(pinnedClass), read(runtimeClass), name);
        }
    });

    test('writes a letter or digit opening a class body as an escape, which an escape before it cannot take', () => {
        // Bare, the 0 that opens N's ranges would follow the \0 and make it
        // a decimal escape JavaScript refuses.
        const pieces = splitter(pinned(String.raw`[\0\p{N}]+`))(`a${cp(0, 0x31, NEW_IN_16.Nd[0], NEW_IN_17.Nd[0])}b`);
        assert.deepStrictEqual(pieces.map(shown), ['a', shown(cp(0, 0x31, NEW_IN_16.Nd[0])), shown(`${cp(NEW_IN_17.Nd[0])}b`)]);
    });

    test('keeps a hyphen beside a property a literal, as it was', () => {
        // Each property is written out where it stands: put before the rest
        // of its class, or after, it would join a hyphen into a range.
        const rust: [string, string[]][] = [
            [String.raw`[\p{N}-]+`, ['1-', '+', '2', 'x']],
            [String.raw`[-\p{N}]+`, ['1-', '+', '2', 'x']],
            [String.raw`[-+\p{N}]+`, ['1-+2', 'x']],
            [String.raw`[+\p{N}-]+`, ['1-+2', 'x']],
        ];
        for (const [source, pieces] of rust) {
            assert.deepStrictEqual(splitter(pinned(source))('1-+2x'), pieces, source);
        }
        // Lt's last code point stands alone: written before the hyphen, it
        // would open a range.
        assert.deepStrictEqual(splitter(pinned(String.raw`[-+\p{Lt}]+`))(`${cp(0x1c5)}-+x`).map(shown), [shown(`${cp(0x1c5)}-+`), 'x']);
    });

    test("folds s and k inside (?i:…) onto the characters outside ASCII Oniguruma folds them with", () => {
        // After an x, which no match takes: text that does not match at all
        // is one piece as well.
        const suffix = splitter(pinned(`(?i:'s|'k)`));
        for (const folded of ["'s", "'S", `'${cp(LONG_S)}`, "'k", "'K", `'${cp(KELVIN)}`]) {
            assert.deepStrictEqual(suffix(`x${folded}`).map(shown), ['x', shown(folded)], shown(folded));
        }
        assert.deepStrictEqual(suffix(`x'${cp(LONG_S, KELVIN)}`).map(shown), ['x', shown(`'${cp(LONG_S)}`), shown(cp(KELVIN))]);
        assert.deepStrictEqual(suffix(`x'${cp(KELVIN, LONG_S)}`).map(shown), ['x', shown(`'${cp(KELVIN)}`), shown(cp(LONG_S))]);
    });

    test('says what text it can split otherwise', () => {
        assert.deepStrictEqual(pinPattern(String.raw`[a-z]+|\s+(?!\S)`), { pattern: String.raw`[a-z]+|\s+(?!\S)`, readsClasses: false, folds: [] });
        assert.deepStrictEqual(pinPattern("(?i:'s|'t)"), { pattern: `(?i:'[sS${String.raw`\x{17f}`}]|'t)`, readsClasses: false, folds: [LONG_S] });
        assert.deepStrictEqual(pinPattern("(?i:'K|'S)")?.folds, [LONG_S, KELVIN]);
        assert.deepStrictEqual(pinPattern(String.raw`\p{N}`)?.readsClasses, true);
        assert.deepStrictEqual(pinPattern(String.raw`\p{N}`)?.folds, []);
    });

    test('folds to the end of (?i:…), across the groups inside it, and inside a group', () => {
        const long = String.raw`\x{17f}`;
        assert.deepStrictEqual(pinPattern("(?i:(?:'re|'ve)|'s)"), { pattern: `(?i:(?:'re|'ve)|'[sS${long}])`, readsClasses: false, folds: [LONG_S] });
        assert.deepStrictEqual(pinPattern("(?:(?i:'s)|'s)"), { pattern: `(?:(?i:'[sS${long}])|'s)`, readsClasses: false, folds: [LONG_S] });
        assert.deepStrictEqual(pinPattern(String.raw`(?i:\s?'s)`)?.pattern, `(?i:${String.raw`\s`}?'[sS${long}])`, 'with a caseless escape');
    });

    test('copies group openings, quantifiers and escapes as they are', () => {
        const source = String.raw`(?<word>\p{L}+)(?=\s)|(?<!x)(?:\x{41}|\x42|\t)+(?>\.){1,3}`;
        const result = pinned(source);
        assert.ok(result.startsWith('(?<word>['), result.slice(0, 20));
        assert.ok(result.endsWith(String.raw`]+)(?=\s)|(?<!x)(?:\x{41}|\x42|\t)+(?>\.){1,3}`), result.slice(-60));
    });

    test('copies a character past U+FFFF whole, in a class or not', () => {
        const [first, last] = [cp(0x1f600), cp(0x1f602)];
        assert.ok(pinned(`${first}+|${String.raw`\p{L}+`}`).startsWith(`${first}+|[`));
        assert.ok(pinned(`[${first}-${last}]+|${String.raw`\p{L}+`}`).startsWith(`[${first}-${last}]+|[`));
    });

    test('unites the properties of a class, one inside another too', () => {
        assert.strictEqual(pinned(String.raw`[\p{L}\p{Ll}]`), pinned(String.raw`[\p{L}]`));
        assert.strictEqual(pinned(String.raw`[\p{Ll}\p{L}]`), pinned(String.raw`[\p{L}]`));
    });

    test('leaves as it is a pattern it cannot read as Rust does', () => {
        const refused = [
            String.raw`\w+`,
            String.raw`\W`,
            String.raw`\d`,
            String.raw`\D`,
            String.raw`\bx`,
            String.raw`\Bx`,
            String.raw`[[:alpha:]]`,
            String.raw`[[.a.]\p{L}]`,
            String.raw`[[=a=]\p{L}]`,
            String.raw`\p{Greek}`,
            String.raw`\pL`,
            String.raw`(?<n>\p{L})\k<n>`,
            String.raw`\p{L}\g<0>?`,
            '(?i)s',
            '(?x: a)',
            '(?#note)a',
            '(?i:[a-z])',
            `(?i:${cp(0xe9)})`,
            String.raw`(?i:\x{73})`,
            String.raw`(?i:\p{L})`,
            String.raw`(?i:'s|\d)`,
            String.raw`(?i:'s|\w)`,
            `(?i:'s|\\${cp(0xe9)})`,
            'a\\',
            '[abc',
        ];
        for (const source of refused) {
            assert.strictEqual(pinPattern(source), undefined, shown(source));
        }
    });
});

suite('unsettledIn', () => {
    test("finds the code points a runtime's Unicode classes otherwise than 16.0, and the folded two", () => {
        const sixteen = unsettledIn('16.0');
        assert.ok(sixteen.test(cp(LONG_S)) && sixteen.test(cp(KELVIN)));
        assert.ok(!sixteen.test(`abc${cp(NEW_IN_17.Ll, NEW_IN_16.Ll)}`));

        const seventeen = unsettledIn('17.0');
        assert.ok(seventeen.test(cp(NEW_IN_17.Ll)) && seventeen.test(cp(0x295)), "17.0's new letter, and U+0295, Ll in 16.0 and Lo in 17.0");
        assert.ok(!seventeen.test(`abc${cp(NEW_IN_16.Ll)}`));

        const fifteen = unsettledIn('15.1');
        assert.ok(fifteen.test(cp(NEW_IN_16.Ll)) && fifteen.test(cp(0x1171e)), "16.0's new letter, and U+1171E, Mn in 15.1 and Mc in 16.0");
        assert.ok(!fifteen.test(`abc${cp(NEW_IN_17.Ll)}`));

        const eighteen = unsettledIn('18.0');
        assert.ok(eighteen.test(cp(0x558)) && eighteen.test(cp(NEW_IN_17.Ll)), "18.0's new U+0558, and 17.0's new letter, both Cn to 16.0");
        assert.ok(!eighteen.test(`abc${cp(NEW_IN_16.Ll)}`));

        for (const version of ['19.0', undefined]) {
            const unknown = unsettledIn(version);
            assert.ok(unknown.test(cp(0xe9)) && !unknown.test('abc'), String(version));
            assert.ok(unknown.test(cp(NEW_IN_17.Nd[0])) && unknown.test(cp(0x10ffff)), `${String(version)}, past U+FFFF`);
        }
    });

    test('takes only the folds a pattern makes, and the tables only where it reads classes', () => {
        const classesOnly = unsettledIn('17.0', [], true);
        assert.ok(classesOnly.test(cp(NEW_IN_17.Ll)) && !classesOnly.test(cp(LONG_S, KELVIN)));

        const foldOnly = unsettledIn('17.0', [LONG_S], false);
        assert.ok(foldOnly.test(cp(LONG_S)) && !foldOnly.test(cp(KELVIN, NEW_IN_17.Ll)));
        assert.ok(!unsettledIn('19.0', [], false).test(cp(0xe9, NEW_IN_17.Ll)), 'no tables needed, whatever the version');
        assert.ok(!unsettledIn('16.0', [], true).test(cp(0xe9, NEW_IN_17.Ll, LONG_S)), 'nothing reads otherwise under 16.0');
    });

    test("covers every code point this runtime's own tables class otherwise than Unicode 16.0", function () {
        // The guard is only as good as the tables: run in each runtime the
        // suite runs in, it checks them against the runtime's own regexes.
        this.timeout(60_000);
        const version = process.versions.unicode;
        // A table for every version a supported VS Code runs; one newer than
        // the newest table reads anything outside ASCII as unsettled.
        const newest = Math.max(...Object.keys(UNSETTLED).map(Number));
        assert.ok(version === undefined || version === '16.0' || version in UNSETTLED || Number(version) > newest, `no table for Unicode ${version}`);
        const guard = unsettledIn(version);
        const all: string[] = [];
        for (let start = 0; start <= 0x10ffff; start += 0x1000) {
            const points: number[] = [];
            for (let c = start; c < start + 0x1000 && c <= 0x10ffff; c++) {
                if (c < 0xd800 || c > 0xdfff) {
                    points.push(c);
                }
            }
            all.push(String.fromCodePoint(...points));
        }
        const text = all.join('');
        const BACKSLASH = '\\';
        const missed: string[] = [];
        for (const [name, ranges] of Object.entries(CLASSES_16)) {
            const runtime = new Set<number>();
            for (const match of text.matchAll(new RegExp(`${BACKSLASH}p{${name === 'Han' ? 'Script=Han' : name}}`, 'gu'))) {
                runtime.add(match[0].codePointAt(0) ?? -1);
            }
            const sixteen = new Set<number>();
            for (const item of ranges ? ranges.split(',') : []) {
                const [a, b = a] = item.split('-').map(hex => parseInt(hex, 16));
                for (let c = a; c <= b; c++) {
                    sixteen.add(c);
                }
            }
            for (const c of [...runtime].filter(c => !sixteen.has(c)).concat([...sixteen].filter(c => !runtime.has(c)))) {
                if (!guard.test(String.fromCodePoint(c))) {
                    missed.push(`${name} U+${c.toString(16).toUpperCase()}`);
                }
            }
        }
        assert.deepStrictEqual(missed.slice(0, 20), [], `${missed.length} missed, under Unicode ${version}`);
    });
});

suite('CodePointSet', () => {
    test('finds a code point as a u regex class of the same ranges does', () => {
        // At and around each set's least code point, before which it skips
        // the text, and the bitset's end at U+40000; whole words of the
        // bitset; surrogates, alone or paired, from the first high surrogate
        // to the last, low ones in a row, and pairs cut by the text's end.
        const sets: [number, number][][] = [
            [[0x0, 0x20]],
            [[0x1, 0x1f]],
            [[0x41, 0x41]],
            [[0x7f, 0x7f]],
            [[0x80, 0x80]],
            [[0xe9, 0xe9], [0x2000, 0x20ff]],
            [[0x2400, 0x241e]],
            [[0xff, 0xff]],
            [[0x100, 0x100], [0x1f600, 0x1f600]],
            [[0x10000, 0x10000], [0x103ff, 0x103ff]],
            [[0x17f, 0x17f], [0x212a, 0x212a]],
            [[0xd800, 0xdbff]],
            [[0xdc00, 0xdfff]],
            [[0x3ffff, 0x40000], [0xe0001, 0xe0001], [0x10fffe, 0x10ffff]],
            [[0xe0001, 0xe0001]],
            [[0x80, 0x10ffff]],
            [],
        ];
        const points = [
            ...[0x0, 0x1, 0x1f, 0x20, 0x41, 0x7f, 0x80, 0xe9, 0xff, 0x100, 0x17f, 0x1fff, 0x2000, 0x2010, 0x20ff, 0x2100, 0x212a, 0x2400, 0x241e, 0x241f, 0xffff],
            ...[0x10000, 0x103ff, 0x1f600, 0x1f601, 0x3fffe, 0x3ffff, 0x40000, 0x40001, 0xe0000, 0xe0001, 0x10fffd, 0x10fffe, 0x10ffff],
        ];
        const texts = [
            '',
            'abc',
            ...points.map(point => `x${cp(point)}y`),
            ...points.map(point => cp(point)),
            cp(0xd800),
            `x${cp(0xdbff)}`,
            `${cp(0xdc00)}x`,
            `${cp(0xdc00)}${cp(0xdc00)}`,
            `${cp(0xdc00)}${cp(0xdfff)}`,
            `${cp(0xd83d)}${cp(0xd83d, 0xde00)}`,
            `${cp(0xde00)}${cp(0xd83d)}`,
            `${'a'.repeat(40)}${cp(0xe9)}${'b'.repeat(40)}${cp(0x20ff)}`,
        ];
        const escape = (point: number): string => `${'\\'}u{${point.toString(16)}}`;
        for (const ranges of sets) {
            const set = new CodePointSet(ranges);
            const regex = ranges.length > 0 ? new RegExp(`[${ranges.map(([a, b]) => `${escape(a)}-${escape(b)}`).join('')}]`, 'gu') : /(?!)/gu;
            for (const text of texts) {
                const label = `${shown(ranges.map(([a, b]) => `${a.toString(16)}-${b.toString(16)}`).join())} in ${shown(text)}`;
                regex.lastIndex = 0;
                assert.strictEqual(set.test(text), regex.test(text), label);
                // Where the next one stands, from the start of each code point.
                for (let from = 0; from <= text.length; from += (text.codePointAt(from) ?? 0) > 0xffff ? 2 : 1) {
                    regex.lastIndex = from;
                    assert.strictEqual(set.indexIn(text, from), regex.exec(text)?.index ?? -1, `${label} from ${from}`);
                }
            }
        }
    });
});

suite('nfcAsUnicode9', () => {
    test("composes and reorders as Rust's NFC does, which has Unicode 9.0's tables", () => {
        // Rust tokenizers 0.22.2's NFC normalizer, for the same strings.
        const rust: [number[], number[]][] = [
            [[0x11935, 0x11930], [0x11935, 0x11930]],
            [[0x61, 0x1abf, 0x301], [0x61, 0x1abf, 0x301]],
            [[0x65, 0x301, 0x11935, 0x11930, 0x61, 0x308], [0xe9, 0x11935, 0x11930, 0xe4]],
            [[0x1acf, 0x61, 0x301, 0x897], [0x1acf, 0xe1, 0x897]],
            [[0x41, 0x30a, 0x1acf, 0x316], [0xc5, 0x1acf, 0x316]],
            [[0x41, 0x316, 0x30a, 0x65, 0x301], [0xc5, 0x316, 0xe9]],
            // The runtime reorders the first, without composing: its NFC
            // changes the text, but not its length.
            [[0x78, 0x301, 0x1abf], [0x78, 0x301, 0x1abf]],
            [[0x61, 0x308, 0x1abf], [0xe4, 0x1abf]],
            // Two in a row before a mark the runtime would move before them;
            // one at or past U+D800, then text NFC changes; and after the
            // last, text that NFC makes longer.
            [[0x1abf, 0x1abf, 0x64c], [0x1abf, 0x1abf, 0x64c]],
            [[0x61, 0x1ac0, 0x1abf, 0x316, 0x64c], [0x61, 0x1ac0, 0x1abf, 0x64c, 0x316]],
            [[0xffff, 0x65, 0x301], [0xffff, 0xe9]],
            [[0xfdd0, 0x65, 0x301], [0xfdd0, 0xe9]],
            [[0x1abf, 0x344], [0x1abf, 0x308, 0x301]],
        ];
        for (const [input, output] of rust) {
            assert.strictEqual(shown(nfcAsUnicode9(cp(...input))), shown(cp(...output)), shown(cp(...input)));
        }
    });

    test("leaves as they are the 175 strings Rust's NFC leaves and the runtime's of Unicode 17.0 changes", () => {
        // A mark 9.0 does not know between α and U+0345, and the
        // decomposition of a composite holding a code point 9.0 does not
        // know: each of the barriers' ranges a runtime reads otherwise.
        const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'nfc-unicode9.json'), 'utf8')) as { between: number[][]; decomposed: number[][] };
        const texts = [...fixture.between, ...fixture.decomposed].map(points => cp(...points));
        assert.strictEqual(texts.length, 175);
        const changed = texts.filter(text => nfcAsUnicode9(text) !== text);
        assert.deepStrictEqual(changed.slice(0, 5).map(shown), [], `${changed.length} changed`);
    });
});

/** The library itself, as hfEncoder hands it to pinToRustUnicode. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const library = require('@huggingface/tokenizers') as TokenizersLibrary & { SplitPreTokenizer: new (config: unknown) => SplitLike };

/**
 * `pattern`, a copy of it where it is a RegExp, which the library may run
 * again, its exec failing once called more often than a split of `text` can
 * need, so that a loop that never ends fails.
 */
function bounded(pattern: Matcher, text: string): Matcher {
    const target = pattern instanceof RegExp ? new RegExp(pattern.source, pattern.flags) : pattern;
    const prototype = Object.getPrototypeOf(target) as Matcher;
    let calls = 0;
    target.exec = (input: string): RegExpExecArray | null => {
        if (++calls > text.length + 2) {
            throw new Error(`exec called ${calls} times on ${text.length} code units`);
        }
        return prototype.exec.call(target, input);
    };
    return target;
}

/**
 * Each call `run` makes to `method` of `target`, a prototype, with what it is
 * called on and its first argument, and what `run` returns. `instead`, where
 * given, runs in the method's place.
 */
function callsTo<T, S = unknown>(
    target: object,
    method: string,
    run: () => T,
    instead?: (self: S, arg: string, original: (arg: string) => unknown) => unknown,
): [{ self: S; arg: string }[], T] {
    const descriptor = Object.getOwnPropertyDescriptor(target, method);
    assert.ok(descriptor, method);
    const original = descriptor.value as (this: S, arg: string) => unknown;
    const calls: { self: S; arg: string }[] = [];
    Object.defineProperty(target, method, {
        ...descriptor,
        value(this: S, arg: string): unknown {
            calls.push({ self: this, arg });
            return instead ? instead(this, arg, input => original.call(this, input)) : original.call(this, arg);
        },
    });
    try {
        const result = run();
        return [calls, result];
    } finally {
        Object.defineProperty(target, method, descriptor);
    }
}

suite('splitByMatches', () => {
    const isolated = (regex: string, invert = false): SplitLike => new library.SplitPreTokenizer({ type: 'Split', pattern: { Regex: regex }, behavior: 'Isolated', invert });

    test("splits as the library's Split does, on the regex it compiled, and keeps the matches as an inverted one does", () => {
        // Matches and the text between, before and after them; empty
        // matches, which move on by a code point: one code unit up to
        // U+FFFF, a lone surrogate's too, and two past it.
        const emoji = cp(0x1f600);
        const cases: [string, string[]][] = [
            ['s*', [`as${emoji}ss${emoji}`, emoji, '', 'sss', `${cp(0xd800)}a`, `x${cp(0xdc00)}s${cp(LONG_S)}`, `a${cp(0xff0c)}s`, `${cp(0xffff)}a`, `${cp(0x10000)}a`]],
            [String.raw`\p{L}*`, [`${cp(0xd800)}a`, `1${cp(0xdbff)}${emoji}b`]],
            [String.raw`\p{N}+`, ['ab12cd3', '12', 'x', `${emoji}1${emoji}`]],
            [String.raw`(\p{N})+`, ['ab12cd3']],
            ['(?=a)', ['banana', 'a']],
            [String.raw`\s+(?!\S)|\s+`, ['a  b \n c  ']],
        ];
        for (const [regex, texts] of cases) {
            const [split, kept] = [isolated(regex), isolated(regex, true)];
            assert.ok(split.pattern && kept.pattern, regex);
            for (const text of texts) {
                const label = `${regex} on ${shown(text)}`;
                assert.deepStrictEqual(splitByMatches(text, bounded(split.pattern, text)).map(shown), split.pre_tokenize_text(text).map(shown), label);
                assert.deepStrictEqual(matchesOf(text, bounded(kept.pattern, text)).map(shown), kept.pre_tokenize_text(text).map(shown), `inverted, ${label}`);
            }
        }
    });

    test('starts at the beginning, wherever the regex was left', () => {
        const { pattern } = isolated(String.raw`\p{N}+`);
        assert.ok(pattern);
        pattern.lastIndex = 4;
        assert.deepStrictEqual(splitByMatches('ab12cd3', pattern), ['ab', '12', 'cd', '3']);
        pattern.lastIndex = 4;
        assert.deepStrictEqual(matchesOf('ab12cd3', pattern), ['12', '3']);
    });
});

suite('alternation', () => {
    // An optional run of q, which no text here holds, makes an alternative
    // so long that no two fit in one regex V8 optimizes.
    const long = (alternative: string): string => `(?:${'q'.repeat(12_000)})?${alternative}`;
    const emoji = cp(0x1f600);

    test('parts a regex past what V8 optimizes, matching as it does whole', () => {
        // Matches where the last one ended, and after text no part matches;
        // two parts matching at one position, empty matches, a lookbehind.
        const regexes = [
            [long('ab'), long('a'), String.raw`(?<=b)c|\p{N}+|(?=x)|$`],
            [long(String.raw`\p{L}+`), long('[^a]'), long('')],
            [String.raw`\s+`, long(String.raw`\p{N}{1,3}`), long(`${emoji}+`)],
            // Empty alternatives, last, between two and first.
            [long('ab'), long('c'), ''],
            [long('ab'), '', long('c')],
            ['', long('ab'), long('c')],
        ];
        const texts = ['', 'ab', 'a', 'xa ab', 'bc1x', 'zzz', 'aab', 'xyab', `a${emoji}x1`, 'abab12x', `${emoji}${emoji} 12345 ab`, ` ${'q'.repeat(3)}`, `bc${cp(0xd800)}x`];
        for (const alternatives of regexes) {
            const regex = new RegExp(alternatives.join('|'), 'gu');
            const parted = alternation(regex);
            assert.ok(parted, 'parted');
            for (const text of texts) {
                const label = `${shown(alternatives.map(a => a.replace(/\(\?:q+\)\?/, '…')).join('|'))} on ${shown(text)}`;
                assert.deepStrictEqual(splitByMatches(text, bounded(parted, text)).map(shown), splitByMatches(text, regex).map(shown), label);
                assert.deepStrictEqual(matchesOf(text, bounded(parted, text)).map(shown), (text.match(regex) ?? []).filter(Boolean).map(shown), label);
            }
        }
    });

    test('matches as the regex does whole, searching from any lastIndex but one inside a surrogate pair', () => {
        // From each position in order, then back, and past the end; from one
        // where no part matches, but an alternative does at the end.
        const regex = new RegExp([long('ab'), long('a'), String.raw`(?<=b)c|\p{N}+|(?=x)|$`].join('|'), 'gu');
        const parted = alternation(regex);
        assert.ok(parted);
        const found = (matcher: Matcher, text: string, at: number): string => {
            matcher.lastIndex = at;
            const match = matcher.exec(text);
            return `${match === null ? 'none' : `${shown(match[0])}@${match.index}`}, then ${matcher.lastIndex}`;
        };
        const inPair = (text: string, at: number): boolean => (text.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(at) & 0xfc00) === 0xdc00;
        for (const text of ['', 'ab', 'zzz', 'xa ab', 'bc1x', `a${emoji}x1`, `${emoji}${emoji} 12 ab`, `bc${cp(0xd800)}x${cp(0xdc00)}`]) {
            const starts = [...Array(text.length + 2).keys()].filter(at => !inPair(text, at));
            for (const at of [...starts, ...[...starts].reverse()]) {
                assert.strictEqual(found(parted, text, at), found(regex, text, at), `${shown(text)} from ${at}`);
            }
        }
    });

    test('finds each match afresh for a search started over, or on another text', () => {
        // Neither part matches where the search starts, so each looks ahead.
        const parted = alternation(new RegExp(`${long('ab')}|${long('c')}`, 'gu'));
        assert.ok(parted);
        const found = (text: string): string => {
            const match = parted.exec(text);
            return match === null ? 'none' : `${match[0]}@${match.index}`;
        };
        assert.deepStrictEqual([found('xxab c'), found('xxab c')], ['ab@2', 'c@5']);
        parted.lastIndex = 0;
        assert.strictEqual(found('xxab c'), 'ab@2', 'started over');
        assert.strictEqual(found('xxab  '), 'none', 'on another text');
    });

    test("holds no text once a part throws, as one out of V8's backtracking stack does", () => {
        // The first search finds both parts' next matches and keeps them; the
        // next, from where the first match ended, throws.
        const parted = alternation(new RegExp(`${long('ab')}|${long('c')}`, 'gu'));
        assert.ok(parted);
        // The text it holds: its own, or the one a kept match holds.
        const held = (): unknown => {
            const { text, next } = parted as unknown as { text?: string; next: (RegExpExecArray | null | undefined)[] };
            return text ?? next.find(match => match)?.input;
        };
        for (const sticky of [true, false]) {
            parted.lastIndex = 0;
            assert.strictEqual(parted.exec('xxab c')?.index, 2);
            assert.strictEqual(held(), 'xxab c', 'kept while the search goes on');
            const throwing = (self: RegExp, arg: string, original: (arg: string) => unknown): unknown => {
                if (self.sticky === sticky) {
                    throw new RangeError('Maximum call stack size exceeded');
                }
                return original(arg);
            };
            assert.throws(() => callsTo(RegExp.prototype, 'exec', () => parted.exec('xxab c'), throwing), RangeError);
            assert.deepStrictEqual([held(), parted.lastIndex], [undefined, 0], sticky ? 'a part tried where the last match ended' : 'a part searching ahead');
        }
    });

    test('finds the alternatives at the top level only', () => {
        // Not at a | in a group or a class, escaped, or after an escape a
        // class holds; at one after an escaped backslash.
        const source = String.raw`a|[|(]|\||(b|c)|[\]|]x|\\|(?<n>d)|e`;
        assert.deepStrictEqual(alternativesOf(source), ['a', '[|(]', String.raw`\|`, '(b|c)', String.raw`[\]|]x`, String.raw`\\`, '(?<n>d)', 'e']);
        assert.deepStrictEqual(alternativesOf(String.raw`\d[|]|x`), [String.raw`\d[|]`, 'x']);
        assert.deepStrictEqual([alternativesOf('a|'), alternativesOf('a||b'), alternativesOf('|a')], [['a', ''], ['a', '', 'b'], ['', 'a']]);
        assert.strictEqual(alternativesOf(String.raw`(a)|\1`), undefined);
        assert.strictEqual(alternativesOf(String.raw`(?<n>a)|\k<n>`), undefined);
    });

    test('parts a regex only between its own alternatives', () => {
        // Neither a | nor a ( in a class, nor an escaped one, parts it.
        const regex = new RegExp(`${long(String.raw`[|(]+`)}|${long(String.raw`\|\(|x`)}|${long('[)]')}`, 'gu');
        const parted = alternation(regex);
        assert.ok(parted);
        for (const text of ['a|(b', '|(x)', 'x((|']) {
            assert.deepStrictEqual(splitByMatches(text, bounded(parted, text)), splitByMatches(text, regex), text);
        }
    });

    test('leaves a regex it cannot part as it is', () => {
        const unparted = [
            new RegExp('ab|a', 'gu'),
            new RegExp(`(?:${long('a')}|${long('b')})`, 'gu'),
            new RegExp(`(a)${long('')}|${long(String.raw`\1`)}`, 'gu'),
            new RegExp(`(?<x>a)${long('')}|${long(String.raw`\k<x>`)}`, 'gu'),
            new RegExp(`${long('a')}|${long('b')}`, 'g'),
            new RegExp(`${long('a')}|${long('b')}`, 'u'),
            new RegExp(`${long('a')}|${long('b')}`, 'guy'),
        ];
        for (const regex of unparted) {
            assert.strictEqual(alternation(regex), undefined, `${regex.source.length}, ${regex.flags}`);
        }
    });
});

suite('pinToRustUnicode', () => {
    /** One step of a pre-tokenizer config, as the stand-in reads it. */
    interface Step {
        type: string;
        pattern?: { Regex?: string };
    }

    /**
     * A stand-in for the library that records what it is asked to build, and
     * which step splits which piece with what options: a Split step splits at
     * `|`, unless `fails` gives an error to throw instead. It cannot build
     * the steps `failToBuild` names, or any where it is true, and counts
     * every step it is asked to build, built or not.
     */
    function fakeLibrary(options: { failToBuild?: boolean | ((steps: Step[]) => boolean); fails?: (step: string, piece: string) => Error | undefined } = {}) {
        const built: Step[][] = [];
        const ran: { step: string; text: string; options: unknown }[] = [];
        const asked = { steps: 0 };
        class PreTokenizer {
            pre_tokenize_text(text: string, options?: unknown): string[] {
                void options;
                return [text];
            }
            pre_tokenize(text: string | string[], options?: unknown): string[] {
                return (Array.isArray(text) ? text : [text]).flatMap(piece => this.pre_tokenize_text(piece, options));
            }
        }
        class Normalizer {
            constructor(readonly config: unknown) {}
            normalize(text: string): string {
                return text;
            }
        }
        class SequencePreTokenizer extends PreTokenizer {
            private readonly steps: Step[];
            constructor(config: unknown) {
                super();
                this.steps = (config as { pretokenizers: Step[] }).pretokenizers;
                asked.steps += this.steps.length;
                if (typeof options.failToBuild === 'function' ? options.failToBuild(this.steps) : options.failToBuild) {
                    throw new SyntaxError('no');
                }
                built.push(this.steps);
            }
            override pre_tokenize_text(text: string, given?: unknown): string[] {
                return this.steps.reduce<string[]>((pieces, step) => pieces.flatMap(piece => {
                    const name = step.pattern?.Regex ?? step.type;
                    ran.push({ step: name, text: piece, options: given });
                    const error = options.fails?.(name, piece);
                    if (error) {
                        throw error;
                    }
                    return step.type === 'Split' ? piece.split('|').filter(Boolean) : [piece];
                }), [text]);
            }
        }
        const lib: TokenizersLibrary = { PreTokenizer, Normalizer, SequencePreTokenizer };
        return { lib, built, ran, asked };
    }

    const original: PreTokenizerLike = {
        pre_tokenize_text: (text: string): string[] => ['original', text],
        pre_tokenize: (text: string | string[]): string[] => (Array.isArray(text) ? text : [text]).flatMap(piece => ['original', piece]),
    };
    const nfc = { normalize: (text: string): string => text.normalize('NFC') };
    const sequence = (...regexes: string[]) => ({
        type: 'Sequence',
        pretokenizers: [...regexes.map(regex => ({ type: 'Split', pattern: { Regex: regex } })), { type: 'ByteLevel' }],
    });
    /** A Split, Metaspace writing U+017F, and a Split folding it: a pre-tokenizer every text takes pinned. */
    const writing = (first: string, last: string): StepJSON => ({
        type: 'Sequence',
        pretokenizers: [{ type: 'Split', pattern: { Regex: first } }, { type: 'Metaspace', replacement: cp(LONG_S) }, { type: 'Split', pattern: { Regex: last } }],
    });

    test('runs any text that cannot split otherwise through its steps as they are, and builds each set of steps on first need', () => {
        const { lib, built, ran } = fakeLibrary();
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        const regex = "(?i:'s)|\\p{L}+";
        pinToRustUnicode(lib, tokenizer, { pre_tokenizer: sequence(regex) });
        const names = (): string[][] => built.map(steps => steps.map(step => step.pattern?.Regex ?? step.type));
        assert.strictEqual(built.length, 0, 'nothing built before a text needs it');
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text("it's|ab"), ["it's", 'ab']);
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text('he|is'), ['he', 'is']);
        // Each step built alone, once.
        assert.deepStrictEqual(names(), [[regex], ['ByteLevel']]);
        assert.deepStrictEqual(ran.map(r => r.step), [regex, 'ByteLevel', 'ByteLevel', regex, 'ByteLevel', 'ByteLevel']);

        ran.length = 0;
        const folded = `it'${cp(LONG_S)}`;
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text(folded).map(shown), [shown(folded)]);
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text(`he'${cp(LONG_S)}`).map(shown), [shown(`he'${cp(LONG_S)}`)]);
        // Then each step alone again, the Split's pinned twin beside it, once.
        assert.deepStrictEqual(names(), [[regex], ['ByteLevel'], [regex], [pinned(regex)], ['ByteLevel']]);
        assert.deepStrictEqual(ran.map(r => r.step), [pinned(regex), 'ByteLevel', pinned(regex), 'ByteLevel']);
        tokenizer.pre_tokenizer.pre_tokenize_text("it's");
        assert.strictEqual(built.length, 5, 'nothing built again');
    });

    test("takes each step's pinned twin for every piece of a text it could split otherwise", () => {
        // A step that folds, then one that reads classes. Characters new in
        // 16.0 and in 17.0: one of them is classed otherwise by every runtime
        // but one of Unicode 16.0.
        const { lib, ran } = fakeLibrary();
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        const [fold, letters] = ["(?i:'s)", String.raw`\p{L}+`];
        pinToRustUnicode(lib, tokenizer, { pre_tokenizer: sequence(fold, letters) });
        const moved = `ab${cp(NEW_IN_16.Ll, NEW_IN_17.Ll)}`;
        const folded = `it'${cp(LONG_S)}`;
        const byStep = (step: string) => ran.filter(r => r.step === step).map(r => shown(r.text));
        const texts = process.versions.unicode === '16.0' ? [`${folded}|xyz`] : [`${folded}|xyz`, `${moved}|xyz`];
        for (const text of texts) {
            ran.length = 0;
            tokenizer.pre_tokenizer.pre_tokenize_text(text);
            assert.deepStrictEqual(byStep(pinned(fold)), [shown(text)], `the folding step, on ${shown(text)} whole`);
            assert.deepStrictEqual(byStep(pinned(letters)), text.split('|').map(shown), `the other, on each piece of ${shown(text)}`);
            assert.deepStrictEqual([...byStep(fold), ...byStep(letters)], []);
        }

        // The other way round, the last step folding only: a text holding a
        // character the first classes otherwise takes them too.
        const reversed = fakeLibrary();
        const other = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(reversed.lib, other, { pre_tokenizer: sequence(letters, fold) }, '17.0');
        const text = `ab${cp(NEW_IN_17.Ll)}|xyz`;
        other.pre_tokenizer.pre_tokenize_text(text);
        const reversedBy = (step: string) => reversed.ran.filter(r => r.step === step).map(r => shown(r.text));
        assert.deepStrictEqual([reversedBy(pinned(letters)), reversedBy(pinned(fold))], [[shown(text)], text.split('|').map(shown)]);
    });

    test('takes a pinned twin only for the pieces that hold a code point it reads otherwise, where a step writes one', () => {
        // Metaspace writes U+017F, which the last step folds: every text
        // takes the pinned pre-tokenizer, the first step's twin the one that
        // holds U+017F, the last step's the pieces that hold it or a
        // character it classes otherwise.
        const { lib, ran } = fakeLibrary();
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        const [fold, last] = ["(?i:'s)", String.raw`(?i:'s)|\p{L}+`];
        pinToRustUnicode(lib, tokenizer, { pre_tokenizer: writing(fold, last) });
        const moved = `ab${cp(NEW_IN_16.Ll, NEW_IN_17.Ll)}`;
        const folded = `it'${cp(LONG_S)}`;
        const byStep = (step: string) => ran.filter(r => r.step === step).map(r => shown(r.text));
        tokenizer.pre_tokenizer.pre_tokenize_text(`${folded}|${moved}|xyz`);
        assert.deepStrictEqual(byStep(pinned(fold)), [shown(`${folded}|${moved}|xyz`)], 'the first step, on a text that holds U+017F');
        const twinned = process.versions.unicode === '16.0' ? [folded] : [folded, moved];
        assert.deepStrictEqual(byStep(pinned(last)), twinned.map(shown), "the last step's twin, on the pieces that hold one only");
        assert.deepStrictEqual(byStep(last), [moved, 'xyz'].filter(piece => !twinned.includes(piece)).map(shown));

        ran.length = 0;
        tokenizer.pre_tokenizer.pre_tokenize_text('ab|xyz');
        assert.deepStrictEqual([byStep(fold), byStep(last)], [['ab|xyz'], ['ab', 'xyz']], 'their own patterns, on a text that holds none');
        assert.deepStrictEqual([...byStep(pinned(fold)), ...byStep(pinned(last))], []);

        if (process.versions.unicode !== '16.0') {
            // The first step reads no class: its own pattern takes a text that
            // holds only a character the last step classes otherwise.
            ran.length = 0;
            tokenizer.pre_tokenizer.pre_tokenize_text(`${moved}|xyz`);
            assert.deepStrictEqual([byStep(fold), byStep(pinned(fold))], [[shown(`${moved}|xyz`)], []]);
            assert.deepStrictEqual([byStep(pinned(last)), byStep(last)], [[shown(moved)], ['xyz']]);
        }
    });

    test('searches a text for a code point a twin reads otherwise once, or each piece of a step that pins where every text takes them', () => {
        // The pre-tokenizer searches the text, which every twin then takes;
        // where it searches none, as a step writes U+017F, each step that
        // pins searches its pieces.
        const searches = (config: StepJSON, text: string): string[] => {
            const tokenizer = { pre_tokenizer: original, normalizer: null };
            pinToRustUnicode(fakeLibrary().lib, tokenizer, { pre_tokenizer: config });
            const [calls] = callsTo(CodePointSet.prototype, 'test', () => tokenizer.pre_tokenizer.pre_tokenize_text(text));
            return calls.map(call => shown(call.arg));
        };
        const [fold, letters] = ["(?i:'s)", String.raw`\p{L}+`];
        const folded = `it'${cp(LONG_S)}`;
        assert.deepStrictEqual(searches(sequence(fold, letters), `ab|${folded}`), [shown(`ab|${folded}`)]);
        assert.deepStrictEqual(searches(sequence(fold, letters), 'ab|cd'), ['ab|cd']);
        assert.deepStrictEqual(searches(writing(fold, `${fold}|${letters}`), 'ab|cd'), ['ab|cd', 'ab', 'cd']);
    });

    test("keeps the library's own pre-tokenizer where its steps cannot be built, or would pin nothing", () => {
        const failing = fakeLibrary({ failToBuild: true });
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(failing.lib, tokenizer, { pre_tokenizer: sequence("(?i:'s)") });
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text(`it'${cp(LONG_S)}`), ['original', `it'${cp(LONG_S)}`]);
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text("it's"), ['original', "it's"]);

        // A twin the library cannot build leaves only the text it would take
        // to the original.
        const twinFails = fakeLibrary({ failToBuild: steps => steps.some(step => step.pattern?.Regex === pinned("(?i:'s)")) });
        const partly = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(twinFails.lib, partly, { pre_tokenizer: sequence("(?i:'s)") });
        assert.deepStrictEqual(partly.pre_tokenizer.pre_tokenize_text(`it'${cp(LONG_S)}|a`), ['original', `it'${cp(LONG_S)}|a`]);
        assert.deepStrictEqual(partly.pre_tokenizer.pre_tokenize_text("it's|a"), ["it's", 'a']);
        // Each set of steps is asked for once, built or not: the twins' up to
        // the one that fails, then the steps as they are.
        assert.strictEqual(twinFails.asked.steps, 4);
        for (const text of [`he'${cp(LONG_S)}`, "he's", `we'${cp(LONG_S)}`]) {
            partly.pre_tokenizer.pre_tokenize_text(text);
        }
        assert.strictEqual(twinFails.asked.steps, 4, 'not asked for again');

        for (const regex of ['[a-z]+', String.raw`\w+`]) {
            const untouched = { pre_tokenizer: original, normalizer: null };
            pinToRustUnicode(fakeLibrary().lib, untouched, { pre_tokenizer: sequence(regex) });
            assert.strictEqual(untouched.pre_tokenizer, original, regex);
        }
    });

    test('pins the steps of a Sequence inside a Sequence, as the library runs them', () => {
        // As dropBeforeMerging wraps a pre-tokenizer, for a vocabulary that
        // lacks the symbol of a byte.
        const { lib, ran } = fakeLibrary();
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        const letters = String.raw`\p{L}+`;
        pinToRustUnicode(lib, tokenizer, { pre_tokenizer: { type: 'Sequence', pretokenizers: [sequence(letters), { type: 'Replace', content: '' }] } }, '17.0');
        tokenizer.pre_tokenizer.pre_tokenize_text(`ab${cp(NEW_IN_17.Ll)}|xyz`);
        assert.deepStrictEqual([...new Set(ran.map(r => r.step))], [pinned(letters), 'ByteLevel', 'Replace']);
    });

    test('hands every step the options it is given, on either path', () => {
        // Twins, and where every text takes the pinned pre-tokenizer, a step
        // that writes, and a step's own pattern beside its twin.
        const options = { section_index: 1 };
        const stepsRun = (config: StepJSON, text = `it'${cp(LONG_S)}|ab${cp(NEW_IN_17.Ll)}|xyz`): string[] => {
            const { lib, ran } = fakeLibrary();
            const tokenizer = { pre_tokenizer: original, normalizer: null };
            pinToRustUnicode(lib, tokenizer, { pre_tokenizer: config }, '17.0');
            tokenizer.pre_tokenizer.pre_tokenize_text(text, options);
            assert.ok(ran.every(r => r.options === options));
            return [...new Set(ran.map(r => r.step))];
        };
        const [fold, letters] = ["(?i:'s)", String.raw`\p{L}+`];
        assert.deepStrictEqual(stepsRun(sequence(fold, letters)), [pinned(fold), pinned(letters), 'ByteLevel']);
        assert.deepStrictEqual(stepsRun(sequence(fold, letters), 'ab|xyz'), [fold, letters, 'ByteLevel'], 'the steps as they are');
        const last = `${fold}|${letters}`;
        assert.deepStrictEqual(stepsRun(writing(fold, last)), [pinned(fold), 'Metaspace', pinned(last), last]);
    });

    test("keeps the library's reading of a piece its twin runs out of V8's backtracking stack on", () => {
        const letters = String.raw`\p{L}+`;
        const text = `ab${cp(NEW_IN_17.Ll)}!|xyz`;
        const failing = (error: Error) => fakeLibrary({ fails: (step, piece) => (step === pinned(letters) && piece.includes('!') ? error : undefined) });
        const { lib, ran } = failing(new RangeError('Maximum call stack size exceeded'));
        const tokenizer = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(lib, tokenizer, { pre_tokenizer: sequence(letters) }, '17.0');
        assert.deepStrictEqual(tokenizer.pre_tokenizer.pre_tokenize_text(text).map(shown), [shown(`ab${cp(NEW_IN_17.Ll)}!`), 'xyz']);
        const byStep = (step: string) => ran.filter(r => r.step === step).map(r => shown(r.text));
        assert.deepStrictEqual(byStep(pinned(letters)), [shown(text)], 'the twin, which fails');
        assert.deepStrictEqual(byStep(letters), [shown(text)], "then the library's own");

        const other = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(failing(new TypeError('a bug')).lib, other, { pre_tokenizer: sequence(letters) }, '17.0');
        assert.throws(() => other.pre_tokenizer.pre_tokenize_text(text), TypeError);

        // Where a step writes U+017F, the last step's twin takes only the
        // piece that holds a letter it classes otherwise, and fails on it.
        const last = `(?i:'s)|${letters}`;
        const writes = fakeLibrary({ fails: (step, piece) => (step === pinned(last) && piece.includes('!') ? new RangeError('Maximum call stack size exceeded') : undefined) });
        const written = { pre_tokenizer: original, normalizer: null };
        pinToRustUnicode(writes.lib, written, { pre_tokenizer: writing("(?i:'s)", last) }, '17.0');
        assert.deepStrictEqual(written.pre_tokenizer.pre_tokenize_text(text).map(shown), [shown(`ab${cp(NEW_IN_17.Ll)}!`), 'xyz']);
        const writtenBy = (step: string) => writes.ran.filter(r => r.step === step).map(r => shown(r.text));
        assert.deepStrictEqual(writtenBy(pinned(last)), [shown(`ab${cp(NEW_IN_17.Ll)}!`)], 'the twin, which fails');
        assert.deepStrictEqual(writtenBy(last), [shown(`ab${cp(NEW_IN_17.Ll)}!`), 'xyz'], "then the library's own, which takes the other piece too");
    });

    test('pre-tokenizes every text step by step where a step writes a character a later twin may read otherwise', () => {
        // Under a version the tables do not cover, every character outside
        // ASCII may be read otherwise, ByteLevel's and Metaspace's too; but
        // U+212A is none to a pattern that folds U+017F only, nor 17.0's new
        // letter to one that reads no class. Where every text takes the
        // twins, one that holds nothing they read otherwise builds them.
        const split: StepJSON = { type: 'Split', pattern: { Regex: String.raw`(?i:'s)|\p{L}+` } };
        const numbers: StepJSON = { type: 'Split', pattern: { Regex: String.raw`\p{N}+` } };
        const fold: StepJSON = { type: 'Split', pattern: { Regex: "(?i:'s)" } };
        const cases: [string, StepJSON[], boolean][] = [
            ['17.0', [{ type: 'Metaspace', replacement: cp(0x2581) }, split], false],
            ['17.0', [{ type: 'Metaspace', replacement: cp(LONG_S) }, split], true],
            ['17.0', [numbers, { type: 'Metaspace', replacement: cp(LONG_S) }, split], true],
            ['17.0', [{ type: 'Metaspace', replacement: cp(KELVIN) }, split], false],
            ['19.0', [numbers, split], false],
            ['17.0', [{ type: 'Metaspace', replacement: cp(0x2581), str_rep: cp(NEW_IN_17.Ll) }, split], true],
            ['17.0', [{ type: 'Replace', content: cp(NEW_IN_17.Ll) }, split], true],
            ['17.0', [{ type: 'Replace', content: cp(NEW_IN_17.Ll) }, fold], false],
            ['15.1', [{ type: 'Replace', content: cp(NEW_IN_17.Ll) }, split], false],
            ['19.0', [{ type: 'Metaspace', replacement: cp(0x2581) }, split], true],
            ['19.0', [{ type: 'ByteLevel' }, split], true],
            ['19.0', [split, { type: 'ByteLevel' }, { type: 'Metaspace', replacement: cp(0x2581) }], false],
        ];
        for (const [version, pretokenizers, stepByStep] of cases) {
            const { lib, built } = fakeLibrary();
            const tokenizer = { pre_tokenizer: original, normalizer: null };
            pinToRustUnicode(lib, tokenizer, { pre_tokenizer: { type: 'Sequence', pretokenizers } }, version);
            const label = `${version}: ${pretokenizers.map(step => step.type).join(', ')} ${shown(pretokenizers.map(step => `${step.replacement ?? ''}${step.str_rep ?? ''}${step.content ?? ''}`).join(''))}`;
            tokenizer.pre_tokenizer.pre_tokenize_text('ab');
            const twinBuilt = built.flat().some(step => step.pattern?.Regex !== undefined && pretokenizers.every(own => own.pattern?.Regex !== step.pattern?.Regex));
            assert.strictEqual(twinBuilt, stepByStep, label);
        }
    });

    suite('with the library itself', () => {
        /** The library, its Split counting the pieces it splits by the pattern it was built for. */
        function countingLibrary() {
            const splits = new Map<string, number>();
            class SplitPreTokenizer extends library.SplitPreTokenizer {
                override pre_tokenize_text(text: string): string[] {
                    const regex = (this.config as { pattern: { Regex: string } }).pattern.Regex;
                    splits.set(regex, (splits.get(regex) ?? 0) + 1);
                    return super.pre_tokenize_text(text);
                }
            }
            return { lib: { ...library, SplitPreTokenizer }, splits };
        }

        /** The library's own pre-tokenizer for `config`, pinned as hfEncoder pins a tokenizer's. */
        function pinnedPreTokenizer(config: StepJSON, lib: TokenizersLibrary = library): PreTokenizerLike {
            const tokenizer = { pre_tokenizer: new lib.SequencePreTokenizer(config.type === 'Sequence' ? config : { type: 'Sequence', pretokenizers: [config] }), normalizer: null };
            pinToRustUnicode(lib, tokenizer, { pre_tokenizer: config });
            return tokenizer.pre_tokenizer;
        }

        test("splits a twin's pieces on the regex the library compiled for it, as its Split would, where it would copy that regex for each", () => {
            // U+017F takes every twin here, in every runtime. The library
            // copies the regex for each piece it splits with text.matchAll,
            // which an inverted or removing Split does not use.
            const text = `a${cp(LONG_S)}${cp(0x1f600)}ss1x${cp(LONG_S)}`;
            const shapes: [string, boolean, boolean][] = [
                ['Isolated', false, false],
                ['MergedWithPrevious', false, false],
                ['Removed', false, true],
                ['Isolated', true, true],
            ];
            for (const regex of ['(?i:s)*', String.raw`(?i:s)+|\p{N}+`]) {
                for (const [behavior, invert, byLibrary] of shapes) {
                    const { lib, splits } = countingLibrary();
                    const config = { type: 'Split', pattern: { Regex: regex }, behavior, invert };
                    const label = `${regex}, ${behavior}${invert ? ', inverted' : ''}`;
                    const expected = new library.SplitPreTokenizer({ ...config, pattern: { Regex: pinned(regex) } }).pre_tokenize_text(text);
                    assert.deepStrictEqual(pinnedPreTokenizer(config, lib).pre_tokenize_text(text).map(shown), expected.map(shown), label);
                    assert.strictEqual(splits.get(pinned(regex)) ?? 0, byLibrary ? 1 : 0, label);
                    assert.strictEqual(splits.get(regex) ?? 0, 0, label);
                }
            }
        });

        test("splits every piece of every text on the regex the library compiled, with a twin, a step's own pattern or one that pins nothing", () => {
            // Rust tokenizers 0.22.2's pieces, the first of which the library
            // alone does not make. U+017F after an apostrophe takes the
            // twins in every runtime, and each twin every piece; text that
            // holds nothing read otherwise, the steps as they are; where
            // Metaspace writes U+017F, every text takes the twins, and a
            // step's own pattern the pieces that hold no code point its twin
            // reads otherwise. None copies a regex, as text.matchAll does.
            const split = (regex: string) => ({ type: 'Split', pattern: { Regex: regex }, behavior: 'Isolated', invert: false });
            const metaspace = { type: 'Metaspace', replacement: cp(LONG_S), prepend_scheme: 'never', split: false };
            const pinning: StepJSON = { type: 'Sequence', pretokenizers: [split("(?i:'s)"), split('[0-9]+'), split(String.raw`\p{N}+`)] };
            const writes: StepJSON = { type: 'Sequence', pretokenizers: [metaspace, split("(?i:'s)|[^']+|'")] };
            const cases: [StepJSON, string, string[]][] = [
                [pinning, `it'${cp(LONG_S)} ab12 cd`, ['it', `'${cp(LONG_S)}`, ' ab', '12', ' cd']],
                [pinning, "it's ab12 cd", ['it', "'s", ' ab', '12', ' cd']],
                [writes, "it's", ['it', "'s"]],
                [writes, "it' s", ['it', `'${cp(LONG_S)}`, 's']],
            ];
            for (const [config, text, rust] of cases) {
                const { lib, splits } = countingLibrary();
                const preTokenizer = pinnedPreTokenizer(config, lib);
                const [copies, pieces] = callsTo(String.prototype, 'matchAll', () => preTokenizer.pre_tokenize_text(text));
                assert.deepStrictEqual(pieces.map(shown), rust.map(shown), shown(text));
                assert.deepStrictEqual([[...splits.keys()], copies.length], [[], 0], `${shown(text)}: no piece split by the library`);
            }
            const [[config, text, rust]] = cases;
            assert.notDeepStrictEqual(new library.SequencePreTokenizer(config).pre_tokenize_text(text).map(shown), rust.map(shown), 'the library alone');
        });

        test('splits with a twin past what V8 optimizes in parts, as the library would whole, inverted as MiniMax M3 has it too', () => {
            // Llama 4's pattern, whose twin passes 20 KiB, and the same without
            // its alternatives for spaces, which then no match takes: an
            // inverted Split drops them. U+017F takes the pinned
            // pre-tokenizer in every runtime.
            const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'pieces-llama4.json'), 'utf8')) as { pre_tokenizer: StepJSON };
            const regex = fixture.pre_tokenizer.pretokenizers?.find(step => step.type === 'Split')?.pattern?.Regex ?? '';
            const spaces = String.raw`|\s*[\r\n]+|\s+(?!\S)|\s+`;
            assert.ok(regex.endsWith(spaces), "Llama 4's pattern");
            const text = `It'${cp(LONG_S)} 1234567 ok, ${cp(0x4e2d, 0x6587)} ${cp(0x1f600)}!! ab${cp(NEW_IN_17.Ll)} ${cp(NEW_IN_16.Ll)}x\n\n  y'all`;
            for (const pattern of [regex, regex.slice(0, -spaces.length)]) {
                for (const shape of [{ behavior: 'Isolated', invert: false }, { behavior: 'Removed', invert: true }]) {
                    const { lib, splits } = countingLibrary();
                    const config = { type: 'Split', pattern: { Regex: pattern }, ...shape };
                    const whole = new library.SplitPreTokenizer({ ...config, pattern: { Regex: pinned(pattern) } });
                    assert.ok((whole.pattern?.source.length ?? 0) > 20 * 1024, 'a twin past 20 KiB');
                    const label = `${pattern === regex ? 'whole' : 'without spaces'}, ${shape.behavior}${shape.invert ? ', inverted' : ''}`;
                    const expected = whole.pre_tokenize_text(text).map(shown);
                    const preTokenizer = pinnedPreTokenizer(config, lib);
                    const [calls, pieces] = callsTo<string[], RegExp>(RegExp.prototype, 'exec', () => preTokenizer.pre_tokenize_text(text));
                    const longest = Math.max(...calls.map(call => call.self.source.length));
                    assert.deepStrictEqual(pieces.map(shown), expected, label);
                    assert.ok(longest <= 20 * 1024, `${label}: a regex of ${longest} characters run`);
                    assert.deepStrictEqual([...splits.keys()], [], `${label}: no piece split by the library`);
                }
            }
        });

        test("hands every step the tokenizer's options, as Metaspace needs them to prepend to the first section only", () => {
            // Rust tokenizers 0.22.2's pieces; a later section's are those of
            // prepend_scheme 'never'. U+017F after an apostrophe takes the
            // pinned pre-tokenizer in every runtime, and characters new in
            // 16.0 and 17.0 are read as Rust reads them in each.
            const config = {
                type: 'Sequence',
                pretokenizers: [
                    { type: 'Metaspace', replacement: cp(0x2581), prepend_scheme: 'first', split: false },
                    { type: 'Split', pattern: { Regex: String.raw`(?i:'s)|\p{L}+|[^\p{L}]+` }, behavior: 'Isolated', invert: false },
                ],
            };
            const text = `hello w${cp(NEW_IN_17.Ll)}orld ${cp(NEW_IN_16.Ll)}x'${cp(LONG_S)}`;
            const later = ['hello', cp(0x2581), 'w', cp(NEW_IN_17.Ll), 'orld', cp(0x2581), `${cp(NEW_IN_16.Ll)}x`, `'${cp(LONG_S)}`].map(shown);
            const preTokenizer = pinnedPreTokenizer(config);
            assert.deepStrictEqual(preTokenizer.pre_tokenize_text(text, { section_index: 0 }).map(shown), [shown(cp(0x2581)), ...later]);
            assert.deepStrictEqual(preTokenizer.pre_tokenize_text(text, { section_index: 1 }).map(shown), later);
        });

        test('reads what a step writes as Rust does, where a later step folds it or classes it otherwise', () => {
            // Rust tokenizers 0.22.2's pieces. The text holds nothing that
            // reads otherwise until Metaspace writes its replacement.
            const metaspace = (replacement: string) => ({ type: 'Metaspace', replacement, prepend_scheme: 'never', split: false });
            const split = (regex: string) => ({ type: 'Split', pattern: { Regex: regex }, behavior: 'Isolated', invert: false });
            const folding = pinnedPreTokenizer({ type: 'Sequence', pretokenizers: [metaspace(cp(LONG_S)), split("(?i:'s)|[^']+|'")] });
            assert.deepStrictEqual(folding.pre_tokenize_text("it' s").map(shown), ['it', shown(`'${cp(LONG_S)}`), 's']);
            assert.deepStrictEqual(folding.pre_tokenize_text("it's"), ['it', "'s"]);
            // 17.0's new letter is none to 16.0, and 16.0's is one: the first
            // reads otherwise in a runtime of 17.0, the second in one of 15.1.
            const classing = (letter: number) => pinnedPreTokenizer({ type: 'Sequence', pretokenizers: [metaspace(cp(letter)), split(String.raw`\p{L}+|\P{L}+`)] });
            assert.deepStrictEqual(classing(NEW_IN_17.Ll).pre_tokenize_text('a b').map(shown), ['a', shown(cp(NEW_IN_17.Ll)), 'b']);
            assert.deepStrictEqual(classing(NEW_IN_16.Ll).pre_tokenize_text('a b').map(shown), [shown(`a${cp(NEW_IN_16.Ll)}b`)]);
        });
    });

    test('replaces an NFC normalizer only', () => {
        const replaced = { pre_tokenizer: null, normalizer: nfc };
        pinToRustUnicode(fakeLibrary().lib, replaced, { normalizer: { type: 'NFC' } });
        assert.strictEqual(shown(replaced.normalizer.normalize(cp(0x11935, 0x11930))), shown(cp(0x11935, 0x11930)));

        const other = { pre_tokenizer: null, normalizer: nfc };
        pinToRustUnicode(fakeLibrary().lib, other, { normalizer: { type: 'NFKC' } });
        assert.strictEqual(other.normalizer, nfc);
    });

    test('replaces NFC beside an added token holding a code point it reads otherwise only where the normalizer does not read the token', () => {
        // A token the library normalized with the runtime's NFC, which text
        // normalized as 9.0 does would no longer find.
        const cases: [{ special: boolean; normalized: boolean }, boolean][] = [
            [{ special: true, normalized: false }, true],
            [{ special: false, normalized: false }, true],
            [{ special: true, normalized: true }, false],
            [{ special: false, normalized: true }, false],
        ];
        for (const [token, replaced] of cases) {
            const tokenizer = { pre_tokenizer: null, normalizer: nfc };
            pinToRustUnicode(fakeLibrary().lib, tokenizer, { normalizer: { type: 'NFC' }, added_tokens: [{ content: cp(0x11935, 0x11930), ...token }] });
            assert.strictEqual(tokenizer.normalizer !== nfc, replaced, JSON.stringify(token));
        }
    });
});
