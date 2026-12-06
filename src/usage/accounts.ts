/**
 * Accounts as the usage panel tells them apart: a key for each account and
 * organization requests were made with, and a label. Claude Code's are the
 * Claude account and organization a session was signed in to, labelled as
 * Claude Code itself labels one, `email (Organization)`, from what its
 * configuration named while the history was kept. Codex's are the ChatGPT
 * user and workspace a thread was created with, which Codex names by id
 * alone: `Account 2 (Plus)`, by its number in the history and the plan
 * Codex reported. An account is one agent's, and its key says whose.
 *
 * Pure, and free of `vscode`: the report and the page both use it.
 */

import { CONFUSABLES } from './confusables';
import type { AccountName } from './store';
import type { SessionOwner, UsageProvider } from './types';

/** The agents whose accounts the panel tells apart, in the order it lists them. */
export const ACCOUNT_AGENTS: readonly UsageProvider[] = ['claude-code', 'codex'];

/** The key of Claude Code's sessions whose transcripts record no owner. */
export const NOT_RECORDED = 'none';
/** The key of Codex's threads that name no account. */
export const CODEX_NOT_RECORDED = 'codex:none';
/** The filter that keeps every session. */
export const ALL_ACCOUNTS = 'all';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^${UUID}/(${UUID})?$`);
const ACCOUNT_ID = new RegExp(`^${UUID}$`);
/**
 * A ChatGPT user's or workspace's id as Codex writes it, and as its reader
 * keeps it (see codex.ts): no quote, slash or backslash, so that a key is
 * safe in the page's attributes and selectors, and splits at its slash.
 */
const CODEX_ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,99}';
const CODEX_PREFIX = 'codex:';
const CODEX_KEY = new RegExp(`^${CODEX_PREFIX}${CODEX_ID}/(${CODEX_ID})?$`);
const CODEX_ACCOUNT_ID = new RegExp(`^${CODEX_ID}$`);

/**
 * An owner's key: its account and its organization, empty where it names
 * none; NOT_RECORDED for none. Codex's open with its name, as no Claude
 * Code's does, so that two agents' accounts are never one, whatever their
 * ids.
 */
export function accountKey(owner: SessionOwner | null | undefined, provider: UsageProvider = 'claude-code'): string {
    if (provider === 'codex') {
        return owner ? `${CODEX_PREFIX}${owner.accountUuid}/${owner.organizationUuid ?? ''}` : CODEX_NOT_RECORDED;
    }
    return owner ? `${owner.accountUuid}/${owner.organizationUuid ?? ''}` : NOT_RECORDED;
}

/** The agent whose account `key` is. */
export function keyAgent(key: string): UsageProvider {
    return key.startsWith(CODEX_PREFIX) ? 'codex' : 'claude-code';
}

/** Whether `key` is an agent's sessions that record no account. */
export function isNotRecorded(key: string): boolean {
    return key === NOT_RECORDED || key === CODEX_NOT_RECORDED;
}

/** Whether `value` is a key `accountKey` could have made. */
export function isAccountKey(value: unknown): value is string {
    return typeof value === 'string' && (isNotRecorded(value) || KEY.test(value) || CODEX_KEY.test(value));
}

/** Whether `value` is a ChatGPT user's id as Codex writes it, as the names you give Codex's accounts are keyed. */
export function isCodexAccountId(value: unknown): value is string {
    return typeof value === 'string' && CODEX_ACCOUNT_ID.test(value);
}

/** Whether `value` is an account filter: every session, or one key's. */
export function isAccountFilter(value: unknown): value is string {
    return value === ALL_ACCOUNTS || isAccountKey(value);
}

/** Whether `value` is an account's own id, as the names you give accounts are keyed. */
export function isAccountId(value: unknown): value is string {
    return typeof value === 'string' && ACCOUNT_ID.test(value);
}

/**
 * An account in the history, by key: its number, and its organization's
 * among the account's, as the history gave them (see `numberAccounts`), how
 * many organizations the account has in the history, numbered or not yet,
 * and when it was first used. Null numbers until the history has numbered
 * it, and for the sessions that record none. A Codex account's plan, as
 * the newest of its threads reported it first, where one did.
 */
export interface AccountSeen {
    key: string;
    owner: SessionOwner | null;
    firstTs: number | null;
    ordinal: number | null;
    organizationOrdinal: number | null;
    organizations: number;
    plan?: string | null;
}

/** An account's number in the history, and its organization's among the account's. */
export interface AccountNumber {
    ordinal: number;
    organization: number;
}

/**
 * Number the owners of `unnumbered`, in the order given, which is first use,
 * after those `numbered` already: an account numbered before keeps its
 * number for an organization new to it, which takes the next one among the
 * account's own; a new account takes the next number. A number once given
 * never changes, so a label made of it stays as more accounts come, and as
 * an account's sessions go.
 *
 * @returns the numbers given, by key.
 */
export function numberAccounts(numbered: ReadonlyMap<string, AccountNumber>, unnumbered: readonly SessionOwner[]): Map<string, AccountNumber> {
    const ordinals = new Map<string, number>();
    const organizations = new Map<string, number>();
    let last = 0;
    for (const [key, n] of numbered) {
        const account = key.slice(0, key.indexOf('/'));
        ordinals.set(account, n.ordinal);
        organizations.set(account, Math.max(organizations.get(account) ?? 0, n.organization));
        last = Math.max(last, n.ordinal);
    }
    const given = new Map<string, AccountNumber>();
    for (const owner of unnumbered) {
        const key = accountKey(owner);
        if (numbered.has(key) || given.has(key)) {
            continue;
        }
        let ordinal = ordinals.get(owner.accountUuid);
        if (ordinal === undefined) {
            ordinal = ++last;
            ordinals.set(owner.accountUuid, ordinal);
        }
        const organization = (organizations.get(owner.accountUuid) ?? 0) + 1;
        organizations.set(owner.accountUuid, organization);
        given.set(key, { ordinal, organization });
    }
    return given;
}

/** How one account is shown: its label, and what tells it apart besides. */
export interface AccountLabel {
    label: string;
    /** The organization the label names in brackets, where it names one. */
    organization: string | null;
    /** The name Claude Code gives it, where you gave it another. */
    claudeName: string | null;
    /** Whether you named it, in the setting. */
    named: boolean;
}

/** Claude Code's longest label, which it cuts there. */
const MAX_LABEL = 80;

/** Control characters and line breaks, and the blank Braille cell, which draws as a space: each a space. */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}\u2800]/gu;
/**
 * Format characters, bidirectional ones among them, and every other one
 * Unicode says draws nothing, assigned or not: variation selectors, fillers,
 * tags. None is shown; each could hide or reorder what a name shows, or make
 * two names that read alike differ.
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * `value` as a name can be shown: no character that hides or reorders
 * others, in one normal form, so that two names that read alike are alike,
 * its spaces collapsed, cut to `max`; null when nothing is left.
 */
export function showable(value: unknown, max: number): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const shown = value.replace(INVISIBLE, '').replace(BREAKS, ' ').replace(/\s+/g, ' ').trim().normalize('NFC');
    return shown === '' ? null : [...shown].slice(0, max).join('');
}

/** The longest name you can give an account. */
export const MAX_GIVEN_NAME = 60;

/**
 * The names you gave accounts, from the setting as settings.json has it:
 * only an account id with a name that can be shown, each one cut to
 * MAX_GIVEN_NAME.
 */
export function givenNames(setting: unknown): Record<string, string> {
    const names: Record<string, string> = {};
    if (typeof setting !== 'object' || setting === null || Array.isArray(setting)) {
        return names;
    }
    for (const [id, name] of Object.entries(setting)) {
        const shown = showable(name, MAX_GIVEN_NAME);
        if (isAccountId(id.toLowerCase()) && shown) {
            names[id.toLowerCase()] = shown;
        }
    }
    return names;
}

/**
 * The names Codex's own status line gives its plans (`tui/src/subscription.rs`
 * at rust-v0.172.0), by the word its records write in
 * `rate_limits.plan_type`: as a reader of Codex knows them.
 */
export const PLAN_NAMES: Readonly<Record<string, string>> = {
    free: 'Free',
    go: 'Go',
    plus: 'Plus',
    pro: 'Pro 200',
    prolite: 'Pro 100',
    promax: 'Pro 500',
    team: 'Business',
    self_serve_business_usage_based: 'Business',
    business: 'Enterprise',
    self_serve_business_prolite: 'Business Premium',
    enterprise_cbp_automation: 'Enterprise (Automation)',
    enterprise: 'Enterprise',
    ent26: 'Enterprise',
    enterprise_cbp_usage_based: 'Enterprise',
    edu: 'Edu',
    edu_plus: 'Edu Plus',
    edu_pro: 'Edu Pro',
    sci: 'Academic Researchers',
    sci_plus: 'Academic Researchers Plus',
};

/** A plan's name: Codex's own, else the word its records write, its underscores spaces, for a plan newer than this list. */
export function planName(plan: string): string {
    return Object.hasOwn(PLAN_NAMES, plan) ? PLAN_NAMES[plan] : plan.replace(/_/g, ' ');
}

/**
 * The names you gave Codex's accounts, from their setting as settings.json
 * has it: only a ChatGPT user's id as Codex writes it, case and all, with a
 * name that can be shown, each cut to MAX_GIVEN_NAME. No prototype: an id
 * is looked up as given, whatever it spells.
 */
export function codexGivenNames(setting: unknown): Record<string, string> {
    const names: Record<string, string> = Object.create(null) as Record<string, string>;
    if (typeof setting !== 'object' || setting === null || Array.isArray(setting)) {
        return names;
    }
    for (const [id, name] of Object.entries(setting)) {
        const shown = showable(name, MAX_GIVEN_NAME);
        if (isCodexAccountId(id) && shown) {
            names[id] = shown;
        }
    }
    return names;
}

/** A ChatGPT user's id as an account the history has not numbered yet shows it: its first characters after `user-`. */
export function shortUser(id: string): string {
    return id.replace(/^user-/, '').slice(0, 8);
}

/**
 * Each account's label, by key: Claude Code's (see below) and Codex's (see
 * `codexLabels`), each agent's told apart among its own.
 *
 * As Claude Code labels an account: its email, then its organization's name
 * in brackets, unless that is the one Claude Code gives a personal account,
 * `<email>'s Organization`, which names the email where nothing else does.
 * An account with no name is `Account 3`, by the number the history gave
 * it: a number stays as accounts are named, as more come, and as an
 * account's sessions go. One the history has not numbered yet, while the
 * pass that found it reads, is `Account 0f1e2d3c`, by the first digits of
 * its id. A name given in the setting, by account id, stands in place of
 * the email. An account with two organizations, one unnamed, calls that one
 * `organization 2` by its own number. Two labels that would read alike end
 * with the first digits of what tells them apart.
 */
