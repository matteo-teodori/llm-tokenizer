A byte-level BPE shaped as the registry's vocabularies are: a `Split` on
Llama 3's pattern, then `ByteLevel` without a regex of its own. Every byte is in
its vocabulary, and its five merges join runs of up to three spaces and the
bytes of U+0085 and of U+FEFF, so where a piece ends shows in the count.

It exists to prove that `\s` in a tokenizer's pattern is read as the model's
own tokenizer reads it, which is not as JavaScript does: U+0085 is whitespace
there and U+FEFF is not, and JavaScript has it the other way round. The counts
are Rust `tokenizers` 0.22.2's for this file:

| input                               | tokens | with `@huggingface/tokenizers` 0.1.3 |
|-------------------------------------|--------|--------------------------------------|
| `x`, 3 spaces, U+0085, `y`          | 4      | 5                                    |
| `a`, 2 spaces, U+0085, 2 spaces, `b` | 6     | 7                                    |
| `a`, 2 spaces, U+FEFF, `b`          | 5      | 4                                    |
| 2 spaces and U+FEFF, 4 times, `z`   | 13     | 9                                    |
