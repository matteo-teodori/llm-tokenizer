/**
 * Generates THIRD-PARTY-NOTICES.md from what esbuild actually inlines.
 *
 * The VSIX ships no node_modules: build.mjs bundles every dependency straight
 * into out/*.js, and minification drops the upstream comments along the way.
 * The result is a redistributed artifact containing Apache-2.0 and MIT code
 * with none of the attribution those licences require, so the notices have to
 * be reproduced somewhere — this file.
 *
 *   node scripts/third-party-notices.mjs           rewrite the notices
 *   node scripts/third-party-notices.mjs --check   fail if out of date (CI)
 *
 * The package list comes from `bundled-packages.mjs`, which derives it from
 * esbuild's metafile rather than from package.json, so a dependency that stops
 * being bundled drops out and a new one cannot be forgotten. Nothing needs
 * building first: the bundles, encodings included, are listed in
 * `bundles.mjs`, and esbuild resolves them from source.
 *
 * Last comes Unicode's licence, for the Unicode data compiled in: the table of
 * confusable characters that scripts/confusables.mjs makes from its data, at
 * the version the table says; the Han script's ranges that Kimi's
 * pre-tokenizer holds, at the version its comment says; the tables that
 * scripts/unicode-tables.mjs makes for downloaded tokenizers, at the versions
 * they say; and the data of any bundled package that ships Unicode's licence
 * for it, as gpt-tokenizer does from 4.1 for its character tables. Such a
 * package is found by the file, so the line naming it goes when the data
 * does, and its licence must be the one reproduced here.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { bundledPackages } from './bundled-packages.mjs';

const check = process.argv.includes('--check');
const root = new URL('..', import.meta.url);
const noticesPath = new URL('THIRD-PARTY-NOTICES.md', root);

// Shared with the dependency audit, so the packages attributed here and the
// packages gated there can never be two different lists.
const bundled = await bundledPackages(root);

const sections = [...bundled].sort().map(name => {
    const dir = new URL(`node_modules/${name}/`, root);
    const manifest = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));

    const licenceFile = readdirSync(dir).find(f => /^(LICEN[CS]E|COPYING)/i.test(f));
    if (!licenceFile) {
        console.error(`${name} ships no licence file; its terms cannot be reproduced.`);
        process.exit(1);
    }

    // CRLF read as LF, as for every text here, so that the notices are LF
    // whatever the packages ship and the check compares like with like.
    const text = readFileSync(new URL(licenceFile, dir), 'utf8').replace(/\r\n/g, '\n').trim();
    const homepage = manifest.homepage ?? `https://www.npmjs.com/package/${name}`;

    return [
        `## ${name} ${manifest.version}`,
        '',
        `${manifest.license} · ${homepage}`,
        '',
        '```',
        text,
        '```',
    ].join('\n');
});

// Not a package: the table of confusable characters, made from Unicode's data
// by scripts/confusables.mjs, which says the version it is from.
const unicodeVersion = /CONFUSABLES_VERSION = '([\d.]+)'/.exec(readFileSync(new URL('src/usage/confusables.ts', root), 'utf8'))?.[1];
if (!unicodeVersion) {
    console.error('src/usage/confusables.ts says no version.');
    process.exit(1);
}
// Nor are the Han script's ranges in Kimi's pre-tokenizer, which says the
// Scripts.txt they are from.
const hanVersion = /in Unicode ([\d.]+)'s Scripts\.txt/.exec(readFileSync(new URL('src/tokenizer/kimi.ts', root), 'utf8'))?.[1];
if (!hanVersion) {
    console.error('src/tokenizer/kimi.ts says no Scripts.txt version for its Han ranges.');
    process.exit(1);
}
// Nor are the tables that read a downloaded tokenizer's Unicode as Rust
// tokenizers does, made by scripts/unicode-tables.mjs, which says the versions.
const tables = /UCD_VERSIONS = \{ classes: '([\d.]+)', runtimes: \[([^\]]*)\], normalization: '([\d.]+)' \}/.exec(
    readFileSync(new URL('src/tokenizer/unicodeTables.ts', root), 'utf8'),
);
if (!tables) {
    console.error('src/tokenizer/unicodeTables.ts says no UCD versions.');
    process.exit(1);
}
const [, classesVersion, runtimeList, normalizationVersion] = tables;
const tableVersions = [classesVersion, ...runtimeList.split(',').map(v => v.trim().replace(/'/g, ''))];
const andList = items => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);
// Line endings as git checks them out: CRLF on Windows, by default.
const unicodeLicence = readFileSync(new URL('scripts/unicode-license.txt', root), 'utf8').replace(/\r\n/g, '\n').trim();

// Bundled packages that ship Unicode's licence for data of their own, by the
// file: one in the package's root or its data/ folder.
const unicodeFrom = [...bundled].sort().flatMap(name => {
    const dir = new URL(`node_modules/${name}/`, root);
    const files = ['', 'data/'].flatMap(sub => {
        const at = new URL(sub, dir);
        return existsSync(at) ? readdirSync(at).filter(f => /^unicode[-_.]?licen[cs]e/i.test(f)).map(f => sub + f) : [];
    });
    return files.map(file => {
        const text = readFileSync(new URL(file, dir), 'utf8').replace(/\r\n/g, '\n').trim();
        if (text !== unicodeLicence) {
            console.error(`${name}'s ${file} is not the licence in scripts/unicode-license.txt; reproduce it.`);
            process.exit(1);
        }
        const { version } = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));
        return `the Unicode data ${name} ${version} compiles in (its ${file})`;
    });
});

const unicode = [
    '## Unicode data',
    '',
    'Unicode-3.0 · https://www.unicode.org/license.txt',
    '',
    `Compiled in under this licence: the table of confusable characters made from the data of UTS #39 (https://www.unicode.org/reports/tr39/), Unicode ${unicodeVersion}; the ranges of the Han script in Kimi's pre-tokenizer, from Scripts.txt (https://www.unicode.org/Public/${hanVersion}/ucd/Scripts.txt), Unicode ${hanVersion}; the tables that read a downloaded tokenizer's patterns and its NFC as Rust tokenizers does, from the Unicode Character Database (https://www.unicode.org/Public/): UnicodeData.txt and Scripts.txt of Unicode ${andList(tableVersions)}, and UnicodeData.txt of Unicode ${normalizationVersion}${unicodeFrom.map(from => `; ${from}`).join('')}.`,
    '',
    '```',
    unicodeLicence,
    '```',
].join('\n');

const updated = `${[
    '# Third-party notices',
    '',
    'The extension is shipped as a bundle: every dependency is compiled into',
    '`out/*.js` and no `node_modules` directory is packaged. The licences of the',
    'code compiled in, and of the Unicode data compiled in with it, are reproduced',
    'in full below. The extension itself is MIT; see LICENSE.',
    '',
    'This file is generated — run `npm run notices` after changing dependencies.',
    '',
    ...sections,
    unicode,
].join('\n')}\n`;

if (check) {
    // As written, whatever line endings a Windows checkout gave it.
    const current = existsSync(noticesPath) ? readFileSync(noticesPath, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== updated) {
        console.error('THIRD-PARTY-NOTICES.md is out of date.');
        console.error('Run `npm run notices` and commit the result.');
        process.exit(1);
    }
    console.log(`Third-party notices are up to date (${bundled.size} bundled packages, Unicode ${unicodeVersion}).`);
} else {
    writeFileSync(noticesPath, updated);
    console.log(`Wrote notices for ${bundled.size} bundled packages: ${[...bundled].sort().join(', ')}; and Unicode ${unicodeVersion}.`);
}
