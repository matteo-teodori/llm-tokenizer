import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import { evictDownloadedEncoder, hfEncoder } from '../../src/tokenizer/encoders';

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