export function accountLabels(
    seen: readonly AccountSeen[],
    names: readonly AccountName[],
    given: Readonly<Record<string, string>>,
    codexGiven: Readonly<Record<string, string>> = {},
): Map<string, AccountLabel> {
    const named = new Map(names.map(n => [accountKey(n), n]));
    const emails = emailsOf(names);
    const labels = new Map<string, AccountLabel>();
    const codex = seen.filter(s => keyAgent(s.key) === 'codex');
    for (const s of seen) {
        if (keyAgent(s.key) === 'codex') {
            continue;
        }
        if (!s.owner) {
            labels.set(s.key, { label: 'Not recorded', organization: null, claudeName: null, named: false });
            continue;
        }
        const email = emails.get(s.owner.accountUuid) ?? null;
        const organizationName = named.get(s.key)?.organizationName ?? null;
        const personal = organizationName !== null && (organizationName === `${email}'s Organization` || PERSONAL.test(organizationName));
        const unnamed = s.organizationOrdinal !== null ? `organization ${s.organizationOrdinal}` : s.owner.organizationUuid ? `organization ${s.owner.organizationUuid.slice(0, 8)}` : 'no organization';
        const organization = organizationName !== null && !personal ? organizationName : s.organizations > 1 && organizationName === null ? unnamed : null;
        const withOrganization = (base: string) => labelOf(base, organization);
        const own = given[s.owner.accountUuid]?.trim();
        const claudeName = email !== null ? withOrganization(email) : null;
        if (own) {
            labels.set(s.key, { label: withOrganization(own), organization, claudeName, named: true });
        } else {
            const number = `Account ${s.ordinal ?? s.owner.accountUuid.slice(0, 8)}`;
            labels.set(s.key, { label: claudeName ?? withOrganization(number), organization, claudeName: null, named: false });
        }
    }
    return new Map([...tellApart(labels, seen), ...codexLabels(codex, codexGiven)]);
}

