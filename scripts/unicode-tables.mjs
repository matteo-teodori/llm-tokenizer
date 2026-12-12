/**
 * Writes src/tokenizer/unicodeTables.ts from the Unicode Character Database:
 * the tables that pin a downloaded tokenizer.json's patterns, and its NFC, to
 * the Unicode versions the Rust library every such file is written for reads.
 *
 *   node scripts/unicode-tables.mjs           download (once), check, write
 *   node scripts/unicode-tables.mjs --check   fail if the file is not what the data gives
 *
 * Rust tokenizers 0.22.2 reads `\p{…}` with Unicode 16.0's tables (Oniguruma)
 * and normalizes with Unicode 9.0's (the unicode-normalization-alignments
 * crate). VS Code's runtimes read 15.1's (1.105) or 17.0's (1.149), and later
 * ones will read 18.0's. So:
 *
 *   CLASSES_16   the General_Category subclasses of L, M, N, P and S, and the
 *                Han script, as 16.0.0 assigns them;
 *   UNSETTLED    per runtime version, the code points that runtime puts in
 *                another of those classes than 16.0.0 does: text holding none
 *                of them splits the same either way;
 *   NFC_BARRIERS the code points normalization under 9.0.0's tables may
 *                treat otherwise than under the runtime's: unknown to 9.0
 *                and, in 18.0.0, of a non-zero combining class, with a
 *                canonical decomposition, or part of one; or unassigned in
 *                18.0.0 too, as a later version may assign any of those. To
 *                9.0 each is a starter that neither reorders nor composes.
 *
 * Each file is checked against the SHA-256 written below before it is read,
 * and kept in the system's temporary folder between runs. Nothing here runs
 * in CI: the tables only change when a Unicode version does.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const check = process.argv.includes('--check');
const root = new URL('..', import.meta.url);
const target = new URL('src/tokenizer/unicodeTables.ts', root);

const SHA256 = {
    '9.0.0/UnicodeData.txt': '68dfc414d28257b9b5d6ddbb8b466c768c00ebdf6cbf7784364a9b6cad55ee8f',
    '15.1.0/UnicodeData.txt': '2fc713e6a31a87c4850a37fe2caffa4218180fadb5de86b43a143ddb4581fb86',
    '15.1.0/Scripts.txt': '0eacb65169ae6eb1d399cd70826b3da15fff19f6f586eecf819b70c83b1d9b32',
    '16.0.0/UnicodeData.txt': 'ff58e5823bd095166564a006e47d111130813dcf8bf234ef79fa51a870edb48f',
    '16.0.0/Scripts.txt': '9e88f0a677df47311106340be8ede2ecdacd9c1c931831218d2be6d5508e0039',
    '17.0.0/UnicodeData.txt': '2e1efc1dcb59c575eedf5ccae60f95229f706ee6d031835247d843c11d96470c',
    '17.0.0/Scripts.txt': '9f5e50d3abaee7d6ce09480f325c706f485ae3240912527e651954d2d6b035bf',
    '18.0.0/UnicodeData.txt': '0736451de439ae7baf1425136617da495e09ee5afbe6e394374db7009ea08950',
    '18.0.0/Scripts.txt': '0071fd81b6aeae25f6e8bce8efec3066a6476a91b49bdb2f52dc76e817862a6a',
};

/** The runtimes' versions, and the newest, whose assignments the NFC barriers take. */
const RUNTIMES = ['15.1.0', '17.0.0', '18.0.0'];
const NEWEST = RUNTIMES[RUNTIMES.length - 1];

/** The General_Category subclasses a pinned pattern may name, by major class. */
const SUBCLASSES = ['Lu', 'Ll', 'Lt', 'Lm', 'Lo', 'Mn', 'Mc', 'Me', 'Nd', 'Nl', 'No', 'Pc', 'Pd', 'Ps', 'Pe', 'Pi', 'Pf', 'Po', 'Sm', 'Sc', 'Sk', 'So'];
const MAX = 0x110000;

async function ucd(path) {
    const cache = join(tmpdir(), 'llm-tokenizer-ucd', path);
    let bytes;
    if (existsSync(cache)) {
        bytes = readFileSync(cache);
    } else {
        const response = await fetch(`https://www.unicode.org/Public/${path.replace('/', '/ucd/')}`);
        if (!response.ok) {
            throw new Error(`${path}: HTTP ${response.status}`);
        }
        bytes = Buffer.from(await response.arrayBuffer());
    }
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== SHA256[path]) {
        throw new Error(`${path} is not the file pinned here (sha256 ${sha})`);
    }
    if (!existsSync(cache)) {
        mkdirSync(join(cache, '..'), { recursive: true });
        writeFileSync(cache, bytes);
    }
    return bytes.toString('utf8');
}

/** General_Category, canonical combining class and canonical decomposition of every code point. */
function unicodeData(text) {
    const gc = new Array(MAX).fill('Cn');
    const ccc = new Uint8Array(MAX);
    const assigned = new Uint8Array(MAX);
    const decomposition = new Map();
    let first;
    for (const line of text.split('\n')) {
        if (!line) {
            continue;
        }
        const field = line.split(';');
        const cp = parseInt(field[0], 16);
        const set = c => {
            gc[c] = field[2];
            ccc[c] = Number(field[3]);
            assigned[c] = 1;
        };
        if (field[1].endsWith(', First>')) {
            first = cp;
            continue;
        }
        if (field[1].endsWith(', Last>')) {
            for (let c = first; c <= cp; c++) {
                set(c);
            }
            continue;
        }
        set(cp);
        if (field[5] && !field[5].startsWith('<')) {
            decomposition.set(cp, field[5].split(' ').map(h => parseInt(h, 16)));
        }
    }
    return { gc, ccc, assigned, decomposition };
}

