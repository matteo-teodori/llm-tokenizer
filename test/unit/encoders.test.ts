import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import { bytesDroppedBeforeMerging, evictDownloadedEncoder, hfEncoder } from '../../src/tokenizer/encoders';

const FIXTURES = path.join(__dirname, '..', '..', '..', 'test', 'fixtures');

suite('Hugging Face tokenizers', () => {
    const repo = 'test/whitespace';

    teardown(() => evictDownloadedEncoder(repo));

    test("read whitespace as the model's own tokenizer does, not as JavaScript does", () => {
        // A pattern's `\s` is Oniguruma's to the Rust library every model's
        // tokenizer.json is written for: U+0085 is whitespace and U+FEFF is
        // not. JavaScript's `\s` is the reverse, and @huggingface/tokenizers
        // 0.1.3 left it so, which split text holding either a piece apart from
        // where the model does and counted it a token or more off, in either
        // direction. The counts are Rust's; see the fixture's README.
        const dir = path.join(FIXTURES, 'tokenizer-whitespace');
        const encoder = hfEncoder(repo, {
            kind: 'hf',
            tokenizerJSON: fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'),
            tokenizerConfig: '{}',
        });
        const expected: [string, number][] = [
            ['x   \u0085y', 4],
            ['a  \u0085  b', 6],
            ['a  \uFEFFb', 5],
            ['  \uFEFF'.repeat(4) + 'z', 13],
        ];
        // Both marks are invisible in a failure message, so it names them.
        const shown = (text: string): string => text.replace(/\u0085/g, '<U+0085>').replace(/\uFEFF/g, '<U+FEFF>');
        for (const [text, count] of expected) {
            assert.strictEqual(encoder.count(text), count, shown(text));
        }
    });
});

/**
 * GPT-2's `bytes_to_unicode`, the character ByteLevel stands each byte for.
 * Written out again rather than imported, so that the counts below do not rest
 * on the table the code under test uses.
 */
function byteLevelSymbols(): string[] {
    const symbols: string[] = [];
    let next = 0x100;
    for (let byte = 0; byte < 256; byte++) {
        const printable = (byte >= 0x21 && byte <= 0x7e) || (byte >= 0xa1 && byte <= 0xac) || byte >= 0xae;
        symbols.push(String.fromCharCode(printable ? byte : next++));
    }
    return symbols;
}

/** CR's and LF's byte-level symbols. */
const CR = '\u010D';
const LF = '\u010A';

interface Fixture {
    pre_tokenizer: { type: string; pretokenizers?: { type: string }[] };
    model: {
        type?: string;
        unk_token: string | null;
        byte_fallback: boolean;
        ignore_merges: boolean;
        continuing_subword_prefix: string | null;
        end_of_word_suffix: string | null;
        vocab: Record<string, number>;
        merges?: string[];
    };
}

/**
 * A byte-level BPE with a symbol for every byte but CR, as Tencent's Hy3 had,
 * no `unk_token`, no byte fallback, and three merges: LF LF, `a b` and `; LF`.
 * ByteLevel does no splitting of its own, as in Hy3's, so the whole input is one
 * piece and every CR in these strings sits between symbols that merge.
 */
function withoutCR(): Fixture {
    const vocab: Record<string, number> = {};
    for (const symbol of [...byteLevelSymbols().filter(symbol => symbol !== CR), LF + LF, 'ab', `;${LF}`]) {
        vocab[symbol] = Object.keys(vocab).length;
    }
    return {
        version: '1.0',
        truncation: null,
        padding: null,
        added_tokens: [],
        normalizer: null,
        pre_tokenizer: { type: 'ByteLevel', add_prefix_space: false, trim_offsets: true, use_regex: false },
        post_processor: null,
        decoder: { type: 'ByteLevel', add_prefix_space: false, trim_offsets: true, use_regex: false },
        model: {
            type: 'BPE',
            dropout: null,
            unk_token: null,
            continuing_subword_prefix: null,
            end_of_word_suffix: null,
            fuse_unk: false,
            byte_fallback: false,
            ignore_merges: false,
            vocab,
            merges: [`${LF} ${LF}`, 'a b', `; ${LF}`],
        },
    } as Fixture;
}