/**
 * Codex's accounts' labels. Codex records no name, and its credentials,
 * which alone hold one, are never opened: an account is `Account 2` by its
 * number in the history, or the name you gave its ChatGPT user, with its
 * plan in brackets, as Claude Code's is with its organization: `Account 2
 * (Pro 200)`. A user's second workspace is told by its plan, or, with none,
 * or with the plan of the other, by its number among the user's too:
 * `Account 1 (Plus, workspace 2)`. One the history has not numbered yet is
 * `Account Q7mV2xK9`, by the first characters of its user's id.
 */
function codexLabels(seen: readonly AccountSeen[], given: Readonly<Record<string, string>>): Map<string, AccountLabel> {
    const workspaceOf = (s: AccountSeen & { owner: SessionOwner }) =>
        s.organizations < 2
            ? null
            : s.organizationOrdinal !== null
              ? `workspace ${s.organizationOrdinal}`
              : s.owner.organizationUuid
                ? `workspace ${s.owner.organizationUuid.slice(0, 8)}`
                : 'no workspace';
    const owned = seen.filter((s): s is AccountSeen & { owner: SessionOwner } => s.owner !== null);
    // A plan two of one user's workspaces share, as shown, tells neither
    // apart: two words Codex has for one plan, as team and
    // self_serve_business_usage_based for Business, are one.
    const planOf = (s: AccountSeen & { owner: SessionOwner }) => `${s.owner.accountUuid}/${s.plan ? planName(s.plan) : ''}`;
    const plans = new Map<string, number>();
    for (const s of owned) {
        plans.set(planOf(s), (plans.get(planOf(s)) ?? 0) + 1);
    }
    const labels = new Map<string, AccountLabel>();
    for (const s of seen) {
        if (!s.owner) {
            labels.set(s.key, { label: 'Not recorded', organization: null, claudeName: null, named: false });
        }
    }
    for (const s of owned) {
        const plan = s.plan ? planName(s.plan) : null;
        const workspace = workspaceOf(s);
        const shared = (plans.get(planOf(s)) ?? 0) > 1;
        const bracket = plan !== null && workspace !== null && shared ? `${plan}, ${workspace}` : (plan ?? workspace);
        const own = Object.hasOwn(given, s.owner.accountUuid) ? given[s.owner.accountUuid].trim() : '';
        const base = own || `Account ${s.ordinal ?? shortUser(s.owner.accountUuid)}`;
        labels.set(s.key, { label: labelOf(base, bracket), organization: bracket, claudeName: null, named: own !== '' });
    }
    return tellApart(labels, seen);
}