function han(text) {
    const set = new Uint8Array(MAX);
    for (const line of text.split('\n')) {
        const data = line.split('#')[0].trim();
        if (!data) {
            continue;
        }
        const [range, script] = data.split(';').map(s => s.trim());
        if (script !== 'Han') {
            continue;
        }
        const [a, b = a] = range.split('..').map(h => parseInt(h, 16));
        for (let c = a; c <= b; c++) {
            set[c] = 1;
        }
    }
    return set;
}

/** Sorted code points as `a-b,c,…` in hex. */
function ranges(codePoints) {
    const out = [];
    for (let i = 0; i < codePoints.length; ) {
        let j = i;
        while (j + 1 < codePoints.length && codePoints[j + 1] === codePoints[j] + 1) {
            j++;
        }
        out.push(i === j ? codePoints[i].toString(16) : `${codePoints[i].toString(16)}-${codePoints[j].toString(16)}`);
        i = j + 1;
    }
    return out.join(',');
}

const data = {};
for (const v of ['9.0.0', '16.0.0', ...RUNTIMES]) {
    data[v] = unicodeData(await ucd(`${v}/UnicodeData.txt`));
    if (v !== '9.0.0') {
        data[v].han = han(await ucd(`${v}/Scripts.txt`));
    }
}

const d16 = data['16.0.0'];
const classes = {};
for (const sub of SUBCLASSES) {
    const cps = [];
    for (let c = 0; c < MAX; c++) {
        if (d16.gc[c] === sub) {
            cps.push(c);
        }
    }
    classes[sub] = ranges(cps);
}
const hanCps = [];
for (let c = 0; c < MAX; c++) {
    if (d16.han[c]) {
        hanCps.push(c);
    }
}
classes.Han = ranges(hanCps);

const tracked = new Set(SUBCLASSES);
const unsettled = {};
for (const v of RUNTIMES) {
    const d = data[v];
    const cps = [];
    for (let c = 0; c < MAX; c++) {
        const gcMoved = d.gc[c] !== d16.gc[c] && (tracked.has(d.gc[c]) || tracked.has(d16.gc[c]));
        if (gcMoved || d.han[c] !== d16.han[c]) {
            cps.push(c);
        }
    }
    unsettled[v.replace(/\.0$/, '')] = ranges(cps);
}

const d9 = data['9.0.0'];
const newest = data[NEWEST];
const parts = new Set([...newest.decomposition.values()].flat());
const barriers = [];
const isSurrogate = c => c >= 0xd800 && c <= 0xdfff;
for (let c = 0; c < MAX; c++) {
    if (d9.assigned[c] || isSurrogate(c)) {
        continue;
    }
    const inert = newest.assigned[c] && newest.ccc[c] === 0 && !newest.decomposition.has(c) && !parts.has(c);
    if (!inert) {
        barriers.push(c);
    }
}
const nfcBarriers = ranges(barriers);

const quote = s => `'${s}'`;
const text = `/**
 * Unicode Character Database tables, generated by scripts/unicode-tables.mjs:
 * do not edit. Code point ranges in hex, \`a-b\` or \`a\`, comma-separated.
 *
 * Rust tokenizers 0.22.2, which every downloaded tokenizer.json is written for,
 * reads \`\\p{…}\` with Unicode 16.0's tables and normalizes with Unicode 9.0's;
 * VS Code's runtimes read 15.1's (1.105) or 17.0's (1.149), and later ones will
 * read 18.0's. See unicode16.ts.
 */

/** The UCD versions each table is from. */
export const UCD_VERSIONS = { classes: '16.0.0', runtimes: [${RUNTIMES.map(quote).join(', ')}], normalization: '9.0.0' } as const;

/** The General_Category subclasses of L, M, N, P and S, and the Han script, in Unicode 16.0.0. */
export const CLASSES_16: Readonly<Record<string, string>> = {
${Object.entries(classes).map(([k, v]) => `    ${k}: ${quote(v)},`).join('\n')}
};

/**
 * Per runtime Unicode version, the code points that version puts in another of
 * those classes than 16.0.0 does, or in or out of Han.
 */
export const UNSETTLED: Readonly<Record<string, string>> = {
${Object.entries(unsettled).map(([k, v]) => `    '${k}': ${quote(v)},`).join('\n')}
};

/**
 * The code points NFC under Unicode 9.0.0's tables may treat otherwise than
 * under a later version's: unknown to 9.0.0 and, in ${NEWEST}, of a non-zero
 * combining class, with a canonical decomposition, or part of one; or
 * unassigned in ${NEWEST} too, as a later version may assign any of those.
 */
export const NFC_BARRIERS = ${quote(nfcBarriers)};
`;

const count = s => (s ? s.split(',').reduce((n, r) => { const [a, b = a] = r.split('-').map(h => parseInt(h, 16)); return n + b - a + 1; }, 0) : 0);
const summary = `classes ${Object.keys(classes).length}, unsettled ${Object.entries(unsettled).map(([k, v]) => `${k}: ${count(v)}`).join(', ')}, NFC barriers ${count(nfcBarriers)} in ${nfcBarriers.split(',').length} ranges`;
if (check) {
    const current = existsSync(target) ? readFileSync(target, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
        console.error('src/tokenizer/unicodeTables.ts is not what the Unicode data gives. Run `node scripts/unicode-tables.mjs`.');
        process.exit(1);
    }
    console.log(`src/tokenizer/unicodeTables.ts is what the Unicode data gives (${summary}).`);
} else {
    writeFileSync(target, text);
    console.log(`Wrote src/tokenizer/unicodeTables.ts: ${summary}.`);
}
