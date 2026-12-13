import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import { countWithCore, evictKimiCore, kimiCore, parseRankFile, splitRegex } from '../../src/tokenizer/kimi';

const FIXTURES = path.join(__dirname, '..', '..', '..', 'test', 'fixtures', 'kimi');
const rankFile = (): string => fs.readFileSync(path.join(FIXTURES, 'tiktoken.model'), 'utf8');

/**
 * The pieces Kimi's pre-tokenizer splits `text` into, by both of the ways the
 * engine splits with it: `match` for text of up to 1,048,576 UTF-16 code
 * units, `matchAll` above.
 */
const splitByKimi = (text: string): string[] => {
    const pieces = [...text.matchAll(splitRegex())].map(m => m[0]);
    assert.deepStrictEqual(text.match(splitRegex()) ?? [], pieces, `match splits ${JSON.stringify(text)} otherwise`);
    return pieces;
};

suite('Kimi pre-tokenizer', () => {
    /**
     * Moonshot's pattern uses four constructs JavaScript does not have as
     * written — `&&` class intersection, `\p{Han}` as a bare property,
     * `(?i:…)` inline flags, and `\s` meaning `\p{White_Space}` rather than
     * JavaScript's narrower class — so it had to be translated. The split
     * decides which pieces the merges run over, so a translation that is
     * merely close gives counts that are merely close.
     *
     * These are the splits Moonshot's own pattern produces, captured from the
     * reference engine. Every case must match exactly.
     */
    const reference = JSON.parse(
        fs.readFileSync(path.join(FIXTURES, 'reference-splits.json'), 'utf8'),
    ) as { text: string; pieces: string[] }[];

    test('reproduces the reference splits exactly', () => {
        assert.ok(reference.length >= 20, 'the reference set should be substantial');

        for (const { text, pieces } of reference) {
            const mine = splitByKimi(text);
            assert.deepStrictEqual(
                mine,
                pieces,
                `split differs for ${JSON.stringify(text.slice(0, 40))}`,
            );
        }
    });

    test('keeps Han apart from surrounding script', () => {
        // The whole point of the `--[\p{Script=Han}]` difference: Han runs are
        // their own piece and never merge into a neighbouring Latin word.
        const pieces = splitByKimi('ab漢字cd');
        assert.ok(pieces.includes('漢字'), pieces.join('|'));
    });

    test('treats whitespace as the reference engine does, not as JavaScript does', () => {
        // `\s` is the one class where the two engines genuinely disagree:
        // U+0085 is whitespace to the reference and not to JavaScript, and
        // U+FEFF is the reverse. Spelling out `\p{White_Space}` is what makes
        // these two split like Moonshot's pattern rather than merely near it.
        assert.deepStrictEqual(splitByKimi('line\u0085next'), ['line', '\u0085next']);
        assert.deepStrictEqual(splitByKimi('\uFEFF_x'), ['\uFEFF_', 'x']);
    });

    test("matches a contraction in every case Rust's regex folds to it, `'ſ` for `'s` too", () => {
        // `(?i:'s)` folds as Rust's regex does, and U+017F, the long s, folds
        // to `s`: Moonshot's tokenizer keeps `'ſ` with the word before it.
        // Split by tiktoken.
        for (const text of [" I'\u017F", "IT'\u017F", "don'\u017F"]) {
            assert.deepStrictEqual(splitByKimi(text), [text]);
        }
    });

    test("reads its classes as Unicode 16.0 has them, which is tiktoken's, whatever the runtime's", () => {
        // Code points 16.0 classes otherwise than 15.1, VS Code 1.105's, or
        // 17.0, 1.149's: between them, each class the pattern reads is read
        // from the runtime's tables in one of the two runtimes the suite runs
        // in, and these come apart. Split by tiktoken.
        const cases: [string, string[], string][] = [
            // Unassigned in 16.0; Han, and so a letter, in 17.0.
            ["it\u{3291F}'s", ['it', "\u{3291F}'", 's'], 'U+3291F, CJK Extension J'],
            // A digit in 16.0; unassigned in 15.1.
            ['\u{10D40}'.repeat(4), ['\u{10D40}'.repeat(3), '\u{10D40}'], 'U+10D40, Garay digit zero'],
            // Unassigned in 16.0; a digit in 17.0.
            ['\u{11DE0}'.repeat(4), ['\u{11DE0}'.repeat(4)], 'U+11DE0, Tolong Siki digit zero'],
            // An uppercase letter in 16.0; unassigned in 15.1.
            ['\u1C89Ab', ['\u1C89Ab'], 'U+1C89, Cyrillic capital tje'],
            // A lowercase letter in 16.0; unassigned in 15.1.
            ['\u1C8AAb', ['\u1C8A', 'Ab'], 'U+1C8A, Cyrillic small tje'],
            // A letter in 16.0, of both cases' classes; unassigned in 15.1.
            ["it\u{13460}'s", ["it\u{13460}'s"], 'U+13460, an Egyptian hieroglyph'],
        ];
        for (const [text, pieces, which] of cases) {
            assert.deepStrictEqual(splitByKimi(text), pieces, which);
        }
    });

    test('matches contractions in either case', () => {
        // `(?i:'s|'t|…)` has no JavaScript equivalent, so both cases are
        // spelled out; dropping one would split "CAN'T" differently to "can't".
        for (const [text, expected] of [["don't", "don't"], ["DON'T", "DON'T"]] as const) {
            assert.deepStrictEqual(splitByKimi(text), [expected]);
        }
    });

    test('the regex is rebuilt per call, so matching is not stateful', () => {
        // Comparing two matchAll runs proves nothing: matchAll clones its
        // argument, so that assertion holds even for a shared regex. What has
        // to be true is that callers never get the same object.
        assert.notStrictEqual(splitRegex(), splitRegex());

        // And that it matters: a /g regex advances lastIndex, so a shared one
        // would resume mid-string on the next count.
        const shared = splitRegex();
        shared.exec('hello world');
        assert.ok(shared.lastIndex > 0, 'exec should have advanced lastIndex');
        assert.strictEqual(splitRegex().lastIndex, 0, 'a fresh regex must start at 0');
    });
});