/**
 * Each account's email, wherever one of its organizations gave it, the
 * first given; else the one its personal organization's name holds.
 */
function emailsOf(names: readonly AccountName[]): Map<string, string> {
    const emails = new Map<string, string>();
    const withEmail = new Set<string>();
    for (const n of names) {
        if (n.email !== null && !withEmail.has(n.accountUuid)) {
            emails.set(n.accountUuid, n.email);
            withEmail.add(n.accountUuid);
        }
        const personal = n.email === null ? PERSONAL.exec(n.organizationName ?? '')?.[1] : undefined;
        if (personal !== undefined && !emails.has(n.accountUuid)) {
            emails.set(n.accountUuid, personal);
        }
    }
    return emails;
}

/**
 * What a name you give an account stands in place of: its email, as its
 * labels show it, else its number, or, until the history has numbered it,
 * the first digits of its id that its label shows meanwhile.
 */
export function nameReplaces(accountUuid: string, seen: readonly AccountSeen[], names: readonly AccountName[]): string {
    const email = emailsOf(names).get(accountUuid);
    const account = seen.find(s => s.owner?.accountUuid === accountUuid);
    return email ?? (account ? `Account ${account.ordinal ?? accountUuid.slice(0, 8)}` : 'its number');
}

/** What a name you give a Codex account stands in place of: its number, or, until the history has numbered it, the characters of its id its label shows meanwhile. */
export function codexNameReplaces(user: string, seen: readonly AccountSeen[]): string {
    const account = seen.find(s => keyAgent(s.key) === 'codex' && s.owner?.accountUuid === user);
    return account ? `Account ${account.ordinal ?? shortUser(user)}` : 'its number';
}

