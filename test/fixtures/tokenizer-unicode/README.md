Three tokenizers built from vocabularies in the registry, each with a model
that makes the count show one step of the pipeline:

- `pieces-llama4.json`: Llama 4 Scout's pre-tokenizer, a `Split` on its
  pattern and then `ByteLevel` without a regex of its own, with a WordPiece
  model whose only token is `[UNK]`. Each piece becomes one token, so the
  count is the number of pieces the pattern makes.
- `pieces-deepseek-v4.json`: the same, with DeepSeek V4 Flash's pre-tokenizer
  (three `Split`s and `ByteLevel`).
- `bytes-nfc-qwen3.6.json`: Qwen 3.6's NFC normalizer and pre-tokenizer, with
  a byte-level BPE that has every byte and no merges. Each byte of the
  normalized text becomes one token, so the count shows what NFC did.

They check that a downloaded tokenizer reads Unicode as the Rust library does:
its patterns' classes as Unicode 16.0 has them, and its NFC as Unicode 9.0
does, whatever the runtime's tables. The counts are Rust `tokenizers`
0.22.2's for these files. The last two columns are what
`@huggingface/tokenizers` 0.2.0 counted on its own in each runtime; a dash
means it counted as Rust does.

| fixture | input | tokens | Unicode 17.0 (VS Code 1.149, 1.150) | Unicode 15.1 (VS Code 1.105) |
|---|---|---|---|---|
| pieces-llama4 | `ab`, U+A7CF (Ll, new in 17.0) | 2 | 1 | – |
| pieces-llama4 | `ab`, U+1C8A (Ll, new in 16.0) | 1 | – | 2 |
| pieces-llama4 | `a`, U+1ACF (Mn, new in 17.0), `b` | 2 | 1 | – |
| pieces-llama4 | `a`, U+0897 (Mn, new in 16.0), `b` | 1 | – | 2 |
| pieces-llama4 | `1`, U+11DE0, U+11DE1 (Nd, new in 17.0) | 2 | 1 | – |
| pieces-llama4 | `1`, U+10D40, U+10D41 (Nd, new in 16.0) | 1 | – | 2 |
| pieces-llama4 | `it'`, U+017F | 1 | 2 | 2 |
| pieces-llama4 | `IT'`, U+017F | 1 | 2 | 2 |
| pieces-llama4 | `it'`, U+212A | 2 | – | – |
| pieces-llama4 | `it's` | 1 | – | – |
| pieces-deepseek-v4 | `a`, U+10ED0 (Po, new in 17.0), `.` | 3 | 2 | – |
| pieces-deepseek-v4 | `a`, U+1B4E (Po, new in 16.0), `.` | 2 | – | 3 |
| pieces-deepseek-v4 | `x`, U+20C1 (Sc, new in 17.0), `!` | 3 | 2 | – |
| pieces-deepseek-v4 | `x`, U+2427 (So, new in 16.0), `!` | 2 | – | 3 |
| pieces-deepseek-v4 | `ab`, U+A7CF | 2 | 1 | – |
| pieces-deepseek-v4 | `ab`, U+1C8A | 1 | – | 2 |
| pieces-deepseek-v4 | `a.b, c!` | 5 | – | – |
| bytes-nfc-qwen3.6 | U+11935, U+11930 (Dives Akuru, 13.0) | 8 | 4 | 4 |
| bytes-nfc-qwen3.6 | `e`, U+0301 | 2 | – | – |
| bytes-nfc-qwen3.6 | `e`, U+0301, U+11935, U+11930, `a`, U+0308 | 12 | 8 | 8 |
| bytes-nfc-qwen3.6 | `a`, U+1ABF (ccc 220, 13.0), U+0301 | 6 | 5 | 5 |
| bytes-nfc-qwen3.6 | U+1ABF, `e`, U+0301 | 5 | – | – |
| bytes-nfc-qwen3.6 | `e`, U+0301, U+1ABF | 5 | – | – |

With an added token whose content is U+11935 U+11930, `x`, that token and
`y` count 3 in Rust. The library normalized the token with the runtime's NFC
when it built the tokenizer, so this NFC is left to the library for such a
tokenizer. Otherwise the text, normalized as Unicode 9.0 normalizes it,
would no longer find the token, and would count 10.

`nfc-unicode9.json` holds, as lists of code points, the 175 strings that
NFC in Node 26 (Unicode 17.0) changes and Rust's NFC leaves as they are:
`between`, α, a mark Unicode 9.0 does not know, and U+0345, which the
runtime composes with the α across the mark (154); and `decomposed`, the
canonical decomposition of a composite that holds a code point 9.0 does
not know, which the runtime puts back together (21).
They were found by normalizing both kinds of string for every code point,
in Node 26 and with Rust's NFC, and keeping each whose results differ; in
VS Code 1.105's runtime, which knows fewer of these code points, its own
NFC changes 109 of them.

To recompute: `Tokenizer.from_file(path).encode(text, add_special_tokens=False)`
with the `tokenizers` Python package 0.22.2, which wraps the Rust library;
for NFC, `tokenizers.normalizers.NFC().normalize_str(text)`.