suite('Kimi runtime support', () => {
    test('this runtime supports the pattern, and says so', async () => {
        // The pattern needs the `v` flag for set difference. Every supported
        // VS Code should have it, but `engines` allows 1.105 and the suite runs
        // against much newer builds, so the capability is probed rather than
        // assumed — on an older host Kimi stays an estimate instead of every
        // count failing.
        const { supportsRankTables } = await import('../../src/tokenizer/encoders');
        assert.strictEqual(supportsRankTables(), true, 'the test host should support it');
        assert.doesNotThrow(() => splitRegex());
    });
});

suite('Kimi rank file', () => {
    test('parses base64 tokens into an array indexed by rank', () => {
        const ranks = parseRankFile('IQ== 0\nIg== 1\nIw== 2\n');
        assert.deepStrictEqual(ranks, ['!', '"', '#']);
    });

    test('keeps tokens that are not valid UTF-8 as bytes', () => {
        // Kimi's real table has 1,172 of these — mostly lone continuation
        // bytes, which have no string form and would otherwise be mangled.
        const ranks = parseRankFile(`${Buffer.from([0xa1]).toString('base64')} 0\n`);
        assert.deepStrictEqual(ranks, [[0xa1]]);
    });

    test('ignores blank and malformed lines rather than throwing', () => {
        const ranks = parseRankFile('IQ== 0\n\ngarbage\nIg== 1\n');
        assert.deepStrictEqual(ranks, ['!', '"']);
    });

    test('rejects a file with nothing usable in it', () => {
        // A truncated download should fail loudly at load, not produce an
        // encoder that silently counts everything as one token.
        assert.throws(() => parseRankFile(''), /no usable entries/);
        assert.throws(() => parseRankFile('not a rank file\n'), /no usable entries/);
    });

    test('rejects a table with a missing rank', () => {
        // Ranks are dense in every published tiktoken vocabulary. A gap means
        // lines were lost or reordered, and such a table still encodes — into
        // more tokens than the model would use, while claiming to be exact.
        assert.throws(() => parseRankFile('IQ== 0\nIg== 2\n'), /missing 1 of 3 ranks/);

        // A dense table is unaffected.
        assert.strictEqual(parseRankFile('IQ== 0\nIg== 1\nIw== 2\n').length, 3);
    });
});