/** The name Claude Code gives a personal account's organization, and the email in it. */
const PERSONAL = /^(.+@.+)'s Organization$/;

/** The longest an organization's name runs in a label: past it, the email goes first. */
const MAX_ORGANIZATION_IN_LABEL = 40;

/** `base (organization)`, cut to MAX_LABEL: the base cut first, so that the organization stays. */
function labelOf(base: string, organization: string | null): string {
    if (organization === null) {
        return cut(base, MAX_LABEL);
    }
    const kept = cut(organization, MAX_ORGANIZATION_IN_LABEL);
    return `${cut(base, MAX_LABEL - [...kept].length - 3)} (${kept})`;
}

/** The filter's own options, whose labels no account's may take. */
const TAKEN = ['All accounts'];

let prototypes: Map<string, string> | undefined;

/** Each character Unicode lists as confusable, by the prototype it reads as: CONFUSABLES, read once. */
function prototypesOf(): Map<string, string> {
    if (prototypes === undefined) {
        prototypes = new Map();
        let source = 0;
        for (const entry of CONFUSABLES.join('').split(',')) {
            const [gap = '', to = ''] = entry.split(':');
            const [step = '', count = '1'] = gap.split('*');
            const run = Number.parseInt(count, 36);
            const prototype = to.split('.').map(code => Number.parseInt(code, 36));
            source += Number.parseInt(step, 36);
            for (let i = 0; i < run; i++) {
                prototypes.set(String.fromCodePoint(source + i), String.fromCodePoint(...(run > 1 ? prototype.map(code => code + i) : prototype)));
            }
            source += run - 1;
        }
    }
    return prototypes;
}

/**
 * `text` as Unicode's confusables read it, its skeleton (UTS #39):
 * decomposed, without what draws nothing, each character as the prototype it
 * reads as. Two texts that show the same have one skeleton.
 */
export function skeleton(text: string): string {
    const table = prototypesOf();
    let read = '';
    // What UTS #39 leaves out: every character Unicode says draws nothing. Here, as at the top of
    // the module esbuild makes it a RegExp call that bundles never calling this would still keep.
    for (const c of text.normalize('NFD').replace(/\p{Default_Ignorable_Code_Point}/gu, '')) {
        read += table.get(c) ?? c;
    }
    return read.normalize('NFD');
}

