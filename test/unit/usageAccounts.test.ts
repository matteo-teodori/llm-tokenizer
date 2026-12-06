import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
    ALL_ACCOUNTS,
    CODEX_NOT_RECORDED,
    NOT_RECORDED,
    PLAN_NAMES,
    accountKey,
    accountLabels,
    codexGivenNames,
    codexNameReplaces,
    givenNames,
    isAccountFilter,
    isAccountId,
    isAccountKey,
    isCodexAccountId,
    isNotRecorded,
    keyAgent,
    nameReplaces,
    numberAccounts,
    planName,
    showable,
    skeleton,
    type AccountSeen,
} from '../../src/usage/accounts';
import { MAX_CONFIG_BYTES, readClaudeAccounts, topLevel } from '../../src/usage/claudeAccounts';
import { resolveRoots } from '../../src/usage/roots';
import type { SessionOwner } from '../../src/usage/types';

const A = '0f1e2d3c-4b5a-4968-8776-655443322110';
const ORG_A = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const ORG_A2 = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const B = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b';
const C = '11111111-2222-4333-8444-555555555555';

/** A character by its code point, so that no invisible one has to be written in this file. */
const char = (code: number) => String.fromCodePoint(code);

suite('usage accounts: keys and labels', () => {
    test('a key is an account and its organization, empty where it names none; a filter is a key or every account', () => {
        assert.strictEqual(accountKey({ accountUuid: A, organizationUuid: ORG_A }), `${A}/${ORG_A}`);
        assert.strictEqual(accountKey({ accountUuid: A, organizationUuid: null }), `${A}/`);
        assert.strictEqual(accountKey(null), NOT_RECORDED);
        for (const good of [`${A}/${ORG_A}`, `${A}/`, NOT_RECORDED]) {
            assert.ok(isAccountKey(good) && isAccountFilter(good), good);
        }
        assert.ok(isAccountFilter(ALL_ACCOUNTS) && !isAccountKey(ALL_ACCOUNTS));
        // What the page could post that is not one: never a filter.
        for (const bad of [A, `${A.toUpperCase()}/`, `${A}/x`, `/${ORG_A}`, `${A}/${ORG_A}/`, '', 'ALL', 42, null, undefined]) {
            assert.ok(!isAccountFilter(bad), String(bad));
        }
        assert.ok(isAccountId(A) && !isAccountId(`${A}/`) && !isAccountId(A.toUpperCase()));
    });

    /** An account as the history numbered it: its numbers, how many organizations its account has, and its first use. */
    const seenAs = (owner: SessionOwner | null, ordinal: number | null = null, organization: number | null = 1, organizations = 1, firstTs = 0): AccountSeen => ({
        key: accountKey(owner),
        owner,
        firstTs,
        ordinal: owner ? ordinal : null,
        organizationOrdinal: owner ? organization : null,
        organizations: owner ? organizations : 0,
    });
    const ownerOf = (accountUuid: string, organizationUuid: string | null = null): SessionOwner => ({ accountUuid, organizationUuid });

    test("labels are Claude Code's own: the email, and the organization's name unless it is a personal account's", () => {
        const labels = accountLabels(
            [seenAs(ownerOf(A, ORG_A), 1), seenAs(ownerOf(B), 2), seenAs(null)],
            [
                { accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' },
                { accountUuid: B, organizationUuid: null, email: 'b@example.com', organizationName: "b@example.com's Organization" },
            ],
            {},
        );
        assert.deepStrictEqual(Object.fromEntries([...labels].map(([key, l]) => [key, l.label])), {
            [`${A}/${ORG_A}`]: 'a@example.com (Acme)',
            [`${B}/`]: 'b@example.com',
            [NOT_RECORDED]: 'Not recorded',
        });
    });

    test('an account with no name is named by its number, whatever is named meanwhile; a name you give stands for its email', () => {
        const seen = [seenAs(ownerOf(C), 3), seenAs(ownerOf(A, ORG_A), 1), seenAs(ownerOf(B), 2)];
        const none = accountLabels(seen, [], {});
        assert.deepStrictEqual([...seen].map(s => none.get(s.key)?.label), ['Account 3', 'Account 1', 'Account 2']);
        // B named by Claude Code, A by you: C keeps its number.
        const named = accountLabels(seen, [{ accountUuid: B, organizationUuid: null, email: 'b@example.com', organizationName: null }], { [A]: 'Work' });
        assert.deepStrictEqual(
            [...seen].map(s => [named.get(s.key)?.label, named.get(s.key)?.named, named.get(s.key)?.claudeName]),
            [['Account 3', false, null], ['Work', true, null], ['b@example.com', false, null]],
        );
        // Named by you where Claude Code names it too: its name is kept beside yours.
        const both = accountLabels(seen, [{ accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' }], { [A]: 'Work' });
        assert.deepStrictEqual([both.get(`${A}/${ORG_A}`)?.label, both.get(`${A}/${ORG_A}`)?.claudeName], ['Work (Acme)', 'a@example.com (Acme)']);
    });

    test("an account's number is the one the history gave it, never a place among the accounts left", () => {
        // A, number 1, has no session left: B and C keep theirs.
        const labels = accountLabels([seenAs(ownerOf(B), 2), seenAs(ownerOf(C), 3)], [], {});
        assert.deepStrictEqual([labels.get(`${B}/`)?.label, labels.get(`${C}/`)?.label], ['Account 2', 'Account 3']);
    });

    test("an account's second organization, unnamed, is told apart by its own number, and a label is cut where Claude Code cuts it", () => {
        const seen = [seenAs(ownerOf(A, ORG_A), 1, 1, 2), seenAs(ownerOf(A, ORG_A2), 1, 2, 2)];
        const names = [{ accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: null }];
        const labels = accountLabels(seen, names, {});
        assert.deepStrictEqual([labels.get(`${A}/${ORG_A}`)?.label, labels.get(`${A}/${ORG_A2}`)?.label], ['a@example.com (organization 1)', 'a@example.com (organization 2)']);
        // The first one's sessions gone: the second keeps its number.
        assert.strictEqual(accountLabels(seen.slice(1), names, {}).get(`${A}/${ORG_A2}`)?.label, 'a@example.com (organization 2)');
        const long = accountLabels([seenAs(ownerOf(A, ORG_A), 1)], [{ accountUuid: A, organizationUuid: ORG_A, email: `${'x'.repeat(90)}@example.com`, organizationName: null }], {});
        const label = long.get(`${A}/${ORG_A}`)?.label ?? '';
        assert.deepStrictEqual([[...label].length, label.endsWith('…')], [80, true]);
    });

    test("accounts are numbered once, by first use, after those numbered; an account's new organization takes its account's number and the next of its own", () => {
        const numbered = new Map([
            [`${A}/${ORG_A}`, { ordinal: 1, organization: 1 }],
            [`${B}/`, { ordinal: 2, organization: 1 }],
        ]);
        const given = numberAccounts(numbered, [ownerOf(C), ownerOf(A, ORG_A2), ownerOf(A, ORG_A), ownerOf(C), ownerOf(B, ORG_A)]);
        assert.deepStrictEqual(Object.fromEntries(given), {
            [`${C}/`]: { ordinal: 3, organization: 1 },
            [`${A}/${ORG_A2}`]: { ordinal: 1, organization: 2 },
            [`${B}/${ORG_A}`]: { ordinal: 2, organization: 2 },
        });
        assert.deepStrictEqual(Object.fromEntries(numberAccounts(new Map(), [ownerOf(B), ownerOf(A)])), {
            [`${B}/`]: { ordinal: 1, organization: 1 },
            [`${A}/`]: { ordinal: 2, organization: 1 },
        });
        // Whatever order the numbers kept come in: after the highest.
        const kept = new Map([
            [`${B}/`, { ordinal: 2, organization: 1 }],
            [`${A}/${ORG_A2}`, { ordinal: 1, organization: 2 }],
            [`${A}/${ORG_A}`, { ordinal: 1, organization: 1 }],
        ]);
        assert.deepStrictEqual(Object.fromEntries(numberAccounts(kept, [ownerOf(A), ownerOf(C)])), {
            [`${A}/`]: { ordinal: 1, organization: 3 },
            [`${C}/`]: { ordinal: 3, organization: 1 },
        });
    });

    test('labels that would read alike are told apart by the first digits of what differs', () => {
        const seen = [seenAs(ownerOf(A, ORG_A), 1, 1, 2), seenAs(ownerOf(A, ORG_A2), 1, 2, 2), seenAs(ownerOf(B), 2), seenAs(ownerOf(C), 3)];
        const names = [
            { accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' },
            { accountUuid: A, organizationUuid: ORG_A2, email: 'a@example.com', organizationName: 'Acme' },
            { accountUuid: B, organizationUuid: null, email: 'b@example.com', organizationName: null },
        ];
        // Two organizations of one name, and a name you gave that is another account's email.
        const labels = accountLabels(seen, names, { [C]: 'b@example.com' });
        assert.deepStrictEqual(seen.map(x => labels.get(x.key)?.label), [
            `a@example.com (Acme) · ${A.slice(0, 8)}/${ORG_A.slice(0, 8)}`,
            `a@example.com (Acme) · ${A.slice(0, 8)}/${ORG_A2.slice(0, 8)}`,
            `b@example.com · ${B.slice(0, 8)}`,
            `b@example.com · ${C.slice(0, 8)}`,
        ]);
        // A name you gave that reads as the sessions that record none.
        const plain = accountLabels([seenAs(ownerOf(B), 1), seenAs(null)], [], { [B]: 'Not recorded' });
        assert.deepStrictEqual([plain.get(`${B}/`)?.label, plain.get('none')?.label], [`Not recorded · ${B.slice(0, 8)}`, 'Not recorded']);
    });

    test('labels told apart stay apart: two accounts in one organization, one with another of that name too, none without one, and digits alike', () => {
        // A in X and in Y, B in X, all three 'Work (Acme)'.
        const mixed = accountLabels(
            [seenAs(ownerOf(A, ORG_A), 1, 1, 2), seenAs(ownerOf(A, ORG_A2), 1, 2, 2), seenAs(ownerOf(B, ORG_A), 2)],
            [
                { accountUuid: A, organizationUuid: ORG_A, email: null, organizationName: 'Acme' },
                { accountUuid: A, organizationUuid: ORG_A2, email: null, organizationName: 'Acme' },
                { accountUuid: B, organizationUuid: ORG_A, email: null, organizationName: 'Acme' },
            ],
            { [A]: 'Work', [B]: 'Work' },
        );
        assert.deepStrictEqual(
            [...mixed.values()].map(l => l.label),
            [`Work (Acme) · ${A.slice(0, 8)}/${ORG_A.slice(0, 8)}`, `Work (Acme) · ${A.slice(0, 8)}/${ORG_A2.slice(0, 8)}`, `Work (Acme) · ${B.slice(0, 8)}`],
        );
        // An organization whose name reads as A's own with none, and two
        // accounts whose ids begin alike: the whole ids for those alone.
        const D = '11111111-9999-4333-8444-555555555555';
        const labels = accountLabels(
            [seenAs(ownerOf(A, ORG_A2), 1, 1, 2), seenAs(ownerOf(A), 1, 2, 2), seenAs(ownerOf(C), 2), seenAs(ownerOf(D), 3)],
            [{ accountUuid: A, organizationUuid: ORG_A2, email: null, organizationName: 'organization 2' }],
            { [A]: 'Work', [C]: 'Home', [D]: 'Home' },
        );
        assert.deepStrictEqual(
            [...labels.values()].map(l => l.label),
            [`Work (organization 2) · ${A.slice(0, 8)}/${ORG_A2.slice(0, 8)}`, `Work (organization 2) · ${A.slice(0, 8)}/no organization`, `Home · ${C}`, `Home · ${D}`],
        );
        // A name you gave that reads as another's label once told apart: the same, or with a Cyrillic o.
        for (const name of [`Work · ${B.slice(0, 8)}`, `W${char(0x43e)}rk · ${B.slice(0, 8)}`]) {
            const told = [...accountLabels([seenAs(ownerOf(B), 1), seenAs(ownerOf(C), 2), seenAs(ownerOf(A), 3)], [], { [B]: 'Work', [C]: 'Work', [A]: name }).values()].map(l => l.label);
            assert.deepStrictEqual(told, [`Work · ${B}`, `Work · ${C}`, name], name);
        }
    });

    test('an account the history has not numbered yet is told by the first digits of its id, an organization of it likewise', () => {
        const labels = accountLabels(
            [seenAs(ownerOf(A, ORG_A), null, null, 3), seenAs(ownerOf(A), null, null, 3), seenAs(ownerOf(B), 2)],
            [],
            {},
        );
        assert.deepStrictEqual(
            [labels.get(`${A}/${ORG_A}`)?.label, labels.get(`${A}/`)?.label, labels.get(`${B}/`)?.label],
            [`Account ${A.slice(0, 8)} (organization ${ORG_A.slice(0, 8)})`, `Account ${A.slice(0, 8)} (no organization)`, 'Account 2'],
        );
        const numberedOrganization = accountLabels([seenAs(ownerOf(A, ORG_A), 1, 2, 2)], [], {}).get(`${A}/${ORG_A}`);
        assert.deepStrictEqual([numberedOrganization?.label, numberedOrganization?.organization], ['Account 1 (organization 2)', 'organization 2']);
        assert.strictEqual(accountLabels([seenAs(ownerOf(B), 1)], [], {}).get(`${B}/`)?.organization, null);
        // Named by you, the organization it names is said as well.
        const given = accountLabels([seenAs(ownerOf(A, ORG_A), 1)], [{ accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' }], { [A]: 'Work' });
        assert.deepStrictEqual([given.get(`${A}/${ORG_A}`)?.label, given.get(`${A}/${ORG_A}`)?.organization], ['Work (Acme)', 'Acme']);
    });

    test("labels that read alike in another style or case are told apart too, and none takes the filter's own", () => {
        const styled = String.fromCodePoint(0x1d5a0, 0x1d5bc, 0x1d5c6, 0x1d5be);
        const labels = accountLabels([seenAs(ownerOf(A), 1), seenAs(ownerOf(B), 2), seenAs(ownerOf(C), 3)], [], { [A]: 'Acme', [B]: styled, [C]: 'ACME' });
        assert.deepStrictEqual([...labels.values()].map(l => l.label), [`Acme · ${A.slice(0, 8)}`, `${styled} · ${B.slice(0, 8)}`, `ACME · ${C.slice(0, 8)}`]);
        const all = accountLabels([seenAs(ownerOf(A), 1), seenAs(ownerOf(B), 2)], [], { [A]: 'All accounts' });
        assert.deepStrictEqual([all.get(`${A}/`)?.label, all.get(`${B}/`)?.label], [`All accounts · ${A.slice(0, 8)}`, 'Account 2']);
    });

    test('labels that show the same, or would in one case, in letters of another script or as Unicode lists them confusable, are told apart; labels that show otherwise in every case are not', () => {
        const toldApart = (a: string, b: string) => {
            const labels = accountLabels([seenAs(ownerOf(A), 1), seenAs(ownerOf(B), 2)], [], { [A]: a, [B]: b });
            return [labels.get(`${A}/`)?.label, labels.get(`${B}/`)?.label].every(label => label?.includes(' · ') === true);
        };
        const [cyrillicA, cyrillicSmallA, cyrillicSmallEm] = [char(0x0410), char(0x0430), char(0x043c)];
        const cyrillicIbm = String.fromCodePoint(0x0406, 0x0412, 0x041c);
        const alike: [string, string][] = [
            // A Cyrillic capital A where the Latin one is; in lower case, as either.
            ['Acme', `${cyrillicA}cme`],
            ['ACME', `${cyrillicSmallA}cme`],
            [`p${cyrillicSmallA}yp${cyrillicSmallA}l`, 'paypal'],
            // Three Cyrillic capitals that show as IBM.
            ['IBM', cyrillicIbm],
            // Letters of one script that Unicode lists as confusable: rn and m, I and l, 0 and O, and so in lower case.
            ['matteo@example.com', 'rnatteo@example.com'],
            ['MATTEO@EXAMPLE.COM', 'rnatteo@example.com'],
            ['Ian', 'lan'],
            ['lan', 'IAN'],
            // A capital I shows as l, which is L in lower case: alike in one case, as Acme and ACME are.
            ['ALI', 'ALL'],
            ['G00GLE', 'GOOGLE'],
            ['Account 1', 'Account l'],
            // Katakana ro and the ideograph for mouth.
            [char(0x30ed), char(0x53e3)],
            // In one compatibility form, as before, though Unicode's confusables read it as another: a superscript two;
            // and that form as they read it, beside an m.
            [`x${char(0xb2)}`, 'x2'],
            [`m${char(0xb2)}`, 'rn2'],
            // A squared capital A, which has no lower case: in its compatibility form, A, then in lower case.
            [`${char(0x1f130)}cme`, 'acme'],
            // A Cyrillic capital em shows as M, which in lower case shows as rn.
            [`${char(0x41c)}atteo@example.com`, 'rnatteo@example.com'],
            // A superscript zero, whose compatibility form 0 shows as O.
            ['acmeO', `acme${char(0x2070)}`],
        ];
        for (const [a, b] of alike) {
            assert.ok(toldApart(a, b), `${a} and ${b}`);
        }
        const otherwise: [string, string][] = [
            // A Cyrillic small em shows as a small capital M, not as m.
            ['Acme', `A${char(0x0441)}${cyrillicSmallEm}e`],
            // A dotted i is not an l, and nothing makes r, t, u and y one letter.
            ['ian', 'lan'],
            ['Ali', 'All'],
            ['matt@example.com', 'mary@example.com'],
            ['peter@example.com', 'petey@example.com'],
            ['straße', 'strasse'],
        ];
        for (const [a, b] of otherwise) {
            assert.ok(!toldApart(a, b), `${a} and ${b}`);
        }
        // A name you gave of two capital I where the filter's own has l.
        const all = accountLabels([seenAs(ownerOf(A), 1), seenAs(ownerOf(B), 2)], [], { [A]: 'AII accounts' });
        assert.deepStrictEqual([all.get(`${A}/`)?.label, all.get(`${B}/`)?.label], [`AII accounts · ${A.slice(0, 8)}`, 'Account 2']);
        // ian reads as Ian in one case, which shows as lan: all three told apart, though ian does not show as lan, in any order.
        const names = ['ian', 'Ian', 'lan'];
        const ids = [A, B, C];
        for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
            const three = accountLabels(ids.map((id, i) => seenAs(ownerOf(id), i + 1)), [], Object.fromEntries(order.map((n, i) => [ids[i], names[n]])));
            assert.deepStrictEqual([...three.values()].map(l => l.label), order.map((n, i) => `${names[n]} · ${ids[i].slice(0, 8)}`), order.join());
        }
    });

    test("a skeleton is a text as Unicode's confusables read it, from the table's first entry to its last", () => {
        // The first entry and the last; a run of fullwidth letters, its first and last and the one after it, which is not one more.
        assert.strictEqual(skeleton('"'), "''");
        assert.strictEqual(skeleton(char(0x32a8f)), char(0x2edb5));
        assert.deepStrictEqual([skeleton(char(0xff12)), skeleton(char(0xff28)), skeleton(char(0xff29)), skeleton(char(0xff2a)), skeleton(char(0xff3f)), skeleton(char(0xff40))], ['2', 'H', 'l', 'J', '_', "'"]);
        // A prototype of more than one character, one Unicode gives with its marks out of order, and one character of each kind left as it is.
        assert.strictEqual(skeleton('m'), 'rn');
        assert.strictEqual(skeleton(char(0xfdf2)), String.fromCodePoint(0x6c, 0x644, 0x644, 0xe48, 0x10d27, 0x6f));
        assert.deepStrictEqual([skeleton('a'), skeleton('l'), skeleton('O'), skeleton('rn')], ['a', 'l', 'O', 'rn']);
        // Decomposed, before and after, so that two marks whose prototypes take each other's order are in order;
        // without what draws nothing, a format character or a letter, a Hangul filler; and the same for text that shows the same.
        assert.strictEqual(skeleton('é'), `e${char(0x301)}`);
        assert.strictEqual(skeleton(char(0x451)), `e${char(0x308)}`);
        assert.strictEqual(skeleton(`a${char(0x5a4)}${char(0x5ad)}`), `a${char(0x596)}${char(0x59a)}`);
        assert.strictEqual(skeleton(`a${char(0xad)}b`), 'ab');
        assert.strictEqual(skeleton(`a${char(0x3164)}b`), 'ab');
        assert.strictEqual(skeleton(`p${char(0x0430)}yp${char(0x0430)}l`), skeleton('paypal'));
        assert.strictEqual(skeleton(String.fromCodePoint(0x1d400)), 'A');
    });

    test('a name you give stands in place of the email, as its labels show it, else of its number, or of its id until it has one', () => {
        const seen = [seenAs(ownerOf(A, ORG_A), 2)];
        assert.strictEqual(nameReplaces(A, seen, [{ accountUuid: A, organizationUuid: ORG_A2, email: 'a@example.com', organizationName: 'Beta' }]), 'a@example.com');
        assert.strictEqual(nameReplaces(A, seen, [{ accountUuid: A, organizationUuid: ORG_A, email: null, organizationName: "p@example.com's Organization" }]), 'p@example.com');
        assert.strictEqual(nameReplaces(A, seen, []), 'Account 2');
        assert.strictEqual(nameReplaces(B, seen, []), 'its number');
        // One the history has not numbered yet: the first digits of its id, as its label shows them meanwhile.
        const unnumbered = [seenAs(ownerOf(A, ORG_A), null)];
        assert.strictEqual(nameReplaces(A, unnumbered, []), 'Account 0f1e2d3c');
        assert.strictEqual(accountLabels(unnumbered, [], {}).get(`${A}/${ORG_A}`)?.label.startsWith('Account 0f1e2d3c'), true);
    });

    test("a personal organization's name gives its email where nothing else does, and a long email is cut before its organization", () => {
        const seen = [seenAs(ownerOf(A, ORG_A), 1)];
        const personal = accountLabels(seen, [{ accountUuid: A, organizationUuid: ORG_A, email: null, organizationName: "a@example.com's Organization" }], {});
        assert.strictEqual(personal.get(`${A}/${ORG_A}`)?.label, 'a@example.com');
        const long = accountLabels(seen, [{ accountUuid: A, organizationUuid: ORG_A, email: `${'x'.repeat(90)}@example.com`, organizationName: 'Acme Corp' }], {});
        const label = long.get(`${A}/${ORG_A}`)?.label ?? '';
        assert.ok(label.endsWith('… (Acme Corp)') && [...label].length === 80, label);
    });

    test('a name keeps nothing that could hide or reorder what it shows, and the names you give are only ids with a name', () => {
        const hidden = `Wo${char(0x202e)}rk${char(0x200b)}${char(0x0007)}\n\t  Org`;
        assert.strictEqual(showable(hidden, 60), 'Work Org');
        // Invisible tags, a Mongolian vowel separator and interlinear annotations, past the basic plane or not.
        assert.strictEqual(showable(`Work${char(0xe0041)}${char(0xe007f)}${char(0x180e)}${char(0xfff9)}`, 60), 'Work');
        // And every other character that draws nothing, assigned or not: a
        // grapheme joiner, variation selectors, fillers, unassigned tags.
        for (const code of [0x034f, 0xfe0f, 0xe0100, 0x115f, 0x17b4, 0x2065, 0x3164, 0xffa0, 0xe0000, 0xe0002]) {
            assert.strictEqual(showable(`Ac${char(code)}me`, 60), 'Acme', code.toString(16));
        }
        // One normal form: a letter and its accent read as the letter they make.
        assert.strictEqual(showable(`Caf${char(0x65)}${char(0x301)}`, 60), `Caf${char(0xe9)}`);
        // The blank Braille cell draws as a space, and is one.
        assert.strictEqual(showable(`Acme${char(0x2800)}`, 60), 'Acme');
        assert.strictEqual(showable(char(0x2800), 60), null);
        assert.strictEqual(showable(`  ${char(0x2028)} `, 60), null);
        assert.strictEqual(showable(42, 60), null);
        assert.strictEqual(showable('x'.repeat(70), 60)?.length, 60);
        assert.deepStrictEqual(givenNames({ [A.toUpperCase()]: ' Work ', [B]: '', [C]: 7, 'not-an-id': 'X' }), { [A]: 'Work' });
        assert.deepStrictEqual(givenNames(['Work']), {});
        assert.deepStrictEqual(givenNames('Work'), {});
    });
});

suite("usage accounts: Codex's", () => {
    const USER = 'user-Q7mV2xK9aBcD3eFg4HiJ5kLm';
    const WORKSPACE = '5f0e8a1c-2b3d-4e5f-8a9b-0c1d2e3f4a5b';
    const WORKSPACE_2 = '6a1f9b2d-3c4e-4f50-9b8a-1d2e3f4a5b6c';
    const codexSeen = (accountUuid: string | null, organizationUuid: string | null, plan: string | null, ordinal: number | null = 1, organization: number | null = 1, organizations = 1): AccountSeen => {
        const owner = accountUuid === null ? null : { accountUuid, organizationUuid };
        return {
            key: accountKey(owner, 'codex'),
            owner,
            firstTs: 0,
            ordinal: owner ? ordinal : null,
            organizationOrdinal: owner ? organization : null,
            organizations: owner ? organizations : 0,
            plan,
        };
    };

    test("a Codex key is its agent's, its user and workspace as written; never one of Claude Code's, whatever its ids", () => {
        assert.strictEqual(accountKey({ accountUuid: USER, organizationUuid: WORKSPACE }, 'codex'), `codex:${USER}/${WORKSPACE}`);
        assert.strictEqual(accountKey({ accountUuid: USER, organizationUuid: null }, 'codex'), `codex:${USER}/`);
        assert.strictEqual(accountKey(null, 'codex'), CODEX_NOT_RECORDED);
        // A Codex user whose id reads as a Claude account's is still Codex's.
        assert.notStrictEqual(accountKey({ accountUuid: A, organizationUuid: null }, 'codex'), accountKey({ accountUuid: A, organizationUuid: null }));
        for (const key of [`codex:${USER}/${WORKSPACE}`, `codex:${USER}/`, CODEX_NOT_RECORDED, `codex:${A}/`]) {
            assert.ok(isAccountKey(key) && isAccountFilter(key) && keyAgent(key) === 'codex', key);
        }
        assert.deepStrictEqual([keyAgent(`${A}/`), keyAgent(NOT_RECORDED), isNotRecorded(NOT_RECORDED), isNotRecorded(CODEX_NOT_RECORDED), isNotRecorded(`codex:${USER}/`)], [
            'claude-code',
            'claude-code',
            true,
            true,
            false,
        ]);
        // What no reader of Codex's keeps: a slash, a quote, a backslash, a lead dash, past 100 characters, no user.
        for (const bad of ['codex:', 'codex:/', `codex:${USER}`, `codex:${USER}/a/b`, 'codex:user"x/', 'codex:user\\x/', 'codex:-user/', `codex:u${'x'.repeat(100)}/`, 'CODEX:none']) {
            assert.ok(!isAccountKey(bad), bad);
        }
        assert.ok(isCodexAccountId(USER) && isCodexAccountId(A) && !isCodexAccountId(`${USER}/`) && !isCodexAccountId('_proto') && !isCodexAccountId(''));
        // A user Codex calls none is a user: its key has a slash, which no agent's Not recorded has.
        assert.ok(isAccountKey('codex:none/') && !isNotRecorded('codex:none/'));
    });

    test("Codex's labels are Account N, or the name you give its user, with its plan as Codex names it; a second workspace by its number where the plan does not tell it; one not numbered yet by its user's id", () => {
        const labels = (seen: AccountSeen[], given: Record<string, string> = {}) => [...accountLabels(seen, [], {}, codexGivenNames(given))].map(([key, l]) => [key, l.label, l.organization, l.named]);
        assert.deepStrictEqual(labels([codexSeen(USER, WORKSPACE, 'prolite'), codexSeen(null, null, null)]), [
            [CODEX_NOT_RECORDED, 'Not recorded', null, false],
            [`codex:${USER}/${WORKSPACE}`, 'Account 1 (Pro 100)', 'Pro 100', false],
        ]);
        // Two workspaces of one user: told by their plans; of one plan, by their numbers too; with none, by number alone.
        const two = (planA: string | null, planB: string | null) =>
            labels([codexSeen(USER, WORKSPACE, planA, 2, 1, 2), codexSeen(USER, WORKSPACE_2, planB, 2, 2, 2)]).map(([, label]) => label);
        assert.deepStrictEqual(two('plus', 'team'), ['Account 2 (Plus)', 'Account 2 (Business)']);
        assert.deepStrictEqual(two('plus', 'plus'), ['Account 2 (Plus, workspace 1)', 'Account 2 (Plus, workspace 2)']);
        assert.deepStrictEqual(two(null, 'plus'), ['Account 2 (workspace 1)', 'Account 2 (Plus)']);
        // Two words Codex has for one plan are one plan, as shown: told apart by number, not by their ids' digits.
        assert.deepStrictEqual(two('team', 'self_serve_business_usage_based'), ['Account 2 (Business, workspace 1)', 'Account 2 (Business, workspace 2)']);
        assert.deepStrictEqual(two('enterprise', 'business'), ['Account 2 (Enterprise, workspace 1)', 'Account 2 (Enterprise, workspace 2)']);
        // Labels still alike, told apart by their ids' digits: a missing workspace said as Codex would say it.
        const alike = labels([codexSeen(USER, WORKSPACE, 'plus'), codexSeen(USER, null, 'plus')]).map(([, label]) => label);
        assert.deepStrictEqual(alike, ['Account 1 (Plus) · user-Q7m/5f0e8a1c', 'Account 1 (Plus) · user-Q7m/no workspace']);
        // A name you give stands for the user, beside each workspace's plan; ids are kept as written, case and all.
        assert.deepStrictEqual(labels([codexSeen(USER, WORKSPACE, 'plus')], { [USER]: ' Work ', [USER.toLowerCase()]: 'Other' }).map(([, label, , named]) => [label, named]), [
            ['Work (Plus)', true],
        ]);
        // Not numbered yet: the first characters of its user's id after user-.
        assert.deepStrictEqual(labels([codexSeen(USER, null, null, null)]).map(([, label]) => label), ['Account Q7mV2xK9']);
        // A plan newer than this list, as written; one of Codex's own, as Codex names it.
        assert.deepStrictEqual([planName('ultra_max'), planName('self_serve_business_prolite'), planName('constructor'), PLAN_NAMES.pro], [
            'ultra max',
            'Business Premium',
            'constructor',
            'Pro 200',
        ]);
    });

    test("Claude Code's labels and Codex's are each told apart among their own: a Codex account is never given digits for reading as a Claude account's", () => {
        const claude = { key: `${A}/`, owner: { accountUuid: A, organizationUuid: null }, firstTs: 0, ordinal: 1, organizationOrdinal: 1, organizations: 1 };
        const labels = accountLabels([claude, codexSeen(USER, null, null)], [], {}, {});
        assert.deepStrictEqual([labels.get(`${A}/`)?.label, labels.get(`codex:${USER}/`)?.label], ['Account 1', 'Account 1']);
    });

    test("the names you give Codex's accounts are ids as Codex writes them: case kept, nothing else taken, and a lookup finds no inherited name", () => {
        const names = codexGivenNames({ [USER]: ' Work ', 'user/x': 'X', '': 'Y', constructor: 'Z', [WORKSPACE]: 7, other: '' });
        assert.deepStrictEqual({ ...names }, { [USER]: 'Work', constructor: 'Z' });
        assert.strictEqual(Object.getPrototypeOf(names), null);
        assert.ok(!('toString' in codexGivenNames({})));
        assert.deepStrictEqual([codexGivenNames(['Work']), codexGivenNames('Work'), codexGivenNames(null)].map(n => ({ ...n })), [{}, {}, {}]);
        // A user whose id is an inherited name has no name it was not given, whatever object holds the names.
        for (const given of [codexGivenNames({}), {}, undefined]) {
            assert.strictEqual(accountLabels([codexSeen('toString', null, null)], [], {}, given).get('codex:toString/')?.label, 'Account 1');
        }
        // What a name replaces: its number, or the characters of its id until it has one.
        assert.deepStrictEqual(
            [codexNameReplaces(USER, [codexSeen(USER, null, null, 3)]), codexNameReplaces(USER, [codexSeen(USER, null, null, null)]), codexNameReplaces(USER, [])],
            ['Account 3', 'Account Q7mV2xK9', 'its number'],
        );
    });
});

suite("usage accounts: Claude Code's configuration", () => {
    let tmp: string;

    setup(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-accounts-'));
    });

    teardown(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    const write = (name: string, value: string | object): string => {
        const file = path.join(tmp, name);
        fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
        return file;
    };

    test('only the two keys at the top are taken: the same names nested deeper, and every other value, are skipped unparsed', () => {
        const config = JSON.stringify({
            numStartups: 12,
            projects: { '/repo': { oauthAccount: { accountUuid: B }, history: ['{"oauthAccount":', '\\"}', '}]'] } },
            'oauth\\Account': 'escaped key',
            empty: {},
            list: [1, [2, { a: '}' }], 'x'],
            flag: true,
            nothing: null,
            oauthAccount: { accountUuid: A, emailAddress: 'a@example.com', organizationUuid: ORG_A, organizationName: 'Acme', fullName: 'kept nowhere' },
            knownAccounts: { [B]: { emailAddress: 'b@example.com', organizations: { '': null, [ORG_A2]: 'Other' } } },
        });
        const found = topLevel(Buffer.from(config), new Set(['oauthAccount', 'knownAccounts', 'empty', 'flag', 'nothing', 'list']));
        assert.deepStrictEqual(found.get('oauthAccount'), JSON.parse(config).oauthAccount);
        assert.deepStrictEqual([found.get('empty'), found.get('flag'), found.get('nothing'), found.get('list')], [{}, true, null, [1, [2, { a: '}' }], 'x']]);
        assert.ok(found.has('knownAccounts'));
        // A key given twice is its last value, as JSON.parse takes it.
        assert.deepStrictEqual(topLevel(Buffer.from('{"a": 1, "a": 2}'), new Set(['a'])).get('a'), 2);
        // A byte order mark is let pass; what cannot be read keeps what came before it.
        assert.deepStrictEqual(topLevel(Buffer.from(`${char(0xfeff)}{"a": 1, "b": [}`), new Set(['a', 'b'])), new Map([['a', 1]]));
        assert.deepStrictEqual(topLevel(Buffer.from('["a"]'), new Set(['a'])).size, 0);
        assert.deepStrictEqual(topLevel(Buffer.from('{"a": "unclosed'), new Set(['a'])).size, 0);
        assert.deepStrictEqual(topLevel(Buffer.from(''), new Set(['a'])).size, 0);
    });

    test('the account signed in now and every one Claude Code has known, each field checked, the rest of the file ignored', () => {
        const file = write('.claude.json', {
            oauthAccount: { accountUuid: A.toUpperCase(), emailAddress: `a@example.com${char(0x202e)}`, organizationUuid: ORG_A, organizationName: 'Acme' },
            knownAccounts: {
                [A]: { emailAddress: 'a@example.com', organizations: { [ORG_A]: 'Acme Old', [ORG_A2]: null } },
                [B]: { emailAddress: 'b@example.com', organizations: { '': null, 'not-an-id': 'X' } },
                'not-an-id': { emailAddress: 'x@example.com', organizations: { '': null } },
                [C]: 'not an object',
            },
        });
        const read = readClaudeAccounts([file]);
        assert.deepStrictEqual(read.current, [{ accountUuid: A, organizationUuid: ORG_A }]);
        assert.deepStrictEqual(read.names, [
            // The one signed in now first: its name wins.
            { accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' },
            { accountUuid: A, organizationUuid: ORG_A2, email: 'a@example.com', organizationName: null },
            { accountUuid: B, organizationUuid: null, email: 'b@example.com', organizationName: null },
        ]);
        // What the account signed in now leaves out, its list may say, as Claude Code itself takes it.
        const partial = write('partial.json', {
            oauthAccount: { accountUuid: A, emailAddress: 'a@example.com', organizationUuid: ORG_A },
            knownAccounts: { [A]: { emailAddress: 'a@example.com', organizations: { [ORG_A]: 'Acme' } } },
        });
        assert.deepStrictEqual(readClaudeAccounts([partial]).names, [{ accountUuid: A, organizationUuid: ORG_A, email: 'a@example.com', organizationName: 'Acme' }]);
    });

    test("names from every file, the one Claude Code wrote last first; only those said to tell which account it is signed in to now", () => {
        // An older file, signed in to B, that knew A's organization's name;
        // a newer one, signed in to A, that leaves the name out.
        const older = write('older.json', {
            oauthAccount: { accountUuid: B, emailAddress: 'b@example.com' },
            knownAccounts: { [A]: { emailAddress: 'old@example.com', organizations: { [ORG_A]: 'Acme' } } },
        });
        const newer = write('newer.json', { oauthAccount: { accountUuid: A, emailAddress: 'a@example.com', organizationUuid: ORG_A } });
        const at = (file: string, seconds: number) => fs.utimesSync(file, new Date(seconds * 1000), new Date(seconds * 1000));
        at(older, 1_900_000_000);
        at(newer, 2_000_000_000);
        // Listed older first, as two roots' files can be: the newer's name stands all the same.
        const read = readClaudeAccounts([older, newer], [newer]);
        assert.deepStrictEqual(
            read.names.map(n => [n.accountUuid, n.organizationUuid, n.email, n.organizationName]),
            [
                [A, ORG_A, 'a@example.com', 'Acme'],
                [B, null, 'b@example.com', null],
            ],
        );
        assert.deepStrictEqual(read.current, [{ accountUuid: A, organizationUuid: ORG_A }]);
        // Every file, where none is said.
        assert.deepStrictEqual(readClaudeAccounts([older, newer]).current.map(o => o.accountUuid).sort(), [A, B].sort());
    });

    test('a file missing, not a file, too large or not JSON says nothing; one unchanged is not read again', () => {
        assert.deepStrictEqual(readClaudeAccounts([path.join(tmp, 'missing.json'), tmp, write('bad.json', '{"oauthAccount": {')]), { names: [], current: [] });
        // Past the cap, a file is not read, whatever it would have said.
        const signedIn = JSON.stringify({ oauthAccount: { accountUuid: A, emailAddress: 'a@example.com' } });
        const big = write('big.json', `${signedIn.slice(0, -1)}, "pad": "${' '.repeat(MAX_CONFIG_BYTES - signedIn.length)}"}`);
        assert.ok(fs.statSync(big).size > MAX_CONFIG_BYTES);
        assert.deepStrictEqual(readClaudeAccounts([big]), { names: [], current: [] });
        fs.truncateSync(big, signedIn.length - 1);
        fs.appendFileSync(big, '}');
        assert.strictEqual(readClaudeAccounts([big]).names.length, 1, 'the same file under the cap');

        const file = write('.claude.json', { oauthAccount: { accountUuid: A, emailAddress: 'a@example.com' } });
        assert.strictEqual(readClaudeAccounts([file]).names[0]?.email, 'a@example.com');
        // Changed under it, as Claude Code rewrites it at a login: read again.
        fs.writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: B, emailAddress: 'b@example.com' } }));
        fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
        assert.strictEqual(readClaudeAccounts([file]).names[0]?.email, 'b@example.com');
    });

    test("each root's configuration file is found as Claude Code finds its own, and only those that are files", () => {
        const home = path.join(tmp, 'home');
        const claude = path.join(home, '.claude');
        const custom = path.join(tmp, 'custom');
        for (const dir of [path.join(claude, 'projects'), path.join(custom, 'projects')]) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(path.join(home, '.claude.json'), '{}');
        fs.writeFileSync(path.join(custom, '.claude.json'), '{}');
        const resolveAll = (env: NodeJS.ProcessEnv = {}) => {
            const resolved = resolveRoots({ setting: '', editorEnvironment: undefined, env, home, platform: process.platform, confineTo: [tmp] });
            const relative = (files: string[]) => files.map(f => path.relative(fs.realpathSync.native(tmp), f));
            return { names: relative(resolved.accountFiles), signedIn: relative(resolved.signedInFiles) };
        };
        const resolve = (env: NodeJS.ProcessEnv = {}) => resolveAll(env).names;
        // ~/.claude read without CLAUDE_CONFIG_DIR: ~/.claude.json.
        assert.deepStrictEqual(resolveAll(), { names: [path.join('home', '.claude.json')], signedIn: [path.join('home', '.claude.json')] });
        // A folder CLAUDE_CONFIG_DIR names: its own, besides ~/.claude's, each saying who is signed in there.
        const both = [path.join('custom', '.claude.json'), path.join('home', '.claude.json')];
        assert.deepStrictEqual(resolveAll({ CLAUDE_CONFIG_DIR: custom }), { names: both, signedIn: both });
        // ~/.claude named by CLAUDE_CONFIG_DIR at times, and not at others:
        // both its files name accounts, the one Claude Code wrote last first,
        // and only that one says which is signed in now.
        fs.writeFileSync(path.join(claude, '.claude.json'), '{}');
        const at = (file: string, seconds: number) => fs.utimesSync(file, new Date(seconds * 1000), new Date(seconds * 1000));
        at(path.join(claude, '.claude.json'), 2_000_000_000);
        at(path.join(home, '.claude.json'), 1_900_000_000);
        assert.deepStrictEqual(resolveAll(), {
            names: [path.join('home', '.claude', '.claude.json'), path.join('home', '.claude.json')],
            signedIn: [path.join('home', '.claude', '.claude.json')],
        });
        at(path.join(home, '.claude.json'), 2_100_000_000);
        assert.deepStrictEqual(resolveAll(), {
            names: [path.join('home', '.claude.json'), path.join('home', '.claude', '.claude.json')],
            signedIn: [path.join('home', '.claude.json')],
        });
        // The older name, while it holds something, is the one Claude Code reads.
        fs.writeFileSync(path.join(custom, '.config.json'), '{}');
        assert.deepStrictEqual(resolve({ CLAUDE_CONFIG_DIR: custom })[0], path.join('custom', '.config.json'));
        fs.writeFileSync(path.join(custom, '.config.json'), '');
        assert.deepStrictEqual(resolve({ CLAUDE_CONFIG_DIR: custom })[0], path.join('custom', '.claude.json'));
    });

    test('under test, a configuration file outside the fixtures is never named, a link that leads out included', function () {
        if (process.platform === 'win32') {
            // Links need privileges there.
            this.skip();
        }
        const home = path.join(tmp, 'home');
        fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-tokenizer-outside-'));
        try {
            fs.writeFileSync(path.join(outside, 'real.json'), '{}');
            fs.symlinkSync(path.join(outside, 'real.json'), path.join(home, '.claude.json'));
            const resolved = resolveRoots({ setting: '', editorEnvironment: undefined, env: {}, home, platform: process.platform, confineTo: [tmp] });
            assert.deepStrictEqual([resolved.roots.length, resolved.accountFiles], [1, []]);
        } finally {
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });
});