suite('Hugging Face tokenizers: a byte the vocabulary has no symbol for', () => {
    const repo = 'test/without-cr';

    teardown(() => evictDownloadedEncoder(repo));

    test('is dropped before merging, as Rust tokenizers drops it', () => {
        // Hugging Face's Rust tokenizers 0.22.2 with this tokenizer.json. The
        // library alone merges with CR still in place and skips it after, so
        // it counted the first six 2, 2, 2, 7, 5 and 2.
        const rust: [string, number][] = [
            ['\r\n\r\n', 1],
            ['a\rb', 1],
            [';\r\n', 1],
            ['ab;\r\n\r\nab;\r\n', 5],
            ['\r\n'.repeat(5), 3],
            ['a\r\rb', 1],
            ['a\r\nb', 3],
            ['\r', 0],
        ];
        const encoder = hfEncoder(repo, { kind: 'hf', tokenizerJSON: JSON.stringify(withoutCR()), tokenizerConfig: '{}' });
        for (const [text, count] of rust) {
            assert.strictEqual(encoder.count(text), count, JSON.stringify(text));
        }
    });

    test("is dropped as well where the pattern is read with Unicode 16.0's classes", () => {
        // The pre-tokenizer that reads the pattern as Rust does must be built
        // from the Sequence that drops the byte. U+A7CF, new in 17.0, and
        // U+1C8A, new in 16.0, send this text to it in every runtime but one
        // of Unicode 16.0. Rust counts 7, ab and the six bytes of the two;
        // without the drop there, the library counted 8.
        const split = { type: 'Split', pattern: { Regex: String.raw`[\p{L}\r]+|[^\p{L}\r]+` }, behavior: 'Isolated', invert: false };
        const fixture = withoutCR();
        fixture.pre_tokenizer = { type: 'Sequence', pretokenizers: [split, fixture.pre_tokenizer] };
        const encoder = hfEncoder(repo, { kind: 'hf', tokenizerJSON: JSON.stringify(fixture), tokenizerConfig: '{}' });
        assert.strictEqual(encoder.count('a\rb'), 1);
        assert.strictEqual(encoder.count(`a\rb${String.fromCodePoint(0xa7cf, 0x1c8a)}`), 7);
    });

    test('is looked for only where dropping it is exact: a byte-level BPE with no unk_token, byte fallback, ignore_merges or affixes', () => {
        assert.deepStrictEqual(bytesDroppedBeforeMerging(withoutCR()), [0x0d]);

        const whole = withoutCR();
        whole.model.vocab[CR] = Object.keys(whole.model.vocab).length;
        assert.deepStrictEqual(bytesDroppedBeforeMerging(whole), [], 'every byte has a symbol');

        // Hy3 lacked the symbols of 0xC0, 0xC1 and 0xF5 to 0xFF as well, bytes
        // UTF-8 never produces, so there is nothing to drop for them.
        const unproduced = withoutCR();
        for (const byte of [0xc0, 0xc1, 0xf5, 0xff]) {
            delete unproduced.model.vocab[byteLevelSymbols()[byte]];
        }
        assert.deepStrictEqual(bytesDroppedBeforeMerging(unproduced), [0x0d], 'bytes UTF-8 never produces');

        // ByteLevel after a Split, as in Hy3's; and a model with no type, which
        // Rust and the library both take for a BPE by its fields.
        const split = withoutCR();
        split.pre_tokenizer = { type: 'Sequence', pretokenizers: [{ type: 'Split' }, split.pre_tokenizer] };
        const untyped = withoutCR();
        delete untyped.model.type;
        for (const [name, fixture] of Object.entries({ split, untyped })) {
            assert.deepStrictEqual(bytesDroppedBeforeMerging(fixture), [0x0d], name);
        }

        // Rust puts unk_token, or byte-fallback tokens where the vocabulary
        // has them, in the byte's place; with ignore_merges dropping it is not
        // exact, and with a prefix or a suffix on pieces it was never measured;
        // Metaspace has no byte-level symbols to look up; and a model that is
        // no BPE, by its type or, with none, by its fields, does not merge.
        const unk = withoutCR();
        unk.model.unk_token = '<unk>';
        const fallback = withoutCR();
        fallback.model.byte_fallback = true;
        const ignoreMerges = withoutCR();
        ignoreMerges.model.ignore_merges = true;
        const prefix = withoutCR();
        prefix.model.continuing_subword_prefix = '##';
        const suffix = withoutCR();
        suffix.model.end_of_word_suffix = '</w>';
        const metaspace = withoutCR();
        metaspace.pre_tokenizer = { type: 'Metaspace' };
        const wordPiece = withoutCR();
        wordPiece.model.type = 'WordPiece';
        const untypedWithoutMerges = withoutCR();
        delete untypedWithoutMerges.model.type;
        delete untypedWithoutMerges.model.merges;
        const excluded = { unk, fallback, ignoreMerges, prefix, suffix, metaspace, wordPiece, untypedWithoutMerges };
        for (const [name, fixture] of Object.entries(excluded)) {
            assert.deepStrictEqual(bytesDroppedBeforeMerging(fixture), [], name);
        }
    });
});