/**
 * What a label reads as, in the ways two that read alike share one: as it
 * shows, as that shows in lower case, and in one compatibility form and case,
 * so that letters drawn in another style are the letters they show, as that
 * shows; each as Unicode's confusables read it, so that letters of another
 * script that show the same are the same.
 */
function readings(label: string): string[] {
    const shown = skeleton(label);
    return [shown, skeleton(shown.toLowerCase()), skeleton(label.normalize('NFKC').toLowerCase())];
}

/**
 * The keys of `labels` whose labels read alike, in sets: two that share a
 * reading are in one, and so is a third that shares one with either.
 */
function alikeSets(labels: ReadonlyMap<string, string>): string[][] {
    const readingsOf = new Map([...labels].map(([key, label]) => [key, readings(label)]));
    const byReading = new Map<string, string[]>();
    for (const [key, read] of readingsOf) {
        for (const reading of new Set(read)) {
            const keys = byReading.get(reading);
            if (keys) {
                keys.push(key);
            } else {
                byReading.set(reading, [key]);
            }
        }
    }
    const placed = new Set<string>();
    const sets: string[][] = [];
    for (const key of labels.keys()) {
        if (placed.has(key)) {
            continue;
        }
        const set = [key];
        placed.add(key);
        for (let i = 0; i < set.length; i++) {
            for (const reading of readingsOf.get(set[i]) ?? []) {
                for (const other of byReading.get(reading) ?? []) {
                    if (!placed.has(other)) {
                        placed.add(other);
                        set.push(other);
                    }
                }
            }
        }
        sets.push(set);
    }
    return sets;
}

/**
 * Labels that would read alike, as two organizations of one name, or a name
 * you gave that is another account's email, or that is the filter's own, each
 * followed by the first digits of its account's id, and of its
 * organization's where one account is there twice; the whole ids where that
 * still leaves two alike.
 */
function tellApart(labels: Map<string, AccountLabel>, seen: readonly AccountSeen[]): Map<string, AccountLabel> {
    const owners = new Map(seen.map(s => [s.key, s.owner]));
    const alike = (shown: ReadonlyMap<string, AccountLabel>) => {
        // The filter's own labels too, by keys no account's can be.
        const all = new Map<string, string>(TAKEN.map((label, i) => [`taken ${i}`, label]));
        for (const [key, label] of shown) {
            all.set(key, label.label);
        }
        return alikeSets(all).filter(keys => keys.length > 1);
    };
    const sets = alike(labels);
    const told = new Map(labels);
    const tell = (keys: string[], digits: number) => {
        const accounts = keys.map(key => owners.get(key)?.accountUuid);
        for (const key of keys) {
            const owner = owners.get(key);
            const label = labels.get(key);
            // The sessions that record none, and the filter's own, are never the ones told apart.
            if (!owner || !label) {
                continue;
            }
            const account = owner.accountUuid.slice(0, digits);
            const twice = accounts.indexOf(owner.accountUuid) !== accounts.lastIndexOf(owner.accountUuid);
            // A Codex account's organization is its workspace.
            const none = keyAgent(key) === 'codex' ? 'no workspace' : 'no organization';
            told.set(key, { ...label, label: `${label.label} · ${twice ? `${account}/${owner.organizationUuid?.slice(0, digits) ?? none}` : account}` });
        }
    };
    for (const keys of sets) {
        tell(keys, 8);
    }
    const still = new Set(alike(told).flat());
    for (const keys of sets) {
        if (keys.some(key => still.has(key))) {
            tell(keys, 36);
        }
    }
    return told;
}

function cut(text: string, max: number): string {
    const chars = [...text];
    return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join('')}…` : text;
}