suite('Kimi counting', () => {
    teardown(() => evictKimiCore('fixture'));

    test('counts one token per byte when the table has no useful merges', () => {
        // The fixture is all 256 single bytes plus merges for "lo" and "He",
        // so these counts are derivable by hand rather than taken on trust.
        const core = kimiCore('fixture', rankFile());

        // "world!" has no merge available: 6 bytes, 6 tokens.
        assert.strictEqual(countWithCore(core, 'world!'), 6);
        // "" is nothing at all.
        assert.strictEqual(countWithCore(core, ''), 0);
    });

    test('applies merges from the table', () => {
        const core = kimiCore('fixture', rankFile());

        // "Hello" is He + l + lo — both merges fire, so 5 bytes become 3.
        assert.strictEqual(countWithCore(core, 'Hello'), 3);
        // The same length with no merge available stays at one token per byte.
        assert.strictEqual(countWithCore(core, 'wxyzq'), 5);
        // And a string where only "He" applies loses exactly one.
        assert.strictEqual(countWithCore(core, 'Hexxx'), 4);
    });

    test('caches the parsed table per repo, and releases it on eviction', () => {
        const first = kimiCore('fixture', rankFile());
        assert.strictEqual(kimiCore('fixture', rankFile()), first, 'should be the same instance');

        evictKimiCore('fixture');
        assert.notStrictEqual(kimiCore('fixture', rankFile()), first, 'eviction should drop it');
    });

    test('counts without materialising the token array', () => {
        // `encodeNative` sounds like a generator and is not: it returns a fully
        // built number[], so iterating it allocates one number per token —
        // ~60 MB for a 1.4 MB input, and files up to 10 MB reach here during a
        // scan. `countNative` is the allocation-free one.
        const core = kimiCore('fixture', rankFile());
        const big = 'world! '.repeat(20_000);

        assert.strictEqual(countWithCore(core, big), 7 * 20_000);

        // Equivalent to the reference path, which is what makes the cheap one
        // safe to use.
        assert.strictEqual(
            countWithCore(core, big),
            core.encodeNative(big, new Set()).length,
        );
    });
});

/**
 * The 256 single bytes, then EF BB, EF BB BF (U+FEFF) and EF BB BF EF BB BF,
 * in the order Kimi's own table has them (ranks 13753, 31384 and 124251 there).
 */
function bomTable(): string {
    const lines = Array.from({ length: 256 }, (_, b) => `${Buffer.from([b]).toString('base64')} ${b}`);
    [[0xef, 0xbb], [0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]]
        .forEach((bytes, i) => lines.push(`${Buffer.from(bytes).toString('base64')} ${256 + i}`));
    return lines.join('\n');
}

suite('Kimi and U+FEFF', () => {
    teardown(() => evictKimiCore('bom'));

    test('keeps a byte-order mark that starts a token', () => {
        const ranks = parseRankFile(bomTable());
        assert.strictEqual(ranks[257], '\uFEFF');
        assert.strictEqual(ranks[258], '\uFEFF\uFEFF');
    });

    test('counts U+FEFF as tiktoken does, wherever it falls', () => {
        // tiktoken 0.14.0 over this table, with Moonshot's pat_str.
        const core = kimiCore('bom', bomTable());
        const expected: [string, number][] = [
            ['\uFEFF', 1],
            ['\uFEFF\uFEFF', 1],
            ['\uFEFF\uFEFF\uFEFF', 2],
            ['\uFEFFa', 2],
            ['a\uFEFF', 2],
            ['x\n\uFEFFy', 4],
            ['\uFEFF\uFEFFa', 2],
        ];
        for (const [text, count] of expected) {
            assert.strictEqual(countWithCore(core, text), count, text.replace(/\uFEFF/g, '<U+FEFF>'));
        }
    });
});
