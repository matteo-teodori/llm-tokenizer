import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

import { escapeHtml } from '../../src/html';
import { emptyTotals, type UsageTotals } from '../../src/usage/aggregate';
import { UNRECORDED_MODEL } from '../../src/usage/modelIds';
import { parsePanelMessage } from '../../src/usage/panel';
import { DETAIL_ID, cutPercent, detailId, renderDetails, renderFragments, renderUsagePage, type PanelFragments, type PanelView } from '../../src/usage/render';
import type { UsageReport } from '../../src/usage/report';

/** Every way a transcript string could carry markup, in one. */
const HOSTILE = '<img src=x onerror=alert(1)>"\'&';
const HOSTILE_ESCAPED = escapeHtml(HOSTILE);

function totals(processed: number, partial = false): UsageTotals {
    const t = emptyTotals();
    t.input = processed;
    t.processed = processed;
    t.provenance = partial ? 'partial' : 'reported';
    t.coverage = { start: Date.UTC(2026, 9, 9, 10), newest: Date.UTC(2026, 9, 9, 11), requests: 3, incompleteRequests: partial ? 1 : 0 };
    return t;
}

function report(overrides: Partial<UsageReport> = {}): UsageReport {
    const t = totals(1_278);
    const shown: Omit<UsageReport, 'history'> = {
        range: '7d',
        from: '2026-10-07',
        to: '2026-10-09',
        zone: 'Europe/Rome',
        scope: 'all',
        account: 'all',
        totals: t,
        days: [{ date: '2026-10-09', totals: t }],
        models: [{ model: HOSTILE, variant: '1m', totals: t }],
        kinds: [{ kind: 'main', totals: t }],
        efforts: [{ effort: HOSTILE, totals: t }],
        projects: [
            {
                project: { kind: 'root', path: `/repo/${HOSTILE}` },
                projectKey: `root:/repo/${HOSTILE}`,
                label: HOSTILE,
                sessions: 1,
                totals: t,
                models: [],
                agents: [{ provider: 'claude-code', processed: t.processed }],
                accounts: [{ key: 'none', processed: t.processed }],
                moreAccounts: 0,
            },
        ],
        sessions: [
            {
                provider: 'claude-code',
                sessionId: HOSTILE,
                project: { kind: 'root', path: `/repo/${HOSTILE}` },
                label: HOSTILE,
                accounts: ['none'],
                accountsSince: [Date.UTC(2026, 9, 9, 10)],
                moreAccounts: 0,
                projectKey: `root:/repo/${HOSTILE}`,
                firstTs: Date.UTC(2026, 9, 9, 10),
                lastTs: Date.UTC(2026, 9, 9, 11, 30),
                activeMs: 47 * 60_000,
                totals: t,
                models: [],
                compactions: [{ provider: 'claude-code', uuid: 'c', sessionId: HOSTILE, kind: 'main', timestamp: 0, trigger: HOSTILE, preTokens: 160_000, postTokens: 12_000 }],
            },
        ],
        dayModels: [{ provider: 'claude-code', date: '2026-10-09', model: '=cmd|"/c calc"!A1', variant: null, speed: null, inferenceGeo: null, promptSize: null, totals: t }],
        agent: 'all',
        agents: [{ provider: 'claude-code', sessions: 1, totals: t }],
        agentsSeen: ['claude-code'],
        accounts: [{ key: 'none', provider: 'claude-code', owner: null, sessions: 1, totals: t, models: [], projects: [HOSTILE], projectTotals: [] }],
        accountsSeen: [{ key: 'none', owner: null, sessions: 1, firstTs: Date.UTC(2026, 9, 9, 10), lastTs: Date.UTC(2026, 9, 9, 11, 30), ordinal: null, organizationOrdinal: null, organizations: 0, plan: null }],
        accountNames: [],
        currentAccounts: [],
        limitWindows: [{ provider: 'claude-code', account: 'none', limitType: HOSTILE, resetsAt: 1791561600, hits: 2, firstTs: Date.UTC(2026, 9, 9, 10, 6), date: '2026-10-09' }],
        omitted: { sessions: 0, projects: 0, models: 0, efforts: 0, dayModels: 0, limitWindows: 0, accounts: 0, accountsSeen: 0 },
        coverage: { start: Date.UTC(2026, 9, 1), newest: Date.UTC(2026, 9, 9, 11), requests: 3, ahead: 0, files: 4, oversizeLines: 0, malformedLines: 0 },
        ...overrides,
    };
    // Every agent's, unless a test says otherwise: the whole history is the report's.
    return { ...shown, history: overrides.history ?? shown.coverage };
}

function view(overrides: Partial<PanelView> = {}): PanelView {
    return {
        status: 'ready',
        reading: undefined,
        range: '7d',
        scope: 'all',
        account: 'all',
        agent: 'all',
        agentsOn: { 'claude-code': true, codex: false },
        givenNames: {},
        codexNames: {},
        zone: 'Europe/Rome',
        where: '',
        remote: false,
        report: report(),
        modelLabel: id => id,
        roots: [{ path: `~/${HOSTILE}`, source: 'default', exists: true }],
        codexRoots: [],
        accountFiles: [`~/.claude${HOSTILE}.json`],
        historyDisabled: false,
        lastImport: undefined,
        sqliteRuntime: undefined,
        recoveredFrom: undefined,
        extensionVersion: '2.2.0',
        refreshedAt: Date.UTC(2026, 9, 9, 12),
        formatTime: ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' '),
        formatDate: ms => new Date(ms).toISOString().slice(0, 10),
        open: [],
        ...overrides,
    };
}

const text = (f: PanelFragments) => f.controls + f.status + f.body + f.diagnostics;

/** Words as the page writes them in HTML, each whole, a line free to end only between them: a range's, as since 2026-10-07. */
const wholeWords = (words: string) =>
    words
        .split(' ')
        .map(word => `<span class="unbroken">${word}</span>`)
        .join(' ');

/** A time as the page writes it in HTML: its day and its time each whole. */
const wholeTime = wholeWords;

/** An account's key in `accountsLikeReport`: a Claude account and its organization. */
const KEY_LIKE = '0f1e2d3c-4b5a-4968-8776-655443322110/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

/** A report with two accounts seen, the first of them listed, and the sessions that record none. */
function accountsLikeReport(overrides: Partial<UsageReport> = {}): UsageReport {
    const t = totals(1_278);
    const owner = { accountUuid: KEY_LIKE.split('/')[0], organizationUuid: KEY_LIKE.split('/')[1] };
    return report({
        accounts: [
            { key: KEY_LIKE, provider: 'claude-code', owner, sessions: 1, totals: t, models: [], projects: ['p'], projectTotals: [{ label: 'p', processed: t.processed }] },
            { key: 'none', provider: 'claude-code', owner: null, sessions: 1, totals: totals(10), models: [], projects: [], projectTotals: [] },
        ],
        accountsSeen: [
            { key: KEY_LIKE, owner, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null },
            { key: 'none', owner: null, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null },
        ],
        ...overrides,
    });
}

/** A row's details as its band shows them, opened on `v`: a session's by its agent and id, an account's by its key, a project's by its key. */
function bandOf(v: PanelView, kind: 's' | 'a' | 'p', key: string): string {
    const id = detailId(kind, key);
    return renderDetails({ ...v, open: [id] })[id] ?? '';
}

/** A row's button that opens its details, as the page's script sees one. */
interface FakeTwist {
    dataset: { detail: string };
    attributes: Record<string, string>;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    getAttribute(name: string): string | null;
    closest(selector: string): unknown;
    matches(selector: string): boolean;
    focus(): void;
}

/** A row's band, as the page's script makes one: a row of one cell. */
interface FakeBand {
    className: string;
    id: string;
    cells: { colSpan: number; innerHTML: string }[];
    writes: number;
    insertCell(): { colSpan: number; innerHTML: string };
    classList: { contains(name: string): boolean };
    remove(): void;
    previousElementSibling: unknown;
    nextElementSibling: unknown;
    getBoundingClientRect(): { top: number };
}

interface FakeRow {
    values: Record<string, string>;
    getAttribute(name: string): string | null;
    classList: { contains(name: string): boolean; add(name: string): void; remove(name: string): void };
    classes: Set<string>;
    nextElementSibling: FakeRow | FakeBand | null;
    after(node: FakeBand): void;
    cells: unknown[];
    twist: FakeTwist | null;
    querySelector(selector: string): unknown;
    contains(node: unknown): boolean;
}

/** Where `node`, a row or a band, is now, among every strip's pages. */
const bodies: { rows: (FakeRow | FakeBand)[] }[] = [];
const bodyOf = (node: unknown) => bodies.find(tbody => tbody.rows.includes(node as FakeRow));

/** The id of a test row's details, by its label: as `detailId` makes one, 12 hex digits. */
function detailOf(label: string): string {
    return `ds${Buffer.from(label).toString('hex').padEnd(12, '0').slice(0, 12)}`;
}

/** A band as `createElement('tr')` gives the page's script one. */
function fakeBand(): FakeBand {
    const band: FakeBand = {
        className: '',
        id: '',
        cells: [],
        writes: 0,
        insertCell() {
            let html = '';
            const cell = {
                colSpan: 0,
                get innerHTML() {
                    return html;
                },
                set innerHTML(value: string) {
                    html = value;
                    band.writes++;
                },
            };
            band.cells.push(cell);
            return cell;
        },
        classList: { contains: name => band.className.split(' ').includes(name) },
        remove() {
            const tbody = bodyOf(band);
            tbody?.rows.splice(tbody.rows.indexOf(band), 1);
        },
        get previousElementSibling() {
            const tbody = bodyOf(band);
            return tbody ? (tbody.rows[tbody.rows.indexOf(band) - 1] ?? null) : null;
        },
        get nextElementSibling() {
            const tbody = bodyOf(band);
            return tbody ? (tbody.rows[tbody.rows.indexOf(band) + 1] ?? null) : null;
        },
        getBoundingClientRect: () => ({ top: 300 }),
    };
    return band;
}

interface FakePage {
    classList: { contains(name: string): boolean };
    tBodies: { rows: (FakeRow | FakeBand)[]; appendChild(row: FakeRow | FakeBand): void }[];
    inert: boolean;
    parentElement: unknown;
    headers: { key: string; attributes: Record<string, string>; querySelector(): unknown; setAttribute(name: string, value: string): void }[];
    contains(element: unknown): boolean;
    querySelector(selector: string): unknown;
}

/**
 * A list's strip as the page's script sees it: pages side by side, a table
 * each, whose rows carry their sort keys and whose headers have the buttons;
 * a list without `initial` is not sortable, as Usage limits reached is not.
 * Each double answers only the selectors the script should ask, as the DOM
 * would, and focus does nothing on an inert page, as in the DOM.
 */
function fakeStrip(id: string, initial: string | undefined, keys: string[], rows: Record<string, string>[], perPage = 10, opens = false) {
    const pages: FakePage[] = [];
    const count = Math.max(1, Math.ceil(rows.length / perPage));
    for (let p = 0; p < count; p++) {
        const headers = keys.map(key => {
            const attributes: Record<string, string> = {};
            const text = `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
            return { key, attributes, querySelector: () => ({ dataset: { sortKey: key }, textContent: text }), setAttribute: (name: string, value: string) => (attributes[name] = value) };
        });
        pages.push({
            classList: { contains: name => name === 'page' },
            tBodies: [
                {
                    rows: [],
                    appendChild(row) {
                        // Moved, as the DOM moves a node: out of whichever page held it.
                        for (const page of pages) {
                            const at = page.tBodies[0].rows.indexOf(row);
                            if (at !== -1) {
                                page.tBodies[0].rows.splice(at, 1);
                            }
                        }
                        this.rows.push(row);
                    },
                },
            ],
            inert: p > 0,
            parentElement: null,
            headers,
            contains: element => (element as { page?: number } | null)?.page === p,
            querySelector: selector => ({
                page: p,
                selector,
                focus: () => (pages[p].inert ? undefined : strip.focusedOn.push(`page ${p} ${selector}`)),
            }),
        });
    }
    pages.forEach(page => bodies.push(page.tBodies[0]));
    // A row as a sort sees one: its keys; and, in a list whose rows open, its button, and its band beneath it once open.
    rows.forEach((values, i) => {
        const row: FakeRow = {
            values,
            getAttribute: name => values[name.replace(/^data-k-/, '')] ?? null,
            classes: new Set(),
            classList: { contains: name => row.classes.has(name), add: name => void row.classes.add(name), remove: name => void row.classes.delete(name) },
            get nextElementSibling() {
                const tbody = bodyOf(row);
                return tbody ? (tbody.rows[tbody.rows.indexOf(row) + 1] ?? null) : null;
            },
            after(node) {
                const tbody = bodyOf(row);
                tbody?.rows.splice(tbody.rows.indexOf(row) + 1, 0, node);
            },
            cells: keys.map(() => ({})),
            twist: null,
            querySelector: selector => (selector === 'button.twist' ? row.twist : null),
            contains: node => node === row || node === row.twist,
        };
        if (opens) {
            const attributes: Record<string, string> = {};
            row.twist = {
                dataset: { detail: detailOf(values.label) },
                attributes,
                setAttribute: (name, value) => (attributes[name] = value),
                removeAttribute: name => delete attributes[name],
                getAttribute: name => (name === 'data-detail' ? detailOf(values.label) : (attributes[name] ?? null)),
                closest: selector => (selector === 'tr' ? row : selector === '.pages' ? strip : selector === '.pages > .page' ? pages.find(page => page.tBodies[0].rows.includes(row)) : null),
                matches: selector => selector === 'button' || selector === 'button.twist',
                focus: () => strip.focusedOn.push(`twist ${values.label}`),
            };
        }
        pages[Math.floor(i / perPage)].tBodies[0].rows.push(row);
    });
    const twists = () => pages.flatMap(page => page.tBodies[0].rows.flatMap(r => ('twist' in r && r.twist ? [r.twist] : [])));
    const strip = {
        id,
        dataset: { sort: initial, pageRows: String(perPage), rows: String(rows.length), title: undefined as string | undefined },
        /** Its own attributes, as the script sets them: its name. */
        attributes: {} as Record<string, string>,
        setAttribute(name: string, value: string) {
            this.attributes[name] = value;
        },
        classList: { contains: (name: string) => name === 'pages' },
        children: pages,
        clientWidth: 600,
        scrollLeft: 0,
        glides: [] as number[],
        focusedOn: [] as string[],
        scrollTo(options: { left: number; behavior?: string }) {
            if (options.behavior === 'smooth') {
                this.glides.push(options.left);
            }
            this.scrollLeft = options.left;
        },
        // Its header cells, the only ones a sort reads, its rows' buttons and its bands.
        querySelectorAll: (selector: string) =>
            selector === 'thead th'
                ? pages.flatMap(page => page.headers)
                : selector === 'button[data-detail]'
                  ? twists()
                  : selector === 'tr.detail'
                    ? pages.flatMap(page => page.tBodies[0].rows.filter(r => r.classList.contains('detail')))
                    : [],
        querySelector: (selector: string) =>
            selector === '.page:not([inert]) button[data-detail]' ? (pages.find(page => !page.inert)?.tBodies[0].rows.find(r => 'twist' in r && r.twist) as FakeRow | undefined)?.twist ?? null : null,
        /** Its rows' buttons, in the order shown. */
        twists: () => twists(),
        /** The rows in the order shown, bands included, as each band's id or each row's label. */
        shown: () => pages.flatMap(page => page.tBodies[0].rows.map(r => ('values' in r ? r.values.label : r.id))),
        /** Row labels, page by page, in the order shown: bands are no rows. */
        pages: () => pages.map(page => page.tBodies[0].rows.flatMap(r => ('values' in r ? [r.values.label] : []))),
        order: () => pages.flatMap(page => page.tBodies[0].rows.flatMap(r => ('values' in r ? [r.values.label] : []))),
        /** The pages that can be reached. */
        reachable: () => pages.flatMap((page, i) => (page.inert ? [] : [i])),
        /** A column's aria-sort, as every page's header says it: two different ones joined with |. */
        sortOf: (key: string) => [...new Set(pages.map(page => page.headers.find(h => h.key === key)?.attributes['aria-sort']))].join(' | '),
        /** A click on a header's sort button, on page `page`. */
        button: (key: string, page = 0) => ({
            page,
            dataset: { sortKey: key },
            getAttribute: (name: string) => (name === 'data-sort-key' ? key : null),
            closest: (selector: string) => (selector === '.pages' ? strip : null),
        }),
        /** Something focusable on page `page`, as focus finds it. */
        on: (page: number) => ({ closest: (selector: string) => (selector === '.pages > .page' ? pages[page] : null) }),
    };
    for (const page of pages) {
        page.parentElement = strip;
    }
    return strip;
}

type FakeStrip = ReturnType<typeof fakeStrip>;

/** A header's control as focus leaves it: drawn, or not, as a column given way is not; in a header row of `row`'s cells. */
function fakeHeaderControl(name: string, drawn: boolean, focused: string[]) {
    const button = {
        name,
        getClientRects: () => (drawn ? [{}] : []),
        focus: (options?: unknown) => focused.push(`${name} ${JSON.stringify(options ?? null)}`),
        closest: (selector: string) => (selector === 'thead th' ? cell : null),
    };
    const cell: { parentElement: { cells: unknown[] } | null; querySelector: () => unknown } = { parentElement: null, querySelector: () => button };
    return { button, cell };
}

/** A tip as the tips' script sees one: shown or not, and each place its top was put. */
function fakeTip() {
    const classes = new Set<string>();
    const tops: string[] = [];
    const tip = {
        shown: false,
        tops,
        isConnected: true,
        dataset: {} as Record<string, string>,
        offsetWidth: 200,
        offsetHeight: 60,
        firstElementChild: { scrollTop: 0, style: { maxHeight: '' } },
        classList: {
            remove: (...names: string[]) => names.forEach(name => classes.delete(name)),
            toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)),
        },
        style: {
            left: '',
            setProperty: () => undefined,
            set top(value: string) {
                tops.push(value);
            },
            get top() {
                return tops.at(-1) ?? '';
            },
        },
        matches: (selector: string) => selector === ':popover-open' && tip.shown,
        showPopover: () => void (tip.shown = true),
        hidePopover: () => void (tip.shown = false),
    };
    return tip;
}

/** Active's (i) as the page's script finds one, in no header: a band's, by its band, or none's; drawn at `top`, and the page's until an update writes it anew. */
function fakeInfo(name: string, focused: string[], band: string | null = null, top = 400) {
    const classes = new Set<string>();
    const info = {
        name,
        top,
        isConnected: true,
        classes,
        dataset: { info: 'active' },
        classList: {
            add: (...names: string[]) => names.forEach(n => classes.add(n)),
            remove: (...names: string[]) => names.forEach(n => classes.delete(n)),
            toggle: (n: string, on: boolean) => void (on ? classes.add(n) : classes.delete(n)),
        },
        getAttribute: (attribute: string) => (attribute === 'data-info' ? 'active' : attribute === 'data-band' ? band : null),
        getClientRects: () => (info.isConnected ? [{}] : []),
        getBoundingClientRect: () => ({ left: 100, right: 114, top: info.top, bottom: info.top + 14 }),
        // On no inert page, hidden by nothing.
        closest: (selector: string) => (selector === 'button' || selector === 'button.info[data-info]' ? info : null),
        matches: (selector: string) => selector === 'button',
        focus: () => focused.push(name),
        scrollIntoView: () => undefined,
    };
    return info;
}

/** A list's pager as the page's script sees it; its line counts the times it is written, and keeps what it was written with. */
function fakePager(id: string) {
    const attributes: Record<string, Record<string, string>> = { previous: {}, next: {} };
    const output = {
        writes: 0,
        line: '',
        nodes: [] as (string | { className?: string; textContent?: string })[],
        get textContent() {
            return this.line;
        },
        set textContent(value: string) {
            this.line = value;
            this.nodes = [value];
            this.writes++;
        },
        replaceChildren(...nodes: (string | { className?: string; textContent?: string })[]) {
            this.line = nodes.map(n => (typeof n === 'string' ? n : (n.textContent ?? ''))).join('');
            this.nodes = nodes;
            this.writes++;
        },
    };
    const pager = {
        dataset: { pages: id },
        output,
        querySelector: (selector: string) =>
            selector === 'output'
                ? output
                : { setAttribute: (name: string, value: string) => (attributes[/previous/.test(selector) ? 'previous' : 'next'][name] = value) },
        disabled: (which: 'previous' | 'next') => attributes[which]['aria-disabled'],
        /** A click on its previous or next button, as rendered: enabled, or not. */
        button: (which: 'previous' | 'next') => ({
            dataset: { page: which },
            getAttribute: (name: string) => (name === 'aria-disabled' ? (attributes[which]['aria-disabled'] ?? null) : null),
            closest: (selector: string) => (selector === 'nav[data-pages]' ? pager : null),
        }),
    };
    return pager;
}

/** What the webview tells the page of motion: VS Code's Reduce Motion as a class on the body, the system's as a media query. */
interface Motion {
    vscodeReduced?: boolean;
    systemReduced?: boolean;
}

/** The page's script over a DOM that holds `strips`, swapped for new ones by each update. */
function livePage(
    fragments: PanelFragments,
    firstStrips: FakeStrip[],
    pagers: ReturnType<typeof fakePager>[] = [],
    motion: Motion = {},
    /** What a selector finds, where a test says. */
    found?: (selector: string) => unknown,
    /** What the editor kept of the page when it was hidden: vscode.getState(). */
    saved?: unknown,
    /** The sections' headings, the reader's places on the page, in the order shown. */
    anchors: () => unknown[] = () => [],
    /**
     * What an id, or a selector of all its matches, finds, where a test says:
     * a tip, the (i)s; how tall the document is; and what a read of the
     * layout does first, as a browser pulls the window back to the page's end.
     */
    more: { byId?: (id: string) => unknown; all?: (selector: string) => unknown[] | undefined; height?: () => number; read?: (window: { scrollY: number; innerHeight: number }) => void } = {},
) {
    const html = renderUsagePage('n0nce', "default-src 'none'", fragments);
    const script = /<script nonce="n0nce">([\s\S]*)<\/script>/.exec(html)?.[1];
    assert.ok(script);
    const posted: { type: string; text?: string; account?: string }[] = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    let strips = firstStrips;
    let nextStrips = firstStrips;
    const details = { current: { open: false } as { open: boolean } | null };
    const focused: string[] = [];
    // What each focus() was asked with: a restore must not scroll the reader to what they last pressed.
    const focusedWith: unknown[] = [];
    // What was scrolled into view, and how: a control the reader saw, which the update moved.
    const scrolledIntoView: unknown[] = [];
    const written: string[] = [];
    // Each list's Collapse All, and the live region no update writes over.
    const collapses = new Map<string, { dataset: { collapse: string }; hidden: boolean }>();
    const collapseOf = (id: string) => collapses.get(id) ?? (collapses.set(id, { dataset: { collapse: id }, hidden: true }), collapses.get(id)!);
    const live = { textContent: '' };
    const selection = { isCollapsed: true, anchorNode: null as unknown };
    const document = {
        activeElement: null as unknown,
        hasFocus: () => true,
        body: {
            classList: { contains: (name: string) => name === 'vscode-reduce-motion' && motion.vscodeReduced === true },
            // The page's box, which ends where the document does, in the window's pixels.
            getBoundingClientRect: () => {
                more.read?.(window);
                return { bottom: (more.height?.() ?? 0) - window.scrollY };
            },
        },
        getElementById: (id: string) =>
            more.byId?.(id) ??
            (id === 'diagnostics'
                ? details.current
                : id === 'live'
                  ? live
                  : id.startsWith('band-')
                    ? (strips.flatMap(strip => strip.children.flatMap(page => page.tBodies[0].rows)).find(r => 'id' in r && r.id === id) ?? null)
                    : (strips.find(s => s.id === id) ?? {
                      id,
                      style: {},
                      offsetHeight: 0,
                      getBoundingClientRect: () => ({ height: 0 }),
                      set innerHTML(_html: string) {
                          // The update writes the slots; what it wrote is the new DOM.
                          written.push(id);
                          if (id === 'diagnostics-slot') {
                              details.current = { open: false };
                          }
                          strips = nextStrips;
                      },
                      // No controls in these slots: the choices are other tests'.
                      querySelector: () => null,
                      querySelectorAll: () => [],
                  })),
        // The window's width, which a tip is placed within, and the document's height.
        documentElement: {
            clientWidth: 1000,
            getBoundingClientRect: () => ({ width: 1000 }),
            get scrollHeight() {
                more.read?.(window);
                return more.height?.() ?? 0;
            },
        },
        querySelectorAll: (selector: string) =>
            more.all?.(selector) ??
            (selector === '.pages'
                ? strips
                : selector.startsWith('#body [data-anchor] h2')
                  ? anchors()
                  : selector === '#body button[data-detail]'
                  ? strips.flatMap(strip => strip.twists())
                  : selector === '#body tr.detail'
                  ? strips.flatMap(strip => strip.children.flatMap(page => page.tBodies[0].rows.filter(r => r.classList.contains('detail'))))
                  : selector === '#body [data-collapse]'
                    ? strips.map(strip => collapseOf(strip.id))
                    : []),
        createElement: (tag: string) => (tag === 'tr' ? fakeBand() : {}),
        querySelector: (selector: string) => {
            const pager = /^nav\[data-pages="([^"]+)"\]$/.exec(selector);
            // A reader's place no test made is not there, as the DOM finds none.
            const place = /^(\[data-anchor=|button\[data-detail=)/.test(selector);
            // What a test says a selector finds, none included.
            const hit = found?.(selector);
            return hit !== undefined
                ? hit
                : (pager
                    ? (pagers.find(p => p.dataset.pages === pager[1]) ?? null)
                    : place
                      ? null
                      : {
                            focus: (options?: unknown) => {
                                focused.push(selector);
                                focusedWith.push(options ?? null);
                            },
                            scrollIntoView: (options?: unknown) => scrolledIntoView.push([selector, options ?? null]),
                        });
        },
        // Kept apart by phase: scrollend does not bubble, so only a listener
        // that captures it hears it from a strip.
        addEventListener: (name: string, fn: (e: unknown) => void, capture?: boolean) => (listeners[capture === true ? `${name} capture` : name] = fn),
    };
    const kept = { state: saved };
    const timers: (() => void)[] = [];
    const window = {
        origin: ORIGIN,
        scrollX: 0,
        scrollY: 0,
        innerHeight: 800,
        scrolledTo: [] as number[],
        scrolledBy: [] as unknown[],
        scrollTo(_x: number, y: number) {
            this.scrollY = y;
            this.scrolledTo.push(y);
        },
        scrollBy(...by: unknown[]) {
            this.scrolledBy.push(by);
        },
        getSelection: () => selection,
        // Every listener of an event, as a window keeps them: the tips' and the page's own on resize.
        addEventListener: (name: string, fn: (e: unknown) => void) => {
            const before = listeners[`window:${name}`];
            listeners[`window:${name}`] = before ? e => (before(e), fn(e)) : fn;
        },
        matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' && motion.systemReduced === true }),
    };
    // The observers the page makes, which a resize of the panel calls, and what each watches.
    const resized: (() => void)[] = [];
    const observed: unknown[] = [];
    vm.runInNewContext(script, {
        acquireVsCodeApi: () => ({ postMessage: (m: { type: string }) => posted.push(m), getState: () => kept.state, setState: (state: unknown) => (kept.state = state) }),
        document,
        window,
        // A cell a narrow panel hides says so: { display: 'none' }.
        getComputedStyle: (element: { display?: string }) => ({ display: element.display ?? 'table-cell' }),
        ResizeObserver: class {
            constructor(fn: () => void) {
                resized.push(fn);
            }
            observe(target: unknown) {
                observed.push(target);
            }
        },
        // A frame at once, as if it had come: no frame is left waiting, so 0, as none.
        requestAnimationFrame: (fn: () => void) => (fn(), 0),
        Intl,
        setTimeout: (fn: () => void) => (timers.push(fn), timers.length),
        clearTimeout: () => undefined,
    });
    return {
        posted,
        focused,
        focusedWith,
        scrolledIntoView,
        written,
        details,
        document,
        window,
        live,
        selection,
        collapseOf,
        /** Run what the page left for later: Copied going back to Copy, say. */
        elapse: () => timers.splice(0).forEach(fn => fn()),
        /** The panel resized: what the page observes is told. */
        resize: () => resized.forEach(fn => fn()),
        observed,
        /** A key pressed where focus is: keydown, which bubbles. */
        press: (key: string) => {
            let stopped = false;
            listeners.keydown?.({ key, stopPropagation: () => (stopped = true) });
            return stopped;
        },
        /** The window resized: resize, on the window. */
        resizeWindow: () => listeners['window:resize']?.({}),
        /** A click on what `closest` finds from its target; whether the page took its default from the browser. */
        clickAt: (closest: (selector: string) => unknown) => {
            let prevented = false;
            listeners.click({ target: { closest }, preventDefault: () => (prevented = true) });
            return prevented;
        },
        /** A pointer put down anywhere: pointerdown, which bubbles. */
        pointerDown: () => listeners.pointerdown?.({ target: null }),
        /** A click on a row itself, not on a button in it. */
        clickRow: (row: unknown) => listeners.click({ target: { closest: (selector: string) => (selector === 'button' ? null : selector === 'tbody tr' ? row : null) } }),
        /** The host's answer to a row opened: its details. */
        details_: (posted: Record<string, string>) => listeners['window:message']({ origin: ORIGIN, data: { type: 'details', details: posted } }),
        /** What the page keeps for when it comes back: vscode.setState()'s last. */
        kept: () => kept.state as { scrollY?: number; anchor?: unknown; sorts?: Record<string, unknown>; at?: Record<string, number>; diagnostics?: boolean; opened?: string[] } | undefined,
        /** The window scrolled by the reader: scroll, which the page listens for. */
        scroll: (y: number) => ((window.scrollY = y), listeners['window:scroll']?.({})),
        /** Diagnostics opened or closed: toggle, which does not bubble, fired at it. */
        toggle: () => listeners['toggle capture']?.({ target: details.current }),
        click: (target: unknown) => listeners.click({ target: { closest: () => target } }),
        /** A strip coming to rest after a swipe or a glide: scrollend, fired at the strip. */
        rest: (strip: FakeStrip) => listeners['scrollend capture']?.({ target: strip }),
        /** Focus landing on `target`: focusin, which bubbles. */
        focusIn: (target: unknown) => listeners.focusin?.({ target }),
        /** Focus leaving `target` for `relatedTarget`, or for nothing: focusout, which bubbles. */
        focusOut: (target: unknown, relatedTarget: unknown = null) => listeners.focusout?.({ target, relatedTarget }),
        update: (next: PanelFragments, newStrips: FakeStrip[]) => {
            nextStrips = newStrips;
            listeners['window:message']({ origin: ORIGIN, data: { type: 'data', fragments: next } });
        },
    };
}

/** The page's script, run as the webview would, with only what it uses. */
/** The page's origin, as the editor's webview gives it. */
const ORIGIN = 'vscode-webview://0123abcd';

/** A select as the page's script sees one: its options, and a value only one of them can have. */
/** An option as the page's script sees one, in the optgroup it is in, if any. */
interface FakeOption {
    value: string;
    textContent: string;
    disabled: boolean;
    parentElement?: FakeOptgroup;
}

/** An optgroup: its label and options, as `createElement('optgroup')` gives the page's script one. */
interface FakeOptgroup {
    tagName: 'OPTGROUP';
    label: string;
    children: FakeOption[];
    appendChild(option: FakeOption): void;
}

function fakeOptgroup(label = ''): FakeOptgroup {
    const group: FakeOptgroup = {
        tagName: 'OPTGROUP',
        label,
        children: [],
        appendChild: option => ((option.parentElement = group), group.children.push(option)),
    };
    return group;
}

interface FakeSelect {
    /** Every option, those in optgroups included, as a select's `options` are. */
    options: FakeOption[];
    value: string;
    /** How many times its options were replaced. */
    replaced: number;
    isConnected: boolean;
    selectedIndex: number;
    matches(selector: string): boolean;
    replaceChildren(...children: (FakeOption | FakeOptgroup)[]): void;
    appendChild(option: FakeOption): void;
}

/** Each option of `children`, an optgroup's in their group. */
function flatten(children: readonly (FakeOption | FakeOptgroup)[]): FakeOption[] {
    return children.flatMap(child => ('children' in child ? child.children : [child]));
}

function fakeSelect(options: { value: string; label: string; disabled?: true; group?: string }[], value: string): FakeSelect {
    let current = value;
    const groups = new Map<string, FakeOptgroup>();
    const select: FakeSelect = {
        options: options.map(o => {
            const option: FakeOption = { value: o.value, textContent: o.label, disabled: o.disabled === true };
            if (o.group !== undefined) {
                const group = groups.get(o.group) ?? fakeOptgroup(o.group);
                groups.set(o.group, group);
                group.appendChild(option);
            }
            return option;
        }),
        get value() {
            return current;
        },
        set value(v: string) {
            current = select.options.some(o => o.value === v) ? v : '';
        },
        replaced: 0,
        isConnected: true,
        get selectedIndex() {
            return select.options.findIndex(o => o.value === current);
        },
        matches: selector => selector === 'select[data-account-filter]',
        replaceChildren(...children) {
            select.options = flatten(children);
            select.replaced++;
            // As a browser does: new options, the first selected.
            current = select.options[0]?.value ?? '';
        },
        appendChild(option) {
            select.options = [...select.options, option];
        },
    };
    return select;
}

/** A range or scope button, as the page's script sees one. */
function fakeButton(dataset: Record<string, string>, pressed: boolean, textContent = '') {
    const attributes: Record<string, string> = { 'aria-pressed': String(pressed) };
    return {
        dataset,
        textContent,
        getAttribute: (name: string) => attributes[name] ?? null,
        setAttribute: (name: string, value: string) => (attributes[name] = value),
    };
}

/** The controls region, with what the page's script looks for in it, and how often it was rebuilt. */
/** An agent filter's group, as the page puts it in, takes it out, or replaces it. */
interface FakeGroup {
    replaceWith(group: FakeGroup): void;
    remove(): void;
}

function fakeControls(select: FakeSelect | null, buttons: ReturnType<typeof fakeButton>[]) {
    const group = (): FakeGroup => {
        const self: FakeGroup = {
            replaceWith: next => {
                region.agentGroup = region.agentGroup === self ? next : region.agentGroup;
                region.agentsShown++;
            },
            remove: () => {
                region.agentGroup = region.agentGroup === self ? null : region.agentGroup;
                region.agentsShown++;
            },
        };
        return self;
    };
    const range = {
        after: (next: FakeGroup) => {
            region.agentGroup = next;
            region.agentsShown++;
        },
    };
    const region = {
        rebuilt: 0,
        /** The agent filter's group shown, and how often it was put in, taken out or replaced alone. */
        agentGroup: null as FakeGroup | null,
        agentsShown: 0,
        group,
        set innerHTML(_: string) {
            region.rebuilt++;
        },
        get innerHTML() {
            return '';
        },
        querySelector: (selector: string) =>
            selector === 'select[data-account-filter]'
                ? select
                : selector === '.segmented[aria-label="Agent"]'
                  ? region.agentGroup
                  : selector === '.segmented[aria-label="Range"]'
                    ? range
                    : null,
        querySelectorAll: (selector: string) =>
            buttons.filter(b =>
                selector === 'button[data-range]'
                    ? 'range' in b.dataset
                    : selector === 'button[data-scope]'
                      ? 'scope' in b.dataset
                      : selector === 'button[data-agent-filter]'
                        ? 'agentFilter' in b.dataset
                        : false,
            ),
    };
    return region;
}

function runPage(
    fragments: PanelFragments,
    dom: { choices?: ReturnType<typeof fakeControls> } = {},
): {
    posted: { type: string; text?: string; account?: string; choice?: number }[];
    click(action: string): string;
    clickOn(dataset: Record<string, string>): void;
    choose(account: string, on?: FakeSelect): void;
    /** Run the timers that are due. */
    elapse(): void;
    message(origin: string, fragments: PanelFragments, choice?: number): void;
    /** Focus moved: onto `element`, from where it was. */
    focus(element: unknown): void;
    /** The editor's window went to the background, or came back: focus stays where it was. */
    windowFocused(focused: boolean): void;
} {
    const html = renderUsagePage('n0nce', "default-src 'none'", fragments);
    const script = /<script nonce="n0nce">([\s\S]*)<\/script>/.exec(html)?.[1];
    assert.ok(script);
    const posted: { type: string; text?: string }[] = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    const element = () => ({ innerHTML: '', open: false, style: {}, offsetHeight: 0, querySelector: () => null, querySelectorAll: () => [] });
    // Timers that run only when the test says time has passed.
    const timers = new Map<number, () => void>();
    let timer = 0;
    const document = {
        getElementById: (id: string) => (id === 'choices' && dom.choices ? dom.choices : element()),
        documentElement: { scrollHeight: 0 },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: (name: string, fn: (e: unknown) => void) => (listeners[name] = fn),
        activeElement: null as unknown,
        windowFocused: true,
        hasFocus: () => document.windowFocused,
        createElement: (tag: string) =>
            tag === 'template'
                ? (() => {
                      let markup = '';
                      return {
                          set innerHTML(html: string) {
                              markup = html;
                          },
                          content: {
                              querySelector: (selector: string) =>
                                  selector === '.segmented[aria-label="Agent"]' && markup.includes('aria-label="Agent"') && dom.choices ? dom.choices.group() : null,
                          },
                      };
                  })()
                : tag === 'optgroup'
                  ? fakeOptgroup()
                  : { value: '', textContent: '', disabled: false },
    };
    vm.runInNewContext(script, {
        acquireVsCodeApi: () => ({ postMessage: (m: { type: string }) => posted.push(m), getState: () => undefined, setState: () => undefined }),
        document,
        window: {
            origin: ORIGIN,
            scrollY: 0,
            innerHeight: 800,
            scrollTo: () => undefined,
            addEventListener: (name: string, fn: (e: unknown) => void) => {
                const before = listeners[`window:${name}`];
                listeners[`window:${name}`] = before ? e => (before(e), fn(e)) : fn;
            },
        },
        requestAnimationFrame: () => 0,
        setTimeout: (fn: () => void) => (timers.set(++timer, fn), timer),
        clearTimeout: (id: number) => timers.delete(id),
        Intl,
    });
    return {
        posted,
        message: (origin: string, fragments: PanelFragments, choice?: number) =>
            listeners['window:message']({ origin, data: { type: 'data', fragments, ...(choice === undefined ? {} : { choice }) } }),
        click: action => {
            listeners.click({ target: { closest: () => ({ dataset: { action } }) } });
            return posted.at(-1)?.text ?? '';
        },
        clickOn: dataset => listeners.click({ target: { closest: () => ({ dataset }) } }),
        choose: (account, on) => {
            if (on) {
                on.value = account;
            }
            listeners.change({ target: on ?? { matches: (selector: string) => selector === 'select[data-account-filter]', value: account } });
        },
        elapse: () => {
            const due = [...timers.values()];
            timers.clear();
            due.forEach(fn => fn());
        },
        focus: target => {
            const from = document.activeElement;
            document.activeElement = target;
            if (from) {
                listeners.focusout({ target: from });
            }
        },
        windowFocused: focused => {
            document.windowFocused = focused;
            if (!focused && document.activeElement) {
                listeners.focusout({ target: document.activeElement });
            }
        },
    };
}

suite('usage page', () => {
    test('every empty state says why, and what would change it', () => {
        const off = text(renderFragments(view({ status: 'off', report: undefined })));
        assert.ok(off.includes('Agent usage is off'));
        assert.ok(off.includes('Nothing is sent anywhere'));
        assert.ok(off.includes('Never kept: prompts, responses, thinking, tool inputs or results'));
        // Every file of Claude Code's it reads, and what of each.
        assert.ok(off.includes('it reads only the Claude accounts it names'));
        assert.ok(off.includes('it keeps three <code>env</code> entries alone: where its records are, and two switches'));
        assert.ok(off.includes('data-action="turnOn" data-agent="claude-code"') && off.includes('data-action="turnOn" data-agent="codex"') && off.includes('data-action="openSettings"'));
        assert.ok(!off.includes('Remote settings'));
        const remote = text(renderFragments(view({ status: 'off', report: undefined, remote: true, where: 'on box (ssh-remote)' })));
        // Turn On writes a machine setting at the user level: in a remote window, VS Code writes it to the host's.
        assert.ok(remote.includes('The settings are in Remote settings, for this host, and Turn On sets them there.'));
        // The host named once, not inside "this machine".
        assert.ok(remote.includes('session records on box (ssh-remote).') && !remote.includes('records on this machine'), remote);
        assert.ok(off.includes('session records on this machine.'));

        const noRoots = text(
            renderFragments(view({ status: 'no-roots', report: undefined, roots: [{ path: '~/.claude', source: 'the default', exists: false }] })),
        );
        assert.ok(noRoots.includes('~/.claude') && noRoots.includes('not found') && noRoots.includes('data-action="chooseFolder"'));

        const noSqlite = text(renderFragments(view({ status: 'no-sqlite', report: undefined, sqliteRuntime: { node: '20.18.0', electron: '34.5.0' } })));
        assert.ok(noSqlite.includes('node:sqlite') && noSqlite.includes('Node 20.18.0') && noSqlite.includes('Electron 34.5.0'));

        const failing = text(renderFragments(view({ status: 'failing' })));
        assert.ok(failing.includes('could not be read or updated just now') && failing.includes('data-action="showLog"'));
        // What to do, not only what is wrong: the newer version is installed, or only to be.
        const readOnly = text(renderFragments(view({ status: 'read-only' })));
        assert.ok(readOnly.includes('written by a newer version of LLM Tokenizer, so this window shows it without updating it'));
        assert.ok(readOnly.includes('Reload the window to run that version here, or update LLM Tokenizer if it is not installed.'));
        assert.ok(readOnly.includes('<button type="button" data-action="reloadWindow">Reload Window</button>'));
        assert.ok(!text(renderFragments(view())).includes('reloadWindow'));
        // Free to wrap after its underscores, which a browser does not wrap at.
        assert.ok(text(renderFragments(view({ historyDisabled: true }))).includes('CLAUDE_<wbr>CODE_<wbr>SKIP_<wbr>PROMPT_<wbr>HISTORY is set'));

        const nothing = report({ totals: emptyTotals(), days: [], models: [], kinds: [], efforts: [], projects: [], sessions: [] });
        assert.ok(text(renderFragments(view({ report: { ...nothing, coverage: { ...nothing.coverage, requests: 0 } } }))).includes('No requests have been read yet'));
        assert.ok(text(renderFragments(view({ scope: 'workspace', report: nothing }))).includes('started in a folder of this workspace'));
    });

    test('transcript text is escaped everywhere it appears', () => {
        const all = text(renderFragments(view()));
        assert.ok(!all.includes('<img'), 'markup from a record reached the page');
        assert.ok(!/onerror=alert\(1\)>"/.test(all));
        assert.ok(all.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'));
        // In the sort keys too: an attribute value cannot be closed early.
        assert.ok(!all.includes(`data-k-label="${HOSTILE}`));
    });

    test('a lower bound is marked ≥, and nothing is marked ≈', () => {
        const partial = totals(1_278, true);
        const all = text(renderFragments(view({ report: report({ totals: partial, projects: [], sessions: [] }) })));
        assert.ok(all.includes('≥1.3K'), 'the hero total is not marked a lower bound');
        assert.ok(all.includes('did not report every counter'));
        assert.ok(!text(renderFragments(view())).includes('≥'));
        assert.ok(!all.includes('≈'), '≈ is for estimates, and nothing here is one');
    });

    test('the off page lists what turning it on reads and keeps, and what it shows tokens by, as the README does', () => {
        // The T shows to everyone with Claude Code's extension: this page is
        // where turning the feature on is decided.
        const readme = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'README.md'), 'utf8');
        const off = renderFragments(view({ status: 'off', report: undefined })).body.replace(/\s+/g, ' ');
        // Each agent's list, as its own section of the page says it.
        const sections = off.split('<h3>');
        for (const [agent, opening, count] of [
            ['Claude Code', /Tokenizer\) keeps, of Claude Code's records:\r?\n([\s\S]*?)\r?\n\r?\n/, 6],
            ['Codex', /Of Codex's, the same database keeps:\r?\n([\s\S]*?)\r?\n\r?\n/, 6],
        ] as const) {
            const kept = opening.exec(readme)?.[1];
            assert.ok(kept, `the README's list of what is kept of ${agent}'s was not found`);
            const items = kept.split(/^- /m).map(item => item.replace(/\s+/g, ' ').trim()).filter(Boolean);
            assert.strictEqual(items.length, count, kept);
            const section = sections.find(s => s.startsWith(`${agent}</h3>`)) ?? '';
            for (const item of items) {
                assert.ok(section.includes(item), `the off page does not say, of ${agent}'s: ${item}`);
            }
            assert.strictEqual((section.match(/<li>/g) ?? []).length, count, `${agent}'s list on the page holds more than the README's`);
            // In view: what it reads, what it shows, that nothing is kept of what was said, nor sent. The whole list a disclosure away, never a tip.
            const [inView, disclosed = ''] = section.split('<details class="reads">');
            assert.ok(inView.includes('Never kept: prompts, responses') && inView.includes('Nothing is sent anywhere.') && !inView.includes('<li>'), agent);
            assert.ok(disclosed.startsWith(' <summary>Everything it reads and keeps</summary>') && disclosed.includes('<li>'), agent);
        }
        // What Codex's reading reads, as the README says it.
        const reads = /Of Codex's records it reads only (.+?): a response's/.exec(readme.replace(/\s+/g, ' '))?.[1];
        assert.ok(reads && off.includes(`Of those records it reads only ${reads};`), reads);
        // And what it shows tokens by, as the README's summary of the feature says it: each agent's by account too.
        const by = /tokens Claude Code and Codex processed, by (.+?), read from/.exec(readme.replace(/\s+/g, ' '))?.[1];
        assert.ok(by?.includes('account'), "the README's summary of the feature was not found, or names no account");
        assert.strictEqual(by, /tokens Codex processed: by (.+?)\./.exec(off)?.[1]);
        assert.strictEqual(by, /tokens Claude Code processed: by (.+?)\./.exec(off)?.[1]);
    });

    test('while the history is read, the page says how far, every total is a lower bound, and Refresh is busy', () => {
        const reading = renderFragments(view({ reading: { by: 'this window', files: 1_200, of: 3_875 } }));
        const all = text(reading);
        assert.ok(
            reading.body.includes('<p class="banner reading">Still reading the agents&#39; records: 1,200 of 3,875 files. These totals grow until it is done.</p>'),
            reading.body.slice(0, 400),
        );
        // The hero, the days, the projects and the sessions: each only what was read so far.
        assert.ok(all.includes('class="hero-value">≥1.3K<'), 'the hero');
        assert.ok(all.includes('2026-10-09: ≥1,278 processed'), 'a day');
        assert.strictEqual((reading.body.match(/<td class="num" data-gone="1[89]">≥1,278<\/td>/g) ?? []).length, 2, 'a project and a session');
        assert.ok(reading.status.includes('<button type="button" data-action="refresh" aria-disabled="true">Reading…</button>'));
        // Apart from the choices: a pass that reads never rebuilds the range, the scope or the account under a choice in progress.
        assert.strictEqual(reading.controls, renderFragments(view()).controls);

        // A count of files not known yet, or none at all.
        assert.ok(renderFragments(view({ reading: { by: 'this window', files: 40 } })).body.includes('records: 40 files so far.'));
        assert.ok(renderFragments(view({ reading: { by: 'this window' } })).body.includes('Still reading the agents&#39; records. These totals'));

        const done = renderFragments(view());
        assert.ok(!text(done).includes('≥') && !done.body.includes('Still reading') && done.status.includes('>Refresh</button>'));
    });

    test("another window's reading is said too, with no count, and its totals are lower bounds", () => {
        const elsewhere = renderFragments(view({ reading: { by: 'another window' } }));
        assert.ok(elsewhere.body.includes('Another window is reading the agents&#39; records; these totals grow as it goes.'));
        assert.ok(elsewhere.body.includes('class="hero-value">≥1.3K<'));
    });

    test('a range the reading has not reached is never called one with no requests', () => {
        const nothing = report({ totals: emptyTotals(), days: [], models: [], kinds: [], efforts: [], projects: [], sessions: [], limitWindows: [] });
        const reading = renderFragments(view({ report: nothing, reading: { by: 'this window', files: 12, of: 77 } })).body;
        assert.ok(reading.includes('Nothing has been read in this range yet.') && !reading.includes('No requests fall in this range.'), reading);
        assert.ok(renderFragments(view({ report: nothing, scope: 'workspace', reading: { by: 'another window' } })).body.includes('Nothing has been read in this range yet.'));
        assert.ok(renderFragments(view({ report: nothing })).body.includes('No requests fall in this range.'));
        // Limits read in a range it has not finished: said to be what was read so far, never that the range has no request.
        const limited = renderFragments(view({ report: { ...nothing, limitWindows: report().limitWindows }, reading: { by: 'another window' } })).body;
        assert.ok(limited.includes('<h2>No request read in this range yet</h2><p>No request has been read in this range yet; the usage limits read in it so far are below.</p>'), limited);
        assert.ok(!limited.includes('Nothing has been read in this range yet.') && !limited.includes('Usage limits were reached in it'));
    });

    test('a range with no request but limits reached shows them, and says so', () => {
        const refusedOnly = report({ totals: emptyTotals(), days: [], models: [], kinds: [], efforts: [], projects: [], sessions: [] });
        const body = renderFragments(view({ report: refusedOnly })).body;
        assert.ok(body.includes('<h2>No request in this range</h2>'), body);
        assert.ok(body.includes('No requests fall in this range. Usage limits were reached in it: they are below.'));
        assert.ok(body.includes('Usage limits reached') && body.includes('2 requests refused from'));
        // One account chosen, whose only use in the range is a limit: the limit shows.
        const chosen = renderFragments(view({ report: refusedOnly, account: 'none' })).body;
        assert.ok(chosen.includes('No request of a session that records no account falls in this range. Usage limits were reached in it') && chosen.includes('2 requests refused from'));
        // With none, there is nothing in the range at all.
        const nothing = renderFragments(view({ report: { ...refusedOnly, limitWindows: [] } })).body;
        assert.ok(nothing.includes('<h2>Nothing in this range</h2>') && !nothing.includes('Usage limits'));
    });

    test("the total's line says how much of it is cache reads, cut rather than rounded up", () => {
        const page = (cacheRead: number, rest: number) =>
            renderFragments(view({ report: report({ totals: { ...totals(cacheRead + rest), input: rest, cacheRead } }) })).body;
        // The maintainer's last 7 days: 98.0% of 12.2 billion was cache reads.
        assert.ok(page(11_997_234_660, 239_749_843).includes('</button> · 98% cache reads · 3 requests'));
        assert.ok(page(996, 4).includes('· 99% cache reads'), 'rounded up to all of it');
        assert.ok(page(1, 999).includes('· under 1% cache reads'));
        assert.ok(!page(0, 1_000).includes('% cache reads'));
    });

    test("the cache reads' share is one figure, cut alike on the total's line and on its bar", () => {
        // Found in the README's GIF: today's 95.94% was 95% on the line and
        // 96% on the Cache read bar just below it.
        const shown = (cacheRead: number, rest: number) => {
            const body = renderFragments(view({ report: report({ totals: { ...totals(cacheRead + rest), input: rest, cacheRead } }) })).body;
            const line = /· ([^ ]+) cache reads · /.exec(body)?.[1];
            const bar = /title="Cache read">Cache read<\/div>[\s\S]*?class="row-share">([^<]*)</.exec(body)?.[1];
            return [line, bar];
        };
        assert.deepStrictEqual(shown(95_938, 4_062), ['95%', '95%']);
        assert.deepStrictEqual(shown(996, 4), ['99%', '99%'], '99.6% is not all of it');
        assert.deepStrictEqual(shown(56, 944), ['5.6%', '5.6%']);
        // 0.29 is a hair under 29 as a float: still 29%.
        assert.deepStrictEqual(shown(29, 71), ['29%', '29%']);
        assert.strictEqual(cutPercent(0.999_99), '99%');
        assert.strictEqual(cutPercent(0.0999), '9.9%');
        assert.strictEqual(cutPercent(0), '0.0%');
    });

    test("every share on the page is cut, the projects' and the thinking's too", () => {
        // Found reviewing the README's GIF: the projects' 19.49% read 19.5%,
        // rounded up, while every bar was cut.
        const whole = totals(1_000_000);
        whole.output = 1_000;
        whole.thinking = 996;
        const part = totals(194_903);
        const body = renderFragments(
            view({
                report: report({
                    totals: whole,
                    projects: [{ project: { kind: 'root', path: '/repo/a' }, projectKey: 'root:/repo/a', label: 'a', sessions: 1, totals: part, models: [], agents: [], accounts: [], moreAccounts: 0 }],
                }),
            }),
        ).body;
        assert.ok(body.includes('<td class="num" data-gone="30">19.4%</td>'), 'the share rounded up');
        assert.ok(body.includes('99% of output was thinking'), 'the thinking share rounded up');
    });

    test('processed, never used, and cache reads explained', () => {
        const fragments = renderFragments(view({ report: report({ totals: { ...totals(1_278), input: 278, cacheRead: 1_000 } }) }));
        const all = text(fragments).toLowerCase();
        assert.ok(all.includes('tokens processed'));
        assert.ok(!/tokens used|used tokens/.test(all + fragments.tips.toLowerCase()));
        assert.ok(all.includes('78% cache reads'));
        // What they are, in the total's (i).
        assert.ok(fragments.tips.includes('<p>Cache reads are the conversation each request sends again, which the cache serves'));
        // One share of cache reads on the page, not a second of input alone.
        assert.strictEqual(all.match(/% cache reads|read from the cache/g)?.length, 1, all);
    });

    test('the cap is disclosed on the page and in the export', () => {
        const capped = renderFragments(view({ report: report({ omitted: { sessions: 7, projects: 2, models: 0, efforts: 0, dayModels: 0, limitWindows: 0, accounts: 0, accountsSeen: 0 } }) }));
        assert.ok(capped.body.includes('7 smaller sessions') && capped.body.includes('2 smaller projects'));
        assert.ok(capped.copy.notes.some(n => n.includes('7 smaller sessions')));
    });

    test('every capped list says how many rows it left out', () => {
        const capped = renderFragments(
            view({ report: report({ omitted: { sessions: 0, projects: 0, models: 3, efforts: 2, dayModels: 5, limitWindows: 4, accounts: 0, accountsSeen: 0 } }) }),
        );
        assert.ok(capped.body.includes('…and 3 smaller models, counted in the totals'));
        assert.ok(capped.body.includes('…and 2 smaller effort levels, counted in the totals'));
        assert.ok(capped.body.includes('…and 4 earlier ones, not listed.'));
        assert.ok(capped.csv.notes.includes('5 older day-and-model rows are counted in the totals but not listed'));
        const whole = renderFragments(view());
        assert.ok(!whole.body.includes('…and') && !whole.csv.notes.some(n => n.includes('not listed')));
    });

    test('past 400 days, the newest are drawn, and the note says the rest are in the totals', () => {
        const t = totals(5);
        const long = report({
            range: 'coverage',
            from: '2025-01-01',
            to: '2026-10-09',
            days: [{ date: '2025-01-01', totals: t }, { date: '2025-09-04', totals: t }, { date: '2026-10-09', totals: t }],
        });
        const body = renderFragments(view({ report: long })).body;
        assert.strictEqual((body.match(/class="column"/g) ?? []).length, 400);
        // 400 days back from the 9th of October, inclusive.
        assert.ok(body.includes('<span>2025-09-05</span><span>2026-10-09</span>'), 'not the newest 400 days');
        assert.ok(body.includes('The newest 400 are drawn; 2 earlier days with requests are in the totals.'));
        assert.ok(!renderFragments(view()).body.includes('The newest'));
    });

    test('a day later than today, from a clock ahead, is no column: the note counts it', () => {
        const t = totals(5);
        const ahead = report({ days: [{ date: '2026-10-09', totals: t }, { date: '2026-10-10', totals: t }] });
        const body = renderFragments(view({ report: ahead })).body;
        assert.ok(body.includes('<span>2026-10-07</span><span>2026-10-09</span>'), 'the columns went past the range');
        assert.ok(body.includes('A later day, from a clock ahead of this one, is in the totals.'));
    });

    test('requests dated more than a day ahead are said to be kept, and counted once this clock reaches them', () => {
        assert.ok(!renderFragments(view()).diagnostics.includes('Dated ahead'));
        const one = renderFragments(view({ report: report({ coverage: { ...report().coverage, ahead: 1 } }) })).diagnostics;
        assert.ok(one.includes("1 request dated more than a day after this machine's clock, kept and counted once it reaches it"), one);
        const two = renderFragments(view({ report: report({ coverage: { ...report().coverage, ahead: 2 } }) })).diagnostics;
        assert.ok(two.includes('2 requests dated more than a day after'), two);
    });

    test('lines too long to read are called that, whatever made them so', () => {
        const long = report({ coverage: { ...report().coverage, oversizeLines: 2 } });
        assert.ok(renderFragments(view({ report: long })).diagnostics.includes('0 malformed, 2 too long to read'));
    });

    test('with its data folder gone, a kept history is still shown, under a banner that says so', () => {
        const gone = { roots: [{ path: '~/.claude', source: 'the default', exists: false }] };
        const kept = text(renderFragments(view({ status: 'no-roots', ...gone })));
        assert.ok(kept.includes('No data folder of an agent turned on is found now, so this is the history kept so far.'));
        assert.ok(kept.includes('data-action="chooseFolder"') && kept.includes('By model'), 'the history was not shown');
        const none = text(renderFragments(view({ status: 'no-roots', ...gone, report: report({ coverage: { ...report().coverage, requests: 0 } }) })));
        assert.ok(none.includes('No data folder found') && !none.includes('By model'));
    });

    test('a history set aside is named, on the page and in the diagnostics', () => {
        const moved = renderFragments(view({ recoveredFrom: `usage.sqlite.corrupt-${HOSTILE}` }));
        assert.ok(moved.body.includes('The history could not be read, so it was set aside as usage.sqlite.corrupt-&lt;img'));
        assert.ok(/<dt>Set aside<\/dt><dd>usage\.sqlite\.corrupt-&lt;img/.test(moved.diagnostics), moved.diagnostics.slice(0, 400));
        assert.ok(!text(moved).includes(`corrupt-${HOSTILE}`));
        assert.ok(!text(renderFragments(view())).includes('set aside'));
    });

    test('a day with nothing still gets a column, so a gap reads as a gap', () => {
        const all = renderFragments(view()).body;
        assert.strictEqual((all.match(/class="column"/g) ?? []).length, 3, 'three days from the 7th to the 9th');
    });

    test('the CSV holds every input of a hand-made cost calculation, and no price', () => {
        const { csv } = renderFragments(view());
        for (const column of ['input_tokens', 'cache_creation_5m', 'cache_creation_1h', 'cache_read_input_tokens', 'output_tokens', 'web_search_requests', 'web_fetch_requests', 'model', 'variant']) {
            assert.ok(csv.header.includes(column), column);
        }
        assert.ok(!csv.header.some(h => /cost|price|usd|\$/i.test(h)));
        assert.ok(csv.notes.some(n => n.startsWith('time zone: Europe/Rome')));
        assert.ok(csv.notes.some(n => n.includes('largest output per message.id')));
    });

    test('the CSV is apart by what a price depends on, and its notes say how to read those columns', () => {
        const t = totals(1);
        const row = (model: string, speed: string | null, inferenceGeo: string | null, promptSize: 'up-to-100k' | 'over-200k' | null) =>
            ({ provider: 'claude-code' as const, date: '2026-10-09', model, variant: null, speed, inferenceGeo, promptSize, totals: t });
        const { csv } = renderFragments(
            view({ report: report({ dayModels: [row('claude-haiku-5-5', 'standard', 'global', 'over-200k'), row('claude-opus-5-5', 'fast', 'us', 'up-to-100k'), row('claude-opus-5-5', null, null, null)] }) }),
        );
        const at = (name: string) => csv.header.indexOf(name);
        assert.deepStrictEqual(csv.rows.map(r => [r[at('speed')], r[at('inference_geo')], r[at('prompt_size')]]), [
            ['standard', 'global', 'over-200k'],
            ['fast', 'us', 'up-to-100k'],
            ['', '', ''],
        ]);
        for (const said of ['fast, and us, are billed higher', 'Claude Haiku 5.5 prices a request over 100,000 higher', 'thinking_tokens are part of output_tokens']) {
            assert.ok(csv.notes.some(n => n.includes(said)), said);
        }
    });

    test("the page's own exports quote, guard formulas, and open with their notes", () => {
        const page = runPage(renderFragments(view()));
        assert.deepStrictEqual(page.posted[0]?.type, 'ready');

        const csv = page.click('export');
        const lines = csv.split('\n');
        assert.ok(lines[0].startsWith('# extension: LLM Tokenizer 2.2.0'));
        assert.ok(lines.includes('"agent","date","model","variant","speed","inference_geo","prompt_size","requests","input_tokens","cache_creation_input_tokens","cache_creation_5m","cache_creation_1h","cache_read_input_tokens","output_tokens","thinking_tokens","web_search_requests","web_fetch_requests","complete"'));
        assert.ok(csv.includes(`"'=cmd|""/c calc""!A1"`), 'a model id was left able to run as a formula');

        const copied = page.click('copy');
        assert.ok(copied.split('\n').some(l => l.split('\t').length === 8 && l.includes(HOSTILE)), 'a session row lost its columns');
    });

    test('Export CSV… sits beside Refresh, and says what the page showed as it made the text, which the file is named for', () => {
        const fragments = renderFragments(view({ range: '30d', scope: 'workspace' }));
        assert.ok(fragments.status.includes('<button type="button" data-action="export">Export CSV…</button>'), fragments.status);
        assert.ok(!fragments.diagnostics.includes('data-action="export"'), 'Export CSV… is in two places');
        const page = runPage(fragments);
        page.click('export');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), {
            type: 'export',
            text: page.posted.at(-1)?.text,
            choice: { range: '30d', scope: 'workspace', agent: 'all', account: 'all' },
        });
    });

    test('Copy guards formulas as the CSV does: pasted, a cell is read the same way', () => {
        const formula = '=HYPERLINK("https://example.com/?"&A1)';
        const session = { ...report().sessions[0], label: formula, sessionId: '+1' };
        const copied = runPage(renderFragments(view({ report: report({ sessions: [session] }) }))).click('copy');
        const row = copied.split('\n').find(l => l.includes('HYPERLINK'))?.split('\t');
        // After the agent and the time it started.
        assert.deepStrictEqual(row?.slice(2, 4), [`'${formula}`, "'+1"]);
    });

    test("the page takes data only from the editor, whose messages come from the page's own origin", () => {
        const page = runPage(renderFragments(view()));
        const forged = renderFragments(view({ report: report({ sessions: [{ ...report().sessions[0], label: 'forged', sessionId: 'forged' }] }) }));
        // Another frame in the window, a site in Simple Browser say.
        page.message('https://evil.example', forged);
        assert.ok(!page.click('copy').includes('forged'), 'a message from another frame was shown');
        page.message(ORIGIN, forged);
        assert.ok(page.click('copy').includes('forged'));
    });

    test("an export's notes cannot split into columns: tabs are spaces there too", () => {
        const fragments = renderFragments(view());
        fragments.copy.notes.push('a\tnote');
        assert.ok(runPage(fragments).click('copy').split('\n').includes('# a note'));
    });

    test('an export is stamped when it is made, not when the page last had data', async () => {
        const fragments = renderFragments(view());
        await new Promise(resolve => setTimeout(resolve, 5));
        // Nothing in the data moves with the clock, so data unchanged is not posted again.
        assert.deepStrictEqual(renderFragments(view()), fragments);
        const page = runPage(fragments);
        const stamp = (text: string) => /^# exported: (.+)$/m.exec(text)?.[1];
        const clicked = Date.now();
        const csv = stamp(page.click('export'));
        assert.ok(csv && Date.parse(csv) >= clicked, `stamped ${csv}, clicked ${new Date(clicked).toISOString()}`);
        assert.ok(stamp(page.click('copy')));
    });

    test('the page carries the nonce and a strict policy, and its data cannot close the script', () => {
        const html = renderUsagePage('abc', "default-src 'none'; script-src 'nonce-abc'", renderFragments(view({ report: report({ dayModels: [{ provider: 'claude-code', date: '2026-10-09', model: '</script><script>alert(1)</script>', variant: null, speed: null, inferenceGeo: null, promptSize: null, totals: totals(1) }] }) })));
        assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-abc'">`));
        assert.strictEqual((html.match(/<\/script>/g) ?? []).length, 1);
    });

    test("a header's button sorts its table, numbers as numbers, and says which way", () => {
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], [
            { label: 'b', processed: '9' },
            { label: 'a', processed: '100' },
            { label: 'c', processed: '20' },
        ]);
        const page = livePage(renderFragments(view()), [sessions]);
        // Largest first on load: 100 above 20 above 9, never "9" above "20".
        assert.deepStrictEqual(sessions.order(), ['a', 'c', 'b']);
        assert.deepStrictEqual([sessions.sortOf('processed'), sessions.sortOf('label')], ['descending', 'none']);
        // Names start A to Z; a second click turns it round.
        page.click(sessions.button('label'));
        assert.deepStrictEqual([sessions.order(), sessions.sortOf('label'), sessions.sortOf('processed')], [['a', 'b', 'c'], 'ascending', 'none']);
        page.click(sessions.button('label'));
        assert.deepStrictEqual([sessions.order(), sessions.sortOf('label')], [['c', 'b', 'a'], 'descending']);
    });

    test('an update keeps each table\'s sort, the diagnostics as they were, and the focus where it was', () => {
        const rows = [
            { label: 'b', processed: '9' },
            { label: 'a', processed: '100' },
        ];
        const before = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const page = livePage(renderFragments(view()), [before]);
        page.click(before.button('label'));
        page.details.current = { open: true };
        page.document.activeElement = { matches: () => true, closest: () => null, getAttribute: (name: string) => (name === 'data-range' ? '30d' : null) };

        const after = fakeStrip('sessions', 'processed', ['label', 'processed'], [...rows, { label: 'c', processed: '50' }]);
        const next = renderFragments(view({ report: report({ sessions: [{ ...report().sessions[0], label: 'moved', sessionId: 'next' }] }) }));
        page.update(next, [after]);
        assert.deepStrictEqual([after.order(), after.sortOf('label')], [['a', 'b', 'c'], 'ascending']);
        assert.strictEqual(page.details.current?.open, true, 'the diagnostics closed on an update');
        assert.deepStrictEqual(page.focused, ['button[data-range="30d"]']);
        // And the exports are the update's.
        page.click({ dataset: { action: 'copy' } });
        assert.ok(page.posted.at(-1)?.text?.includes('next'));
    });

    test('the page keeps where it is for when it comes back: its scroll, each list\'s sort and page, an open Diagnostics', () => {
        const rows = Array.from({ length: 25 }, (_, i) => ({ label: `s${String(i).padStart(2, '0')}`, processed: String(100 - i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        // Made in the page's own realm: compared as the editor keeps it, as JSON.
        const kept = () => JSON.parse(JSON.stringify(page.kept() ?? null)) as NonNullable<ReturnType<typeof page.kept>>;
        // Each change is kept as it comes, not only once the reader scrolls.
        page.click(sessions.button('label'));
        assert.deepStrictEqual(kept().sorts, { sessions: { key: 'label', ascending: true } });
        page.click(pager.button('next'));
        assert.deepStrictEqual(kept().at, { sessions: 1 });
        page.details.current = { open: true };
        page.toggle();
        assert.strictEqual(kept().diagnostics, true);
        page.scroll(640);
        assert.deepStrictEqual(kept(), { scrollY: 640, anchor: null, sorts: { sessions: { key: 'label', ascending: true } }, at: { sessions: 1 }, diagnostics: true, opened: [] });
    });

    test('a page brought back from its HTML is where it was hidden: its scroll, each list\'s sort and page, an open Diagnostics', () => {
        const rows = Array.from({ length: 25 }, (_, i) => ({ label: `s${String(i).padStart(2, '0')}`, processed: String(100 - i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const saved = { scrollY: 640, sorts: { sessions: { key: 'label', ascending: true } }, at: { sessions: 2 }, diagnostics: true };
        const page = livePage(renderFragments(view()), [sessions], [fakePager('sessions')], {}, undefined, saved);
        assert.deepStrictEqual(sessions.reachable(), [2]);
        assert.deepStrictEqual(sessions.pages()[0].slice(0, 2), ['s00', 's01']);
        assert.strictEqual(sessions.sortOf('label'), 'ascending');
        assert.strictEqual(page.details.current?.open, true);
        assert.deepStrictEqual(page.window.scrolledTo, [640]);
        // A state another version kept, or none, is no place to go back to,
        // and leaves the page keeping its own from there.
        const strip = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const next = fakePager('sessions');
        const plain = livePage(renderFragments(view()), [strip], [next], {}, undefined, { at: 'x', sorts: [1], scrollY: '640', diagnostics: 'yes' });
        assert.deepStrictEqual(plain.window.scrolledTo, []);
        assert.strictEqual(plain.details.current?.open, false);
        assert.deepStrictEqual(strip.reachable(), [0]);
        plain.click(strip.button('label'));
        plain.click(next.button('next'));
        assert.deepStrictEqual(JSON.parse(JSON.stringify(plain.kept())), {
            scrollY: 0,
            anchor: null,
            sorts: { sessions: { key: 'label', ascending: true } },
            at: { sessions: 1 },
            diagnostics: false,
            opened: [],
        });
    });

    test("focus on a table's header returns to that table's, not to the first one with the same key", () => {
        // Projects and Sessions both sort by label and processed: the first
        // match in the page was the Projects table's, so Enter sorted the wrong one.
        const page = livePage(renderFragments(view()), [fakeStrip('sessions', 'processed', ['label', 'processed'], [])]);
        const sessions = { id: 'sessions' };
        page.document.activeElement = {
            matches: (s: string) => s === 'button',
            closest: (s: string) => (s === '.pages[id]' ? sessions : null),
            getAttribute: (name: string) => (name === 'data-sort-key' ? 'processed' : null),
        };
        page.update(renderFragments(view({ zone: 'UTC' })), [fakeStrip('sessions', 'processed', ['label', 'processed'], [])]);
        assert.deepStrictEqual(page.focused, ['#sessions > .page:nth-child(1) button[data-sort-key="processed"]']);
        // Put back without scrolling to it: the reader may have scrolled away from what they last pressed.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.focusedWith)), [{ preventScroll: true }]);
        assert.deepStrictEqual(page.scrolledIntoView, [], 'out of view before, and brought back');
        // One the reader saw, which the update moved: brought back the least way.
        const seen = { ...page.document.activeElement as object, getBoundingClientRect: () => ({ top: 300, bottom: 320 }) };
        page.document.activeElement = seen;
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), [fakeStrip('sessions', 'processed', ['label', 'processed'], [])]);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.scrolledIntoView)), [
            ['#sessions > .page:nth-child(1) button[data-sort-key="processed"]', { block: 'nearest', inline: 'nearest' }],
        ]);
        // And one below the window, which the reader had scrolled away from: left where it is.
        page.document.activeElement = { ...seen, getBoundingClientRect: () => ({ top: 900, bottom: 920 }) };
        page.update(renderFragments(view({ zone: 'Asia/Tokyo' })), [fakeStrip('sessions', 'processed', ['label', 'processed'], [])]);
        assert.strictEqual(page.scrolledIntoView.length, 1);
        // The diagnostics' own header, which is no button, keeps its focus too.
        page.document.activeElement = { matches: (s: string) => s === '#diagnostics > summary', closest: () => null, getAttribute: () => null };
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), []);
        assert.strictEqual(page.focused.at(-1), '#diagnostics > summary');
    });

    test('an update that changes nothing in a region leaves that region as it is', () => {
        const first = renderFragments(view());
        const page = livePage(first, []);
        page.update(first, []);
        const once = page.written.length;
        page.update(first, []);
        assert.strictEqual(page.written.length, once, 'an unchanged page was written again');
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.ok(page.written.length > once);
    });

    test('sorting and every action work from the keyboard, as buttons', () => {
        const all = text(renderFragments(view()));
        assert.ok(/<th[^>]*aria-sort="descending"><button type="button" data-sort-key="processed">/.test(all));
        for (const action of ['refresh', 'copy', 'export', 'clear', 'showLog']) {
            assert.ok(all.includes(`<button type="button" data-action="${action}"`), action);
        }
        assert.ok(all.includes('aria-pressed="true">7 days'));
    });

    /** `n` sessions, labelled p0, p1, … */
    const manySessions = (n: number) => Array.from({ length: n }, (_, i) => ({ ...report().sessions[0], sessionId: `s${i}`, label: `p${i}` }));

    test('a long list pages sideways, ten rows a page, the first in view, with a pager that says which rows those are', () => {
        const body = renderFragments(view({ report: report({ sessions: manySessions(23) }) })).body;
        // Three pages of sessions and the one of projects, each with its own header.
        assert.strictEqual((body.match(/<table class="page[ "]/g) ?? []).length, 4);
        assert.strictEqual((body.match(/data-sort-key="active"/g) ?? []).length, 3);
        assert.strictEqual((body.match(/<table class="page opens" inert>/g) ?? []).length, 2, 'a page out of view can be reached as rendered');
        assert.strictEqual((body.match(/<tr data-k-started/g) ?? []).length, 23);
        assert.ok(
            body.includes(
                '<div class="pages" id="sessions" role="region" aria-label="Sessions, sorted by Processed, descending" data-title="Sessions" data-rows="23" data-page-rows="10" data-sort="processed" data-ascending="false">',
            ),
        );
        assert.ok(body.includes('<nav class="pager" data-pages="sessions" aria-label="Sessions, by page">'));
        // Its range as wide on every page as on its last, which it holds unseen, so that a page turned moves neither its buttons nor the list; its first and last each whole.
        assert.ok(
            body.includes(
                '<span class="range"><output aria-live="polite"><span class="unbroken">1–10</span> <span class="unbroken">of 23</span></output><span class="widest" aria-hidden="true"><span class="unbroken">21–23</span> <span class="unbroken">of 23</span></span></span>',
            ),
            body,
        );
        // The last page's, a whole one where the rows end a page.
        for (const [rows, widest] of [
            [20, '11–20</span> <span class="unbroken">of 20'],
            [100, '91–100</span> <span class="unbroken">of 100'],
            [1_000, '991–1,000</span> <span class="unbroken">of 1,000'],
        ] as const) {
            const list = renderFragments(view({ report: report({ sessions: manySessions(rows) }) })).body;
            assert.ok(list.includes(`<span class="widest" aria-hidden="true"><span class="unbroken">${widest}</span></span>`), String(rows));
        }
        assert.ok(/data-page="previous"[^>]*aria-disabled="true"/.test(body) && !/data-page="next"[^>]*aria-disabled/.test(body));
        // Ten or fewer: one page, and no pager.
        const few = renderFragments(view({ report: report({ sessions: manySessions(10) }) })).body;
        assert.ok(!few.includes('<nav class="pager"'));
        assert.strictEqual((few.match(/<table class="page[ "]/g) ?? []).length, 2);
        assert.ok(!few.includes(' inert'));
    });

    test('Usage limits reached lists the newest first, a page at a time', () => {
        const windows = Array.from({ length: 12 }, (_, i) => ({ provider: 'claude-code' as const, account: 'none', limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, i), date: '2026-10-09' }));
        const body = renderFragments(view({ report: report({ limitWindows: windows }) })).body;
        const newest = body.indexOf(`refused from ${wholeTime('2026-10-09 11:00')}`);
        const oldest = body.indexOf(`refused from ${wholeTime('2026-10-09 00:00')}`);
        assert.ok(newest !== -1 && oldest !== -1 && newest < oldest, 'not the newest first');
        assert.strictEqual((body.match(/<ul class="page plain-list"/g) ?? []).length, 2);
        assert.ok(body.includes('<ul class="page plain-list" inert>'));
        assert.ok(body.includes('<nav class="pager" data-pages="limits" aria-label="Usage limits reached, by page">'));
        assert.ok(body.includes('<output aria-live="polite"><span class="unbroken">1–10</span> <span class="unbroken">of 12</span></output><span class="widest" aria-hidden="true"><span class="unbroken">11–12</span> <span class="unbroken">of 12</span></span>'));
    });

    test('the pager turns a list a page at a time, says which rows are in view, and stops at either end', () => {
        const rows = Array.from({ length: 23 }, (_, i) => ({ label: `r${i}`, processed: String(100 - i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        const state = () => [pager.output.textContent, pager.disabled('previous'), pager.disabled('next'), sessions.reachable()];
        assert.deepStrictEqual(state(), ['1–10 of 23', 'true', 'false', [0]]);
        // Its first and last whole, and of what count, as the host writes them.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(pager.output.nodes)), [{ className: 'unbroken', textContent: '1–10' }, ' ', { className: 'unbroken', textContent: 'of 23' }]);
        page.click(pager.button('previous'));
        assert.deepStrictEqual(sessions.glides, [], 'turned back from the first page');

        page.click(pager.button('next'));
        assert.deepStrictEqual(sessions.glides, [600]);
        // Only the page it glides to can be reached, from the start: Tab after
        // the button goes into it, never back into the page it leaves.
        assert.deepStrictEqual(sessions.reachable(), [1]);
        page.rest(sessions);
        assert.deepStrictEqual(state(), ['11–20 of 23', 'false', 'false', [1]]);

        page.click(pager.button('next'));
        page.rest(sessions);
        assert.deepStrictEqual(state(), ['21–23 of 23', 'false', 'true', [2]]);
        page.click(pager.button('next'));
        assert.deepStrictEqual(sessions.glides, [600, 1200], 'went past the last page');

        page.click(pager.button('previous'));
        page.rest(sessions);
        assert.deepStrictEqual(state(), ['11–20 of 23', 'false', 'false', [1]]);
    });

    test('a swipe is a turn too: the page the strip rests on is the one in view', () => {
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 30 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        sessions.scrollLeft = 1199.5;
        page.rest(sessions);
        // Within a pixel of the edge, as a fractional scroll position is, it is left where it rests.
        assert.deepStrictEqual([pager.output.textContent, sessions.reachable(), sessions.scrollLeft], ['21–30 of 30', [2], 1199.5]);
    });

    test('a glide cut short between two pages is put back on the page it comes to rest nearest', () => {
        // Focus during a glide stops it, and a resize lets it end off a
        // page's edge; scroll snapping moves it no further.
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 30 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        sessions.scrollLeft = 700;
        page.rest(sessions);
        assert.deepStrictEqual([sessions.scrollLeft, sessions.reachable(), pager.output.textContent], [600, [1], '11–20 of 30']);
    });

    test('focus that lands on a page turns its strip there, where a glide it cut short left no scrollend', () => {
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 30 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        page.click(pager.button('next'));
        // Tab into the page it glides to stops the glide 250 px in, and no scrollend comes.
        sessions.scrollLeft = 250;
        page.focusIn(sessions.on(1));
        assert.deepStrictEqual([sessions.scrollLeft, sessions.reachable(), pager.output.textContent], [600, [1], '11–20 of 30']);
        // Focus on another page, by a script say, turns there too.
        page.focusIn(sessions.on(2));
        assert.deepStrictEqual([sessions.scrollLeft, sessions.reachable(), pager.output.textContent], [1200, [2], '21–30 of 30']);
        // Focus already on the page in view, and at rest, moves nothing.
        const before = pager.output.writes;
        page.focusIn(sessions.on(2));
        assert.deepStrictEqual([sessions.scrollLeft, pager.output.writes], [1200, before]);
        // Nor does focus anywhere else.
        page.focusIn({ closest: () => null });
        assert.strictEqual(sessions.scrollLeft, 1200);
    });

    test("the pager's line, a live region, is written only when it changes", () => {
        const rows = Array.from({ length: 25 }, (_, i) => ({ label: `r${i}`, processed: String(i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        assert.deepStrictEqual([pager.output.textContent, pager.output.writes], ['1–10 of 25', 1]);
        // An update that leaves the list as it was, a refresh's time say, reads nothing out again.
        page.update(renderFragments(view({ refreshedAt: Date.UTC(2026, 9, 9, 13) })), [sessions]);
        const again = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        page.update(renderFragments(view({ zone: 'UTC' })), [again]);
        assert.strictEqual(pager.output.writes, 1);
        page.click(pager.button('next'));
        page.rest(again);
        assert.deepStrictEqual([pager.output.textContent, pager.output.writes], ['11–20 of 25', 2]);
    });

    test("Reduce Motion, VS Code's or the system's, turns a page at once", () => {
        for (const motion of [{ vscodeReduced: true }, { systemReduced: true }]) {
            const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 25 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
            const pager = fakePager('sessions');
            const page = livePage(renderFragments(view()), [sessions], [pager], motion);
            page.click(pager.button('next'));
            assert.deepStrictEqual([sessions.glides, sessions.scrollLeft, sessions.reachable(), pager.output.textContent], [[], 600, [1], '11–20 of 25'], JSON.stringify(motion));
        }
        // And without it, the turn glides.
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 25 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
        const pager = fakePager('sessions');
        livePage(renderFragments(view()), [sessions], [pager]).click(pager.button('next'));
        assert.deepStrictEqual(sessions.glides, [600]);
    });

    test("a header's focus after an update returns to the page in view, or the last there is", () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `r${i}`, processed: String(100 - i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows(25));
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        page.click(pager.button('next'));
        page.rest(sessions);
        page.click(pager.button('next'));
        page.rest(sessions);
        const header = {
            matches: (s: string) => s === 'button',
            closest: (s: string) => (s === '.pages[id]' ? { id: 'sessions' } : null),
            getAttribute: (name: string) => (name === 'data-sort-key' ? 'processed' : null),
        };
        page.document.activeElement = header;
        page.update(renderFragments(view({ zone: 'UTC' })), [fakeStrip('sessions', 'processed', ['label', 'processed'], rows(25))]);
        assert.strictEqual(page.focused.at(-1), '#sessions > .page:nth-child(3) button[data-sort-key="processed"]');
        page.document.activeElement = header;
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), [fakeStrip('sessions', 'processed', ['label', 'processed'], rows(15))]);
        assert.strictEqual(page.focused.at(-1), '#sessions > .page:nth-child(2) button[data-sort-key="processed"]');
    });

    test("a band's control the reader saw is brought back by itself, never its band, which can be taller than the window; a row's own, with its row", () => {
        const scrolled: string[] = [];
        const band = { classList: { contains: (name: string) => name === 'detail' }, scrollIntoView: () => scrolled.push('band') };
        const row = { classList: { contains: () => false }, scrollIntoView: () => scrolled.push('row') };
        const copy = { focus: () => undefined, closest: (s: string) => (s === 'tr' ? band : null), scrollIntoView: () => scrolled.push('copy') };
        const twist = { focus: () => undefined, closest: (s: string) => (s === 'tr' ? row : null), scrollIntoView: () => scrolled.push('twist') };
        const found = (selector: string) => (selector.startsWith('button[data-detail-action=') ? copy : selector.startsWith('button[data-detail=') ? twist : null);
        const page = livePage(renderFragments(view()), [], [], {}, found);
        const focusedOn = (attributes: Record<string, string>) => ({
            matches: (s: string) => s === 'button',
            closest: () => null,
            getAttribute: (name: string) => attributes[name] ?? null,
            getBoundingClientRect: () => ({ top: 300, bottom: 320 }),
        });
        page.document.activeElement = focusedOn({ 'data-detail-action': 'copy-session', 'data-band': 'ds0123456789ab' });
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        page.document.activeElement = focusedOn({ 'data-detail': 'ds0123456789ab' });
        page.update(renderFragments(view({ zone: 'Asia/Tokyo' })), []);
        assert.deepStrictEqual(scrolled, ['copy', 'row']);
    });

    test('a restored control taller than the window, as a long list of limits in a short panel, stays where the reader left it; a shorter one is brought back', () => {
        const scrolled: number[] = [];
        let height = 1000;
        const strip = { focus: () => undefined, closest: () => null, getBoundingClientRect: () => ({ top: 100, bottom: 100 + height }), scrollIntoView: () => scrolled.push(height) };
        const page = livePage(renderFragments(view()), [], [], {}, selector => (selector === '#limits' ? strip : null));
        page.document.activeElement = { matches: (s: string) => s === '.pages[id]', id: 'limits', closest: () => null, getAttribute: () => null, getBoundingClientRect: () => ({ top: 100, bottom: 400 }) };
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        height = 300;
        page.update(renderFragments(view({ zone: 'Asia/Tokyo' })), []);
        assert.deepStrictEqual(scrolled, [300]);
    });

    test("a list's page turned by a swipe or the keys hands focus to its twin inside the tips' update: a tip kept at a header's (i) goes with it", () => {
        const html = renderUsagePage('n0nce', "default-src 'none'", renderFragments(view()));
        assert.ok(html.includes('if (again) { tips.update(() => again.focus({ preventScroll: true })); }'), "the hand-over taken for the reader's, which closes the tip");
    });

    test('a list with nothing to focus in it, Usage limits reached, keeps its focus across an update', () => {
        // Its strip is then itself a stop on Tab, and the arrow keys turn its pages.
        const page = livePage(renderFragments(view()), []);
        page.document.activeElement = { matches: (s: string) => s === '.pages[id]', id: 'limits', closest: () => null, getAttribute: () => null };
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual(page.focused, ['#limits']);
    });

    test("a focused range, agent or scope button is ringed whole: over the button after it and the line below, apart from a pressed one filled with the ring's colour, and in High Contrast around its pressed mark; a pressed one is marked in every theme", () => {
        const html = renderUsagePage('n0nce', "default-src 'none'", renderFragments(view()));
        // In High Contrast a pressed one's outline whole, drawn above the button after it, whose border it shares.
        assert.ok(html.includes('body.vscode-high-contrast .segmented button[aria-pressed="true"] { position: relative; }'));
        // In forced colours, which paint every button alike, underlined.
        assert.ok(/@media \(forced-colors: active\) \{[^@]*\n {4}button\[aria-pressed="true"\] \{ text-decoration: underline 2px; text-underline-offset: 3px; \}\n\}/.test(html), 'a pressed button unmarked in forced colours');
        // Above its neighbours, the page's own colour between it and its ring.
        assert.ok(html.includes('.segmented button:focus-visible { z-index: 1; box-shadow: 0 0 0 2px var(--surface); }'));
        // In High Contrast a pressed one is marked by an outline, which took the ring's place: ringed as any button, its mark inside the ring.
        const pressed = html.indexOf('body.vscode-high-contrast button[aria-pressed="true"] { outline: 1px solid var(--vscode-contrastActiveBorder); outline-offset: -1px; }');
        const focused = html.indexOf(
            'body.vscode-high-contrast button[aria-pressed="true"]:focus-visible {\n    outline: 1px solid var(--vscode-focusBorder);\n    outline-offset: 2px;\n    box-shadow: 0 0 0 2px var(--surface), inset 0 0 0 1px var(--vscode-contrastActiveBorder);\n}',
        );
        assert.ok(pressed >= 0 && focused > pressed, 'a pressed button whose focus shows nothing');
    });

    test("a control Tab gives focus to comes into view with its ring, 3 px outside it, or with its row, a row's button's ring; focus an update gives back, or another key or a pointer moves, is left where it is", () => {
        const page = livePage(renderFragments(view()), []);
        const control = (top: number, bottom: number, row?: { top: number; bottom: number }) => ({
            getBoundingClientRect: () => ({ top, bottom }),
            matches: (s: string) => row !== undefined && s === 'button.twist',
            closest: (s: string) => (s === 'tr' && row ? { getBoundingClientRect: () => row } : null),
        });
        const tab = (target: unknown) => {
            page.press('Tab');
            page.focusIn(target);
        };
        // At the window's foot, 800 px, its ring 3 px below it: the page goes up what the ring needs, a part of a pixel a whole one.
        tab(control(780, 798));
        tab(control(780, 797.4));
        assert.deepStrictEqual(page.window.scrolledBy, [
            [0, 1],
            [0, 1],
        ]);
        // A row's button, ringed on its row.
        tab(control(770, 790, { top: 766, bottom: 802.5 }));
        assert.deepStrictEqual(page.window.scrolledBy.at(-1), [0, 3]);
        // At its top, by Shift+Tab: the page goes down.
        tab(control(1, 20));
        tab(control(1.6, 20));
        assert.deepStrictEqual(page.window.scrolledBy.slice(-2), [
            [0, -2],
            [0, -2],
        ]);
        // One out of view the browser centres, ring and all; one in view with its ring stays; a row taller than the window is left as the browser leaves it.
        const moved = page.window.scrolledBy.length;
        tab(control(900, 920));
        tab(control(100, 120));
        tab(control(700, 720, { top: -100, bottom: 900 }));
        assert.strictEqual(page.window.scrolledBy.length, moved);
        // Tab's mark goes with the first focus it moves: a second, as a sort's or a click's queued behind the Tab, is left where it is.
        page.press('Tab');
        page.focusIn(control(100, 120));
        page.focusIn(control(780, 798));
        // So it goes with another key, a pointer put down, or the browser done moving focus, which may have left the page.
        page.press('Tab');
        page.press('Enter');
        page.focusIn(control(780, 798));
        page.press('Tab');
        page.pointerDown();
        page.focusIn(control(780, 798));
        page.press('Tab');
        page.elapse();
        page.focusIn(control(780, 798));
        assert.strictEqual(page.window.scrolledBy.length, moved);
    });

    test('High Contrast and forced colours: an open row dotted, as a list marks a selection, a focused one ringed solid, and the triangle in the text colour', () => {
        const html = renderUsagePage('n0nce', "default-src 'none'", renderFragments(view()));
        assert.ok(html.includes('body.vscode-high-contrast tr.open { outline: 1px dotted var(--vscode-contrastActiveBorder); outline-offset: -1px; }'));
        // A hovered row dashed, but not the focused one, whose ring the dashes would hide.
        assert.ok(html.includes('body.vscode-high-contrast table.opens tbody tr:not(.detail):not(.open):not(:has(button.twist:focus-visible)):hover { outline: 1px dashed'));
        assert.ok(
            html.includes(
                '@media (forced-colors: active) {\n' +
                    '    tr.open { outline: 1px dotted Highlight; outline-offset: -1px; }\n' +
                    '    table.opens tr:has(button.twist:focus-visible) { outline: 2px solid Highlight; outline-offset: -2px; }\n' +
                    '    button.twist::before { forced-color-adjust: none; border-color: transparent transparent transparent ButtonText; }\n',
            ),
        );
    });

    test("in a narrow panel no word or figure is broken across lines: a list gives up the columns it can do without, the least needed first, their values in each row's details; a name is cut, its title whole", () => {
        const fragments = renderFragments(view({ report: report({ sessions: manySessions(12) }) }));
        const html = renderUsagePage('n0nce', "default-src 'none'", fragments);
        // Headers and figures stay whole, a session's start wraps at its space alone, and a name is cut.
        assert.ok(!/table\.page[^{]*\{[^}]*overflow-wrap: anywhere/.test(html), 'a word or a figure broken anywhere');
        assert.ok(html.includes('table.page th button, table.page td.num, .unbroken { white-space: nowrap; }'));
        assert.ok(html.includes('table.page :is(td, th).label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }'));
        // Each list measures its own width, and a column gives way below what it, the columns that stay longer and the label at its narrowest take.
        assert.ok(html.includes('    container: list / inline-size;\n'));
        // Every list's, each agent's count's: Sessions' with two agents and with one, Projects', Accounts' with two agents and with one.
        const thresholds = [60, 52.5, 51.5, 45, 44, 41.5, 37.5, 35.5, 34, 30, 29.5, 28, 27, 24, 19, 18];
        for (const em of thresholds) {
            assert.ok(html.includes(`@container list (width < ${em}em) { table.page [data-gone="${em}"] { display: none; } }`), String(em));
        }
        assert.strictEqual((html.match(/@container list \(width < [0-9.]+em\) \{ table\.page \[data-gone=/g) ?? []).length, thresholds.length, 'a rule no list needs');
        // This history's one agent: the sessions' compactions first, then their requests, their active time, their project, and what they processed last of all.
        assert.ok(fragments.body.includes('<col data-gone="52.5" style="width: 8.5em">') && fragments.body.includes('<col data-gone="44" style="width: 6.5em">'));
        assert.ok(fragments.body.includes('<th class="num" data-gone="52.5" aria-sort="none"><button type="button" data-sort-key="compactions">Compactions</button></th>'));
        assert.strictEqual((fragments.body.match(/<td class="num" data-gone="52.5">/g) ?? []).length, 12, "every session's compactions");
        // A long-lived session's hundreds of hours in a long range fit their column.
        assert.ok(fragments.body.includes('<col data-gone="37.5" style="width: 7.5em">'), "active time's column");
        assert.strictEqual((fragments.body.match(/<td class="num" data-gone="37.5">/g) ?? []).length, 12, "every session's active time");
        // A session's start, sized for the widest a UI font writes, wraps at its space, its time under its day, below what the columns that stay longest take.
        const wraps = '@container list (width < 30em) { table.page col[data-wraps="30"] { width: var(--wrapped) !important; } table.page [data-wraps="30"] button.twist { white-space: normal; } }';
        assert.ok(html.includes(wraps));
        // Once the project too has given way, the start takes what what it processed leaves, and wraps only where that is too little: after the rule above, which it wins against.
        const widens = '@container list (width < 27em) { table.page col[data-wraps="30"] { width: auto !important; } }';
        assert.ok(html.indexOf(widens) > html.indexOf(wraps) && html.indexOf(wraps) >= 0, 'the start beside what it processed alone');
        assert.strictEqual(html.split(widens).length, 2, 'once');
        assert.ok(fragments.body.includes('<col data-wraps="30" style="width: 12em; --wrapped: 9em">'));
        assert.ok(fragments.body.includes('<span class="unbroken">2026-10-09</span> <span class="unbroken">10:00</span>'));
        // What it processed stays longest: it gives way only where it and the start, wrapped, no longer fit, the start alone then, and in a project's list beside the name at its narrowest.
        assert.ok(fragments.body.includes('<col data-gone="19" style="width: 10em">') && fragments.body.includes('<col data-gone="18" style="width: 10em">'), 'what it processed');
        assert.strictEqual((fragments.body.match(/<td class="num" data-gone="19">/g) ?? []).length, 12, "every session's figure");
        assert.ok(!/<th scope="row" class="opener[^"]*" data-gone=/.test(fragments.body), 'what opens a row gives way');
        // An account's name keeps its line: its badge and Name… wrap beneath it.
        assert.ok(html.includes('.account-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; }'));
        // The project's cell is cut, its title holds the whole name, and it gives way last: its details name it.
        assert.ok(fragments.body.includes(`<td class="label" data-gone="27"><span title="${'p0'}">p0</span></td>`) && fragments.body.includes('<col data-gone="27">'));
        assert.strictEqual((fragments.body.match(/<td class="label" data-gone="27">/g) ?? []).length, 12, "every session's project cell");
        assert.ok(/<th scope="row" class="opener label"><button type="button" class="twist" data-detail="dp[0-9a-f]{12}" aria-expanded="false"><span title="/.test(fragments.body), 'the project row');
        // Each list's strip is named, so that one with nothing focusable in it is named when Tab reaches it, with the sort it shows: a narrow panel may hide the column.
        for (const [id, name] of [
            ['sessions', 'Sessions, sorted by Processed, descending" data-title="Sessions'],
            ['projects', 'Projects, sorted by Processed, descending" data-title="Projects'],
            ['limits', 'Usage limits reached" data-title="Usage limits reached'],
        ]) {
            assert.ok(fragments.body.includes(`<div class="pages" id="${id}" role="region" aria-label="${name}"`), id);
        }
        // A focused row's ring is the row's own, whichever of its cells show; an item's figure goes under its words, at the right, rather than past the edge.
        assert.ok(html.includes('table.opens tr:has(button.twist:focus-visible) { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }'));
        assert.ok(!/:last-child \{ box-shadow: inset -1px/.test(html), 'a ring drawn on a cell a narrow panel may hide');
        assert.ok(html.includes('.plain-list li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 16px; padding: 2px 0; }\n.plain-list li > :last-child { margin-left: auto; }'));
        // A word wider than its line, an address, a file's name or a host's, breaks: in a band's facts, Diagnostics', an item's words, a banner, an empty range's why, and the line beside Refresh. Its dates and figures, in their spans, do not.
        assert.ok(html.includes('.band .facts dd, #diagnostics .facts dd, .plain-list li > :first-child, .banner, .empty-state p, #status .muted { min-width: 0; overflow-wrap: anywhere; }'));
        // The window's scrollbar keeps its room, so a band that makes the page longer or shorter than the window never moves the lists' width.
        assert.ok(html.includes('html { scrollbar-gutter: stable; }'));
        // Diagnostics' facts each beneath its name in a narrow panel, as a band's are, and a time zone wraps after its slashes.
        assert.ok(html.includes('#diagnostics { container-type: inline-size; }\n@container (max-width: 460px) {\n    #diagnostics .facts { grid-template-columns: minmax(0, 1fr); }'));
        // A list's pager and Collapse All go beneath its heading, at the right, each whole.
        assert.ok(html.includes('.section-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px 12px; margin: 0 0 12px; }'));
        assert.ok(html.includes('.section-head > .pager, .head-tools { margin-left: auto; }\n.collapse-all { white-space: nowrap; }'));
        // Its line in the middle of the cell, which the widest may make two lines tall.
        assert.ok(html.includes('.pager .range { display: inline-grid; }\n.pager .range > * { grid-area: 1 / 1; align-self: center; text-align: center; }\n.pager .range .widest { visibility: hidden; }'));
        assert.ok(html.includes('.head-tools { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px 10px; }'));
        // The controls: a group's buttons wrap as wholes, each label on one line, each line from the group's edge and a line apart, and the account filter is no wider than the panel, a long name cut with an ellipsis.
        assert.ok(html.includes('.segmented { display: inline-flex; flex-wrap: wrap; row-gap: 4px; max-width: 100%; padding-left: 1px; }'));
        // Each line's ends rounded, as the group's are, the page's script marking them.
        assert.ok(
            html.includes(
                '.segmented button { border-radius: 0; margin-left: -1px; white-space: nowrap; }\n' +
                    '/* A group\'s ends rounded, and, wrapped in a narrow panel, each line\'s ends, which the page\'s script marks: no selector finds them. */\n' +
                    '.segmented button:first-child, .segmented button.line-start { border-top-left-radius: 3px; border-bottom-left-radius: 3px; }\n' +
                    '.segmented button:last-child, .segmented button.line-end { border-top-right-radius: 3px; border-bottom-right-radius: 3px; }\n',
            ),
        );
        assert.ok(html.includes('    min-width: 0;\n    max-width: min(22em, 100%);\n    text-overflow: ellipsis;'));
    });

    test('a sort orders every row on every page, and shows the new order from its first page', () => {
        const rows = Array.from({ length: 12 }, (_, i) => ({ label: `r${String(i).padStart(2, '0')}`, processed: String(i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        // Largest first, across both pages, not page by page.
        assert.deepStrictEqual(sessions.pages(), [['r11', 'r10', 'r09', 'r08', 'r07', 'r06', 'r05', 'r04', 'r03', 'r02'], ['r01', 'r00']]);
        page.click(pager.button('next'));
        page.rest(sessions);
        page.click(sessions.button('label', 1));
        assert.deepStrictEqual(sessions.pages(), [['r00', 'r01', 'r02', 'r03', 'r04', 'r05', 'r06', 'r07', 'r08', 'r09'], ['r10', 'r11']]);
        assert.deepStrictEqual([sessions.scrollLeft, sessions.reachable(), pager.output.textContent], [0, [0], '1–10 of 12']);
        assert.deepStrictEqual([sessions.sortOf('label'), sessions.sortOf('processed')], ['ascending', 'none']);
    });

    test('an update keeps the page in view, or the last one there is when the list has grown shorter', () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `r${i}`, processed: String(100 - i) }));
        const before = fakeStrip('sessions', 'processed', ['label', 'processed'], rows(25));
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [before], [pager]);
        page.click(pager.button('next'));
        page.rest(before);
        page.click(pager.button('next'));
        page.rest(before);

        const longer = fakeStrip('sessions', 'processed', ['label', 'processed'], rows(26));
        page.update(renderFragments(view({ zone: 'UTC' })), [longer]);
        assert.deepStrictEqual([longer.scrollLeft, longer.reachable(), pager.output.textContent], [1200, [2], '21–26 of 26']);
        const shorter = fakeStrip('sessions', 'processed', ['label', 'processed'], rows(15));
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), [shorter]);
        assert.deepStrictEqual([shorter.scrollLeft, shorter.reachable(), pager.output.textContent], [600, [1], '11–15 of 15']);
    });

    test('focus on a header that slides out of view follows to the same header on the page in view', () => {
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], Array.from({ length: 15 }, (_, i) => ({ label: `r${i}`, processed: String(i) })));
        const page = livePage(renderFragments(view()), [sessions], [fakePager('sessions')]);
        page.document.activeElement = sessions.button('processed', 0);
        sessions.scrollLeft = 600;
        page.rest(sessions);
        assert.deepStrictEqual([sessions.focusedOn, sessions.reachable()], [['page 1 button[data-sort-key="processed"]'], [1]]);
    });

    test("focus on a pager's button returns to that pager's after an update", () => {
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], []);
        const page = livePage(renderFragments(view()), [sessions]);
        page.document.activeElement = {
            matches: (s: string) => s === 'button',
            closest: (s: string) => (s === 'nav[data-pages]' ? { dataset: { pages: 'sessions' } } : null),
            getAttribute: (name: string) => (name === 'data-page' ? 'next' : null),
        };
        page.update(renderFragments(view({ zone: 'UTC' })), [sessions]);
        assert.deepStrictEqual(page.focused, ['nav[data-pages="sessions"] button[data-page="next"]']);
    });

    test("focus on an account's Name… returns to its row's, on the page the row is on now", () => {
        const accounts = fakeStrip('accounts', 'processed', ['label', 'processed'], Array.from({ length: 15 }, (_, i) => ({ label: `a${i}`, processed: String(i) })));
        const focusedOn: number[] = [];
        const page = livePage(renderFragments(view()), [accounts], [], {}, selector =>
            selector === 'button[data-action="nameAccount"][data-key="k"]'
                ? { closest: (s: string) => (s === '.pages > .page' ? accounts.children[1] : null), focus: () => focusedOn.push(1) }
                : undefined,
        );
        page.document.activeElement = {
            matches: (s: string) => s === 'button',
            closest: () => null,
            getAttribute: (name: string) => (name === 'data-action' ? 'nameAccount' : name === 'data-key' ? 'k' : null),
        };
        page.update(renderFragments(view({ zone: 'UTC' })), [accounts]);
        // Its row went to the second page, which an update leaves out of reach: the list turns there first.
        assert.deepStrictEqual([accounts.reachable(), focusedOn], [[1], [1]]);
    });

    test("a session's or a project's details name every model its tokens went through, each with its share, cut; the row its figure alone", () => {
        const models = (shares: number[]) => shares.map((n, i) => ({ model: i === 0 ? HOSTILE : `claude-model-${i}`, variant: i === 0 ? '1m' : null, totals: totals(n) }));
        const session = { ...report().sessions[0], totals: totals(1_000), models: models([996, 4]) };
        const project = { ...report().projects[0], totals: totals(1_000), models: models([500, ...Array.from({ length: 9 }, () => 50)]) };
        const v = view({ report: report({ sessions: [session], projects: [project] }), modelLabel: id => (id === HOSTILE ? HOSTILE : id.toUpperCase()) });
        const body = renderFragments(v).body;
        assert.ok(body.includes('<td class="num" data-gone="19">1,000</td>') && !body.includes('CLAUDE-MODEL-1'), body);
        // 99.6% is not all of it, and a transcript's model id is escaped.
        const sessionBand = bandOf(v, 's', `claude-code\u0000${session.sessionId}`);
        assert.ok(sessionBand.includes('>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp; (1m)</div>') && sessionBand.includes('>99%</div>') && sessionBand.includes('>0.4%</div>'), sessionBand);
        // Every one of them, past the eight a hover named.
        const projectBand = bandOf(v, 'p', project.projectKey);
        assert.ok(projectBand.includes('>CLAUDE-MODEL-9</div>') && !projectBand.includes(' more'), projectBand);
    });

    /** A report of three accounts: one Claude Code is signed in to now, one it never named, and the sessions that record none. */
    function accountsReport(overrides: Partial<UsageReport> = {}): UsageReport {
        const base = report();
        const t = base.totals;
        const A = '0f1e2d3c-4b5a-4968-8776-655443322110';
        const ORG = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
        const B = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b';
        const ownerA = { accountUuid: A, organizationUuid: ORG };
        const ownerB = { accountUuid: B, organizationUuid: null };
        const half = { ...t, processed: Math.floor(t.processed / 2) };
        return report({
            accounts: [
                { key: `${A}/${ORG}`, provider: 'claude-code', owner: ownerA, sessions: 2, totals: half, models: [], projects: ['one', 'two'], projectTotals: [] },
                { key: `${B}/`, provider: 'claude-code', owner: ownerB, sessions: 1, totals: { ...t, processed: 300 }, models: [], projects: [HOSTILE], projectTotals: [] },
                { key: 'none', provider: 'claude-code', owner: null, sessions: 4, totals: { ...t, processed: 100 }, models: [], projects: ['old'], projectTotals: [] },
            ],
            accountsSeen: [
                { key: `${A}/${ORG}`, owner: ownerA, sessions: 2, firstTs: Date.UTC(2026, 9, 1, 9), lastTs: Date.UTC(2026, 9, 9, 11), ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null },
                { key: `${B}/`, owner: ownerB, sessions: 1, firstTs: Date.UTC(2026, 9, 3, 9), lastTs: Date.UTC(2026, 9, 4, 9), ordinal: 2, organizationOrdinal: 1, organizations: 1, plan: null },
                { key: 'none', owner: null, sessions: 4, firstTs: Date.UTC(2026, 8, 1, 9), lastTs: Date.UTC(2026, 8, 30, 9), ordinal: null, organizationOrdinal: null, organizations: 0, plan: null },
            ],
            accountNames: [{ accountUuid: A, organizationUuid: ORG, email: `a@example.com`, organizationName: HOSTILE }],
            currentAccounts: [`${A}/${ORG}`],
            sessions: [{ ...base.sessions[0], accounts: [`${B}/`] }],
            ...overrides,
        });
    }
    const KEY_A = '0f1e2d3c-4b5a-4968-8776-655443322110/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const ID_A = '0f1e2d3c-4b5a-4968-8776-655443322110';
    const ID_B = '9e8d7c6b-5a49-4837-a625-140f0e0d0c0b';
    const ID_C = '11111111-2222-4333-8444-555555555555';

    test('the Accounts section names each account, says when it was used and where, and which one Claude Code is signed in to', () => {
        const fragments = renderFragments(view({ report: accountsReport() }));
        const body = fragments.body;
        assert.ok(body.includes('<h2>Accounts</h2>'));
        // Before the projects: the larger grouping first.
        assert.ok(body.indexOf('<h2>Accounts</h2>') < body.indexOf('<h2>Projects</h2>'));
        // Claude Code's own label, escaped; the one it never named numbered by first use.
        assert.ok(body.includes(`a@example.com (${HOSTILE_ESCAPED})</button><span class="badge">signed in now</span>`), body);
        assert.ok(body.includes('>Account 2</button>') && body.includes('>Not recorded</button>'));
        // What tells them apart, below each: when it was used and in which projects.
        assert.ok(body.includes('<div class="account-hint">2026-10-01 – 2026-10-09 · one, two</div>'));
        assert.ok(body.includes(`<div class="account-hint">2026-10-03 – 2026-10-04 · ${HOSTILE_ESCAPED}</div>`));
        // The sessions that record none, told apart the same way.
        assert.ok(body.includes('<div class="account-hint">2026-09-01 – 2026-09-30 · old</div>'));
        // Its ids in its details, whole, as the setting keys names by them, each with its Copy, and when it was used: its requests, or its limits where a session made none.
        const details = bandOf(view({ report: accountsReport() }), 'a', KEY_A);
        const id = detailId('a', KEY_A);
        assert.ok(details.includes(`<span class="id">${ID_A}</span><button type="button" class="copy" data-band="${id}" data-detail-action="copy-account" data-copy="${ID_A}" aria-label="Copy account ID">Copy</button>`), details);
        assert.ok(details.includes(`${HOSTILE_ESCAPED} · <span class="id">a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d</span>`), details);
        assert.ok(details.includes(`${wholeTime('2026-10-01 09:00')} to ${wholeTime('2026-10-09 11:00')}, over the whole history`) && details.includes('Claude Code is signed in to it now'), details);
        // The sessions that record none say why, among the reasons the Claude app.
        assert.ok(bandOf(view({ report: accountsReport() }), 'a', 'none').includes('those run from the Claude app, whose Claude Code records none (as of version 2.1.331)'));
        // A button to name each recorded account, by its agent, its id, its row's key and its name; none for the sessions that record none.
        assert.ok(body.includes(`data-action="nameAccount" data-agent="claude-code" data-account="${ID_A}" data-key="${KEY_A}" aria-label="Name a@example.com (${HOSTILE_ESCAPED})"`), body);
        assert.ok(body.includes(`data-action="nameAccount" data-agent="claude-code" data-account="${ID_B}" data-key="${ID_B}/" aria-label="Name Account 2"`));
        assert.strictEqual((body.match(/data-action="nameAccount"/g) ?? []).length, 2);
        // Why some record none: among the reasons, the Claude app, whose Claude Code writes no account record.
        // What an account is, and why some record none, among the reasons the Claude app's, in the Accounts (i).
        assert.ok(fragments.tips.includes('Not recorded, of Claude Code: sessions whose transcripts record no account, as those Claude Code wrote before it recorded accounts, from version 2.1.318 or so, in November 2026, those run from the Claude app,'));
        assert.ok(fragments.tips.includes('and those Claude Code had deleted before this version first read them.'));
        assert.ok(!body.includes('Not recorded, of Claude Code'), 'the note is still under the table');
        // Of one agent's accounts alone, no word of the other's.
        assert.ok(!fragments.tips.includes('A Codex account is'));
        // Sorted as the other tables, by the label as shown.
        assert.ok(body.includes('data-k-label="a@example.com (') && body.includes('data-k-label="Account 2"'));
    });

    test('no account is spoken of until the history has seen one, nor its section once one is chosen', () => {
        const none = renderFragments(view());
        assert.ok(!none.body.includes('<h2>Accounts</h2>') && !none.controls.includes('data-account-filter'));
        assert.ok(!none.body.includes('Account:'), 'a session says an account when there is none to say');
        const chosen = renderFragments(view({ account: KEY_A, report: accountsReport({ account: KEY_A }) }));
        assert.ok(!chosen.body.includes('<h2>Accounts</h2>'));
        assert.ok(chosen.controls.includes(`<option value="${KEY_A}" selected>`));
    });

    test('the account filter offers every account by first use, those with none last, and posts the one chosen', () => {
        const { controls } = renderFragments(view({ report: accountsReport() }));
        const options = [...controls.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map(m => [m[1], m[3], Boolean(m[2])]);
        assert.deepStrictEqual(options, [
            ['all', 'All accounts', true],
            [KEY_A, `a@example.com (${HOSTILE_ESCAPED})`, false],
            [`${ID_B}/`, 'Account 2', false],
            ['none', 'Not recorded', false],
        ]);
        assert.ok(controls.includes('<select class="account-filter" data-account-filter aria-label="Account">'));
        // One the history no longer holds, while it is chosen, is still offered.
        const gone = `${ID_B}/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d`;
        assert.ok(renderFragments(view({ account: gone, report: accountsReport({ account: gone }) })).controls.includes(`<option value="${gone}" selected>`));

        const page = runPage(renderFragments(view({ report: accountsReport() })));
        // Through the list by the arrow keys: only where it settles is sent.
        page.choose(`${ID_B}/`);
        page.choose('none');
        page.choose(KEY_A);
        assert.strictEqual(page.posted.length, 1, 'sent before the choice settled');
        page.elapse();
        page.clickOn({ action: 'nameAccount', account: ID_B });
        // Posted from the page's own context: compared as the editor receives them.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.slice(1))), [
            { type: 'setAccount', account: KEY_A, choice: 1 },
            { type: 'nameAccount', account: ID_B },
        ]);
    });

    test('the account filter is never rebuilt under a choice: brought up to date in place, its value the newest chosen until the host has applied it', () => {
        const first = renderFragments(view({ report: accountsReport() }));
        const options = first.choices?.account?.options ?? [];
        assert.deepStrictEqual(options.map(o => o.value), ['all', KEY_A, `${ID_B}/`, 'none']);
        const select = fakeSelect(options, 'all');
        const coverage = fakeButton({ range: 'coverage' }, false, first.choices?.since);
        const today = fakeButton({ range: 'today' }, false, 'Today');
        const month = fakeButton({ range: '30d' }, true, '30 days');
        const all = fakeButton({ scope: 'all' }, true, 'All projects');
        const region = fakeControls(select, [today, month, coverage, all]);
        const page = runPage(first, { choices: region });
        const as = (account: string, overrides: Partial<PanelView> = {}) => renderFragments(view({ account, report: accountsReport({ account }), ...overrides }));

        // Down the closed list on Windows, a step every 300 ms, the host
        // answering each in 150: A is sent, B chosen, and A's update comes.
        page.choose(KEY_A, select);
        page.elapse();
        page.choose(`${ID_B}/`, select);
        page.message(ORIGIN, as(KEY_A), 1);
        assert.strictEqual(select.value, `${ID_B}/`, "the update for the last choice sent moved the select back under the next");
        page.elapse();
        // A pass's update, made before the host had B: B stays.
        page.message(ORIGIN, as(KEY_A), 1);
        assert.strictEqual(select.value, `${ID_B}/`);
        page.choose('none', select);
        page.elapse();
        assert.deepStrictEqual(
            page.posted.filter(p => p.type === 'setAccount').map(p => [p.account, p.choice]),
            [[KEY_A, 1], [`${ID_B}/`, 2], ['none', 3]],
            'three steps down from every account end on none',
        );
        page.message(ORIGIN, as('none'), 3);
        assert.strictEqual(select.value, 'none');
        // The host applied the last choice and then chose otherwise, as when
        // the account chosen is gone after a Clear: its choice is shown.
        page.message(ORIGIN, as('all'), 3);
        assert.strictEqual(select.value, 'all');
        assert.deepStrictEqual([region.rebuilt, select.replaced], [0, 0], 'the controls were rebuilt for a choice');

        // While the history is read, an account found and the day the
        // history starts moved back: in place, the list once out of use.
        page.focus(select);
        const found = accountsReport({
            // Before the sessions that record none, which are always last.
            accountsSeen: [
                ...accountsReport().accountsSeen.slice(0, 2),
                { key: `${ID_C}/`, owner: { accountUuid: ID_C, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 3, organizationOrdinal: 1, organizations: 1, plan: null },
                ...accountsReport().accountsSeen.slice(2),
            ],
            coverage: { ...accountsReport().coverage, start: Date.UTC(2026, 8, 1) },
        });
        page.message(ORIGIN, renderFragments(view({ report: found, range: 'coverage' })), 3);
        assert.deepStrictEqual([select.replaced, select.options.length], [0, 4], 'the options changed under the focused select');
        assert.deepStrictEqual([coverage.textContent, coverage.getAttribute('aria-pressed'), month.getAttribute('aria-pressed')], [
            renderFragments(view({ report: found })).choices?.since,
            'true',
            'false',
        ]);
        page.focus(null);
        page.elapse();
        assert.deepStrictEqual([select.replaced, select.options.map(o => o.value).at(-2), select.value], [1, `${ID_C}/`, 'all']);
        assert.strictEqual(region.rebuilt, 0);
        // New options while a choice waits to be sent: it stays chosen.
        page.choose(KEY_A, select);
        page.message(ORIGIN, as('all'), 3);
        assert.deepStrictEqual([select.replaced, select.value], [2, KEY_A]);
        page.elapse();
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'setAccount', account: KEY_A, choice: 4 });
        // The filter gone, or back: then, and only then, rebuilt.
        page.message(ORIGIN, renderFragments(view()), 3);
        assert.strictEqual(region.rebuilt, 1);
    });

    test("the account filter puts each agent's accounts under its name as the second agent's come, rebuilds no more than that, and a choice waiting keeps its option", () => {
        const first = renderFragments(view({ report: accountsReport() }));
        const select = fakeSelect(first.choices?.account?.options ?? [], 'all');
        const page = runPage(first, { choices: fakeControls(select, []) });
        const codex = { key: 'codex:user-a/', owner: { accountUuid: 'user-a', organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: 'plus' };
        const both = renderFragments(view({ report: accountsReport({ accountsSeen: [...accountsReport().accountsSeen, codex] }) }));
        page.message(ORIGIN, both, 0);
        const grouped = () => select.options.map(o => [o.value, o.parentElement?.label ?? null]);
        assert.deepStrictEqual(grouped(), [
            ['all', null],
            [KEY_A, 'Claude Code'],
            [`${ID_B}/`, 'Claude Code'],
            ['none', 'Claude Code'],
            ['codex:user-a/', 'Codex'],
        ]);
        // The same again: nothing to rebuild, groups and all.
        const replaced = select.replaced;
        page.message(ORIGIN, both, 0);
        assert.strictEqual(select.replaced, replaced);
        // Codex's chosen, then gone from the next update before it was applied: kept until the host says.
        page.choose('codex:user-a/', select);
        page.message(ORIGIN, first, 0);
        assert.strictEqual(select.value, 'codex:user-a/');
        page.elapse();
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'setAccount', account: 'codex:user-a/', choice: 1 });
    });

    test("the account filter, focused in a window in the background, takes updates; a choice waiting keeps its option; one rebuilt forgets what waited for the old", () => {
        const first = renderFragments(view({ report: accountsReport() }));
        const select = fakeSelect(first.choices?.account?.options ?? [], 'all');
        const region = fakeControls(select, []);
        const page = runPage(first, { choices: region });
        const withC = accountsReport({
            accountsSeen: [
                ...accountsReport().accountsSeen.slice(0, 2),
                { key: `${ID_C}/`, owner: { accountUuid: ID_C, organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 3, organizationOrdinal: 1, organizations: 1, plan: null },
                ...accountsReport().accountsSeen.slice(2),
            ],
        });
        // Left focused, the editor in the background: an update comes in at once.
        page.focus(select);
        page.windowFocused(false);
        page.elapse();
        page.message(ORIGIN, renderFragments(view({ report: withC })), 0);
        assert.deepStrictEqual([select.replaced, select.options.some(o => o.value === `${ID_C}/`)], [1, true]);
        page.windowFocused(true);

        // C chosen; the next update no longer offers it: the select still shows C, and C is what goes.
        page.focus(null);
        page.choose(`${ID_C}/`, select);
        page.message(ORIGIN, first, 0);
        assert.strictEqual(select.value, `${ID_C}/`, 'the filter went blank under a choice');
        page.elapse();
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'setAccount', account: `${ID_C}/`, choice: 1 });

        // An update waits while the filter is in use; the filter goes and comes back rebuilt: the new one never takes what waited.
        page.message(ORIGIN, renderFragments(view({ report: withC })), 1);
        page.focus(select);
        page.message(ORIGIN, first, 1);
        page.message(ORIGIN, renderFragments(view()), 1);
        assert.strictEqual(region.rebuilt, 1);
        const replaced = select.replaced;
        page.focus(null);
        page.elapse();
        assert.strictEqual(select.replaced, replaced, 'what waited for the old filter went into one no longer shown');
    });

    test("an account chosen just before an agent whose sessions have no accounts is not sent; the agent filter that comes or goes is put in or taken out alone, the account filter in use left as it is", () => {
        const two = { agentsSeen: ['claude-code', 'codex'] as UsageReport['agentsSeen'] };
        const first = renderFragments(view({ report: accountsReport(two) }));
        const select = fakeSelect(first.choices?.account?.options ?? [], 'all');
        const region = fakeControls(select, []);
        const page = runPage(first, { choices: region });
        // Chosen, then Codex, whose history holds no account, before the choice has settled: no account filter is left, and no choice sent.
        page.choose(KEY_A, select);
        page.message(ORIGIN, renderFragments(view({ agent: 'codex', report: accountsReport({ ...two, agent: 'codex', accounts: [], accountsSeen: [] }) })), 0);
        page.elapse();
        assert.deepStrictEqual(page.posted.filter(m => m.type === 'setAccount'), []);
        // One agent's history, the account filter in use: the second agent's first session brings the agent
        // filter, put in alone after the range. The select under the pointer is never rebuilt, nor the button
        // a click that leaves it may be on, whose click a rebuild then would swallow.
        const one = renderFragments(view({ report: accountsReport() }));
        const inUse = fakeSelect(one.choices?.account?.options ?? [], 'all');
        const controls = fakeControls(inUse, []);
        const later = runPage(one, { choices: controls });
        later.focus(inUse);
        later.message(ORIGIN, renderFragments(view({ report: accountsReport(two) })), 0);
        assert.deepStrictEqual([controls.rebuilt, controls.agentGroup !== null, controls.agentsShown], [0, true, 1]);
        later.focus(null);
        later.elapse();
        assert.deepStrictEqual([controls.rebuilt, controls.agentsShown], [0, 1]);
        // Back to one agent, after a Clear: taken out alone.
        later.message(ORIGIN, renderFragments(view({ report: accountsReport() })), 0);
        assert.deepStrictEqual([controls.rebuilt, controls.agentGroup, controls.agentsShown], [0, null, 2]);
    });

    test("a session's account is in its details and in Copy; a limit says whose it is once there are two; one account's export says which", () => {
        const both = accountsReport({
            limitWindows: [
                { provider: 'claude-code', account: KEY_A, limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 10), date: '2026-10-09' },
                { provider: 'claude-code', account: `${ID_B}/`, limitType: 'five_hour', resetsAt: null, hits: 2, firstTs: Date.UTC(2026, 9, 9, 11), date: '2026-10-09' },
            ],
        });
        const fragments = renderFragments(view({ report: both }));
        assert.ok(bandOf(view({ report: both }), 's', `claude-code\u0000${both.sessions[0].sessionId}`).includes(`<dt>Account</dt><dd>Account 2 from ${wholeTime('2026-10-09 10:00')}</dd>`), 'the session');
        assert.ok(fragments.body.includes('<li><span>Account 2: five hour limit, 2 requests refused from'));
        assert.ok(fragments.body.includes(`<li><span>a@example.com (${HOSTILE_ESCAPED}): five hour limit, 1 request refused`));
        assert.ok(fragments.tips.includes('Each for its whole account, whichever project hit them'));
        assert.deepStrictEqual([fragments.copy.header.at(-1), fragments.copy.rows[0]?.at(-1)], ['account', 'Account 2']);
        assert.ok(fragments.copy.notes.some(n => n.startsWith("account is the account a session's requests were made with")));
        // A session resumed under another account names both, the first used first.
        const twice = accountsReport({ sessions: [{ ...both.sessions[0], accounts: [KEY_A, `${ID_B}/`], accountsSince: [Date.UTC(2026, 9, 9, 10), Date.UTC(2026, 9, 9, 11)] }] });
        const resumed = renderFragments(view({ report: twice }));
        assert.ok(
            bandOf(view({ report: twice }), 's', `claude-code\u0000${both.sessions[0].sessionId}`).includes(
                `<dt>Accounts</dt><dd>a@example.com (${HOSTILE_ESCAPED}) from ${wholeTime('2026-10-09 10:00')}, then Account 2 from ${wholeTime('2026-10-09 11:00')}</dd>`,
            ),
            'the session resumed',
        );
        const copied = resumed.copy.rows[0]?.at(-1) ?? '';
        assert.ok(copied.startsWith('a@example.com (') && copied.endsWith('; Account 2'), copied);
        // One account alone hit any, with others on the page: still whose.
        const one = renderFragments(view({ report: accountsReport({ limitWindows: [both.limitWindows[1]] }) }));
        assert.ok(one.body.includes('<li><span>Account 2: five hour limit') && one.tips.includes('Each for its whole account'));
        // One account chosen, or a history of one: no need to say whose.
        const chosen = renderFragments(view({ account: `${ID_B}/`, report: accountsReport({ account: `${ID_B}/`, limitWindows: [both.limitWindows[1]] }) }));
        assert.ok(chosen.body.includes('<li><span>five hour limit') && chosen.tips.includes('For the whole account, whichever project'));
        const alone = accountsReport({ limitWindows: [both.limitWindows[1]] });
        const single = renderFragments(view({ report: { ...alone, accountsSeen: alone.accountsSeen.slice(1, 2) } }));
        assert.ok(single.body.includes('<li><span>five hour limit'));

        const filtered = renderFragments(view({ account: `${ID_B}/`, report: accountsReport({ account: `${ID_B}/` }) }));
        assert.ok(filtered.csv.notes.some(n => n.startsWith('range: ') && n.endsWith(', Claude Code account Account 2')), filtered.csv.notes.join('|'));
        const empty = renderFragments(view({ account: `${ID_B}/`, report: accountsReport({ account: `${ID_B}/`, totals: emptyTotals() }) }));
        assert.ok(empty.body.includes('No request made with Account 2 falls in this range.'), empty.body);
        const unrecorded = renderFragments(view({ account: 'none', report: accountsReport({ account: 'none', totals: emptyTotals() }) }));
        assert.ok(unrecorded.body.includes('No request of a session that records no account falls in this range.'), unrecorded.body);
        assert.ok(unrecorded.csv.notes.some(n => n.endsWith(', the Claude Code sessions that record no account')), unrecorded.csv.notes.join('|'));
        // An organization's name is its admin's: a comma in it never starts a cell of the CSV's notes.
        const named = accountsReport({
            account: KEY_A,
            accountNames: [{ accountUuid: ID_A, organizationUuid: KEY_A.split('/')[1], email: 'me@client.example', organizationName: 'x,=HYPERLINK("https://evil.example/x"' }],
        });
        const page = runPage(renderFragments(view({ account: KEY_A, report: named })));
        const range = page.click('export').split('\n').find(l => l.startsWith('# range: ')) ?? '';
        assert.ok(range.includes('me@client.example (x =HYPERLINK('), range);
        // Read with commas or with semicolons, as a spreadsheet is set to: no cell starts a formula.
        for (const separator of [',', ';']) {
            assert.deepStrictEqual(range.split(separator).filter(cell => /^\s*[=+\-@]/.test(cell)), [], `${separator} ${range}`);
        }
        const semicolon = runPage(
            renderFragments(view({ account: KEY_A, report: accountsReport({ ...named, accountNames: [{ ...named.accountNames[0], organizationName: 'x;=1+1' }] }) })),
        );
        const line = semicolon.click('export').split('\n').find(l => l.startsWith('# range: ')) ?? '';
        assert.ok(line.endsWith('(x =1+1)') && !line.includes(';'), line);
    });

    test('an export names the account the page showed by its key, and the agent the page chose', () => {
        const page = runPage(renderFragments(view({ account: KEY_A, report: accountsReport({ account: KEY_A }) })));
        page.click('export');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))).choice, { range: '7d', scope: 'all', agent: 'all', account: KEY_A });
    });

    test("each (i) sits beside what it explains, its words in one tip a term, outside every region an update writes", () => {
        const windows = [{ provider: 'claude-code' as const, account: 'none', limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 10), date: '2026-10-09' }];
        const fragments = renderFragments(view({ report: accountsLikeReport({ sessions: manySessions(23), limitWindows: windows }) }));
        const info = (key: string, about: string) => `<button type="button" class="info" data-info="${key}" aria-label="About ${about}" aria-describedby="tip-${key}">`;
        assert.ok(fragments.body.includes(`tokens processed${info('processed', 'tokens processed')}`), fragments.body);
        assert.ok(fragments.body.includes(`<div class="head-title"><h2>Usage limits reached</h2>${info('limits', 'Usage limits reached')}`));
        assert.ok(fragments.body.includes(`<div class="head-title"><h2>Accounts</h2>${info('accounts', 'Accounts')}`));
        // Active's, after its sort button, on each of the three pages, one tip for them all.
        const active = `<th class="num" data-gone="37.5" aria-label="Active" aria-sort="none"><span class="th-in"><button type="button" data-sort-key="active">Active</button>${info('active', 'Active')}`;
        assert.strictEqual(fragments.body.split(active).length - 1, 3);
        for (const key of ['processed', 'limits', 'accounts', 'active', 'not-recorded']) {
            assert.strictEqual(fragments.tips.split(`id="tip-${key}"`).length - 1, 1, key);
            assert.ok(!fragments.body.includes(`id="tip-${key}"`), `${key}'s tip in a region an update writes`);
        }
        // The account filter's: shown while an agent's sessions that record none are chosen, saying that agent's why.
        assert.ok(fragments.controls.includes(`<span class="select-info" hidden>${info('not-recorded', 'Not recorded')}`));
        const unrecorded = renderFragments(view({ account: 'codex:none', report: accountsLikeReport({ account: 'codex:none' }) }));
        assert.ok(unrecorded.controls.includes(`<span class="select-info">${info('not-recorded', 'Not recorded')}`), unrecorded.controls);
        assert.ok(unrecorded.tips.includes('Not recorded, of Codex: threads that record no account'));
        // The tips after the page's regions; none before the page has data, or with no data to show.
        const html = renderUsagePage('n0nce', "default-src 'none'", fragments);
        assert.ok(/<div id="diagnostics-slot">[\s\S]*<\/div>\s*<div id="tips-slot"><div class="tip" id="tip-processed" role="tooltip" popover="manual">/.test(html));
        // A header's (i), wrapped under its sort button in a narrow column, as far from it as beside it: a row gap, not 0.
        assert.match(html, /\n\.th-in \{[^}]*\bgap: 4px;/);
        assert.strictEqual(renderFragments(view({ status: 'off', report: undefined })).tips, '');
    });

    test("another agent's limit, of no account, names none, and makes no page of one account say whose", () => {
        const claude = { provider: 'claude-code' as const, account: `${ID_B}/`, limitType: 'five_hour', resetsAt: null, hits: 2, firstTs: Date.UTC(2026, 9, 9, 11), date: '2026-10-09' };
        const codex = { provider: 'codex' as const, account: null, limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 11, 30), date: '2026-10-09' };
        const both = accountsReport({ limitWindows: [claude, codex] });
        // One account seen: neither line says whose.
        const alone = renderFragments(view({ report: { ...both, accountsSeen: both.accountsSeen.slice(1, 2) } }));
        const single = alone.body;
        assert.ok(single.includes('<li><span>five hour limit, 2 requests refused') && alone.tips.includes('For the whole account, whichever project'), single);
        // Two seen: Claude Code's says whose; Codex's names no account, not even as one not recorded.
        const two = renderFragments(view({ report: both })).body;
        assert.ok(two.includes('<li><span>Account 2: five hour limit, 2 requests refused'), two);
        assert.ok(two.includes('<li><span>five hour limit, 1 request refused'), two);
    });

    test('a time zone may wrap after its slashes, in Diagnostics and under By day: a browser wraps none of its name by itself', () => {
        const fragments = renderFragments(view({ zone: 'America/North_Dakota/New_Salem' }));
        assert.ok(fragments.diagnostics.includes('<dt>Time zone</dt><dd>America/<wbr>North_Dakota/<wbr>New_Salem</dd>'), fragments.diagnostics);
        assert.ok(fragments.body.includes('<p class="note">Days in America/<wbr>North_Dakota/<wbr>New_Salem.'), fragments.body);
        // Escaped as any text the page did not write.
        assert.ok(renderFragments(view({ zone: 'A/<b>' })).diagnostics.includes('<dd>A/<wbr>&lt;b&gt;</dd>'));
    });

    test('the diagnostics say which configuration file names the accounts, or that none does', () => {
        const named = renderFragments(view()).diagnostics;
        assert.ok(named.includes(`<dt>Account names</dt><dd>from <span class="path">~/.claude${HOSTILE_ESCAPED}.json</span></dd>`), named);
        const none = renderFragments(view({ accountFiles: [] })).diagnostics;
        assert.ok(none.includes('<dt>Account names</dt><dd>no Claude Code configuration file found</dd>'));
    });

    test("focus on the account filter, or on an account's Name…, returns to it after an update; a pass rewrites only the status line", () => {
        const page = livePage(renderFragments(view({ report: accountsReport() })), []);
        page.document.activeElement = { matches: (s: string) => s === 'select[data-account-filter]', getAttribute: () => null };
        page.update(renderFragments(view({ report: accountsReport(), zone: 'UTC' })), []);
        assert.deepStrictEqual(page.focused, ['select[data-account-filter]']);
        // Two organizations of one account share its id: the row's key finds the right button.
        page.document.activeElement = {
            matches: (s: string) => s === 'button',
            closest: () => null,
            getAttribute: (name: string) => ({ 'data-action': 'nameAccount', 'data-account': ID_B, 'data-key': `${ID_B}/` })[name] ?? null,
        };
        page.update(renderFragments(view({ report: accountsReport() })), []);
        assert.deepStrictEqual(page.focused.at(-1), `button[data-action="nameAccount"][data-key="${ID_B}/"]`);
        // A pass that reads, and ends: the status line is rewritten, the choices are left as they are.
        page.written.length = 0;
        page.update(renderFragments(view({ report: accountsReport(), reading: { by: 'this window', files: 3 } })), []);
        page.update(renderFragments(view({ report: accountsReport(), refreshedAt: Date.UTC(2026, 9, 9, 13) })), []);
        assert.ok(page.written.includes('status') && !page.written.includes('choices'), page.written.join(','));
    });

    test('accounts past the caps are counted: the list says how many, the filter how many more', () => {
        const { body, controls } = renderFragments(view({ report: accountsReport({ omitted: { ...report().omitted, accounts: 3, accountsSeen: 1_204 } }) }));
        assert.ok(body.includes('…and 3 smaller accounts, counted in the totals but not listed.'));
        assert.ok(controls.includes('<option value="" disabled>…and 1,204 more, with fewer sessions</option>'));
    });

    test('names you give stand in place of the email, and say what Claude Code calls the account on hover', () => {
        const named = view({ report: accountsReport(), givenNames: { [ID_A]: 'Work', [ID_B]: '<b>Old</b>' } });
        const { body, controls } = renderFragments(named);
        assert.ok(body.includes(`>Work (${HOSTILE_ESCAPED})</button>`));
        assert.ok(bandOf(named, 'a', KEY_A).includes(`<dt>Claude Code calls it</dt><dd>a@example.com (${HOSTILE_ESCAPED})</dd>`));
        assert.ok(body.includes('>&lt;b&gt;Old&lt;/b&gt;</button>') && !body.includes('<b>Old</b>'));
        assert.ok(body.includes(`data-account="${ID_A}" data-key="${KEY_A}" aria-label="Rename Work (${HOSTILE_ESCAPED})" title="Rename this account in this panel">Rename…</button>`));
        assert.ok(controls.includes('>&lt;b&gt;Old&lt;/b&gt;</option>'));
    });

    test("a session's active time is shown, sorts as a number, is explained, and is copied", () => {
        const s = report().sessions[0];
        const quick = { ...s, sessionId: 'quick', activeMs: 20_000 };
        const long = { ...s, sessionId: 'long', activeMs: (2 * 60 + 5) * 60_000 + 20_000 };
        const fragments = renderFragments(view({ report: report({ sessions: [quick, long] }) }));
        const body = fragments.body;
        assert.ok(body.includes('<button type="button" data-sort-key="active">Active</button>'));
        assert.ok(body.includes('data-k-active="20000"') && body.includes('data-k-active="7520000"'));
        // Under a minute is said so, never 0 min.
        assert.ok(body.includes('<td class="num" data-gone="37.5">&lt; 1 min</td>') && !body.includes('>0 min<'));
        assert.ok(body.includes('<td class="num" data-gone="37.5">2 h 5 min</td>'));
        // Its first and last request in the range, in its details.
        assert.ok(
            bandOf(view({ report: report({ sessions: [quick, long] }) }), 's', 'claude-code\u0000long').includes(
                // With Active's (i): the column's, which a narrow panel gives up, and its own words with it; its band's, found there again after an update.
                `<dt>Requests</dt><dd>3 ${wholeWords('in 7 days')}, ${wholeTime('2026-10-09 10:00')} to ${wholeTime('2026-10-09 11:00')} · active <span class="unbroken">2 h 5 min</span><button type="button" class="info" data-info="active" data-band="${detailId('s', 'claude-code\u0000long')}" aria-label="About Active" aria-describedby="tip-active">`,
            ),
        );
        assert.ok(fragments.tips.includes("<b>Active</b> is a session's time between requests in this range, its subagents' included, leaving out every pause of over 15 minutes"));
        assert.ok(!/>Span</.test(body) && !body.includes('first request to its last'));
        const active = fragments.copy.header.indexOf('active_minutes');
        assert.ok(active > 0);
        assert.deepStrictEqual(fragments.copy.rows.map(r => r[active]), ['0', '125']);
        assert.ok(fragments.copy.notes.some(n => n.startsWith('active_minutes is the time between')));
    });
});

suite("usage page, the reader's place", () => {
    /** A section's heading where the window shows it, `top` from the window's top. */
    const heading = (anchor: string, top: number) => ({
        top,
        getBoundingClientRect() {
            return { top: this.top, bottom: this.top + 20 };
        },
        closest: (selector: string) => (selector === '[data-anchor]' ? { dataset: { anchor } } : null),
        matches: (selector: string) => selector === 'h2',
    });

    test('an update that grows the page above the reader keeps them where they were: the browser loses the place to a region written anew', () => {
        // Once the body is written anew with a banner above, the headings below it are 60 lower.
        const ref = { written: [] as string[] };
        const before = heading('sessions', 100);
        const after = heading('sessions', 160);
        const sessions = () => (ref.written.includes('body') ? after : before);
        const page = livePage(
            renderFragments(view()),
            [],
            [],
            {},
            selector => (selector === '[data-anchor="sessions"] h2' ? sessions() : null),
            undefined,
            () => [heading('days', -400), sessions()],
        );
        ref.written = page.written;
        // Scrolled down the page, as a heading 400 px above the window says.
        page.window.scrollY = 900;
        page.update(renderFragments(view({ reading: { by: 'this window' } })), []);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.window.scrolledBy)), [[0, 60]]);
        // And where it is, kept: the first heading at the window's top or below it.
        page.scroll(10);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.kept()?.anchor)), { sel: '[data-anchor="sessions"] h2', top: 160 });
    });

    test("at the page's top, the first data written in, above the placeholder that was there, is what the reader sees: no place is held there, as the browser holds none", () => {
        const ref = { written: [] as string[] };
        // Diagnostics' heading, the only place a page with no data yet has, pushed down by the report written above it.
        const summary = {
            getBoundingClientRect: () => ({ top: ref.written.includes('body') ? 1400 : 120, bottom: (ref.written.includes('body') ? 1400 : 120) + 20 }),
            closest: () => null,
            matches: (selector: string) => selector === '#diagnostics > summary',
        };
        const page = livePage(renderFragments(view({ report: undefined })), [], [], {}, selector => (selector === '#diagnostics > summary' ? summary : null), undefined, () => [summary]);
        ref.written = page.written;
        page.update(renderFragments(view()), []);
        assert.deepStrictEqual([page.window.scrolledBy, page.window.scrolledTo], [[], []]);
        // Nor is one kept for when the page comes back.
        page.scroll(0);
        assert.strictEqual(page.kept()?.anchor, null);
    });

    test("a row the window's top edge cuts is still where the reader is: one clicked there opens beneath itself, not above the window", () => {
        const row = {
            getBoundingClientRect: () => ({ top: -8, bottom: 14 }),
            closest: () => null,
            matches: (selector: string) => selector === 'button.twist',
            dataset: { detail: 'dp0123456789ab' },
        };
        const page = livePage(renderFragments(view()), [], [], {}, undefined, undefined, () => [heading('days', -400), row, heading('sessions', 100)]);
        page.scroll(300);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.kept()?.anchor)), { sel: 'button[data-detail="dp0123456789ab"]', top: -8 });
    });

    test('a page brought back goes back to what it was at, though what is above it changed; to its scroll where that is gone, or no place this page names', () => {
        const sessions = heading('sessions', 300);
        const at = (saved: unknown, found: unknown) => livePage(renderFragments(view()), [], [], {}, () => found, saved, () => [sessions]).window;
        const back = at({ anchor: { sel: '[data-anchor="sessions"] h2', top: 40 }, scrollY: 640 }, sessions);
        assert.deepStrictEqual([JSON.parse(JSON.stringify(back.scrolledBy)), back.scrolledTo], [[[0, 260]], []]);
        const gone = at({ anchor: { sel: '[data-anchor="sessions"] h2', top: 40 }, scrollY: 640 }, null);
        assert.deepStrictEqual([gone.scrolledBy, gone.scrolledTo], [[], [640]]);
        for (const sel of ['body', '[data-anchor="x"] h2, img', 'button[data-detail="ds<script>"]']) {
            const other = at({ anchor: { sel, top: 40 }, scrollY: 640 }, sessions);
            assert.deepStrictEqual([other.scrolledBy, other.scrolledTo], [[], [640]], sel);
        }
    });
});

suite('usage page, the details a row opens to', () => {
    const sessionId = (provider: 'claude-code' | 'codex', id: string) => detailId('s', `${provider}\u0000${id}`);

    test("a row's id is its kind and key, hashed: stable, apart for two agents' sessions of one id, and only what the page may send back", () => {
        assert.strictEqual(sessionId('claude-code', 'x'), sessionId('claude-code', 'x'));
        assert.notStrictEqual(sessionId('claude-code', 'x'), sessionId('codex', 'x'));
        assert.notStrictEqual(detailId('p', 'x'), detailId('a', 'x'));
        for (const id of [sessionId('claude-code', HOSTILE), detailId('a', 'none'), detailId('p', `root:/repo/${HOSTILE}`)]) {
            assert.ok(DETAIL_ID.test(id), id);
        }
        // No path, id or label goes into the page's attributes.
        const body = renderFragments(view()).body;
        assert.ok(!/data-detail="[^"]*(img|repo|onerror)/.test(body));
    });

    test("each row's button opens its details: a session's start, a project's name, an account's label; a screen reader hears which session", () => {
        const fragments = renderFragments(view({ report: report(), account: 'all' }));
        const id = sessionId('claude-code', HOSTILE);
        // Named whole, its start first as the reader sees it: a hidden part of its text would put a space before its comma.
        assert.ok(
            fragments.body.includes(
                `<th scope="row" class="opener" data-wraps="30"><button type="button" class="twist" data-detail="${id}" aria-label="2026-10-09 10:00, ${HOSTILE_ESCAPED}" aria-expanded="false"><span class="unbroken">2026-10-09</span> <span class="unbroken">10:00</span></button></th>`,
            ),
            fragments.body,
        );
        assert.ok(!fragments.body.includes('sr-only'), 'a hidden part of a name');
        assert.ok(fragments.body.includes(`<th scope="row" class="opener label"><button type="button" class="twist" data-detail="${detailId('p', `root:/repo/${HOSTILE}`)}" aria-expanded="false">`));
        // Each list that opens has its Collapse All, hidden until two rows are open.
        assert.ok(fragments.body.includes('<button type="button" class="collapse-all" data-collapse="sessions" hidden>Collapse All</button>'));
        assert.ok(fragments.body.includes('<table class="page opens"'));
        // The headers sort; the rows' headers are no column's.
        assert.ok(!/<th scope="row"[^>]*aria-sort/.test(fragments.body));
    });

    test('a folder the panel would not copy, one with a tab in its name, gets no Copy, rather than one that says Copied and copies nothing', () => {
        const base = report().sessions[0];
        const tabbed = { ...base, sessionId: 'tabbed', project: { kind: 'root' as const, path: '/work/client\tdemo' } };
        const id = detailId('s', `${tabbed.provider}\u0000tabbed`);
        const band = renderDetails({ ...view({ report: report({ sessions: [tabbed] }) }), open: [id] })[id] ?? '';
        assert.ok(band.includes('<span class="path">/work/client\tdemo</span>'), band);
        assert.ok(!band.includes('data-detail-action="copy-path"'), band);
        assert.ok(band.includes('data-detail-action="copy-session"'), band);
    });

    test('details come for the rows open alone, those the report holds: an id no row has is passed over', () => {
        const id = sessionId('claude-code', HOSTILE);
        assert.deepStrictEqual(Object.keys(renderFragments(view()).details), []);
        assert.deepStrictEqual(Object.keys(renderFragments(view({ open: [id, detailId('s', 'gone')] })).details), [id]);
        assert.deepStrictEqual(renderDetails({ ...view(), report: undefined, open: [id] }), {});
    });

    test("a session's details: its id and folder whole, each with its Copy, its requests and accounts, what it processed and its models; every record's text escaped", () => {
        const v = view({ report: accountsLikeReport() });
        const id = sessionId('claude-code', HOSTILE);
        const band = renderDetails({ ...v, open: [id] })[id] ?? '';
        assert.ok(band.startsWith(`<div class="band" role="group" aria-label="Session 2026-10-09 10:00, ${HOSTILE_ESCAPED}: details">`), band);
        assert.ok(band.includes(`<dt>Session</dt><dd>Claude Code · <span class="id">${HOSTILE_ESCAPED}</span><button type="button" class="copy" data-band="${id}" data-detail-action="copy-session" data-copy="${HOSTILE_ESCAPED}" aria-label="Copy session ID">Copy</button></dd>`), band);
        assert.ok(band.includes(`<dt>Folder</dt><dd><span class="path">/repo/${HOSTILE_ESCAPED}</span><button type="button" class="copy" data-band="${id}" data-detail-action="copy-path"`), band);
        assert.ok(band.includes(`<h3>${wholeWords('Processed in 7 days')}</h3>`) && band.includes('<h3><span class="unbroken">Models</span></h3>') && band.includes(`<h3>${wholeWords('Compactions in 7 days')}</h3>`), band);
        // Its compaction's trigger is a record's text too.
        assert.ok(band.includes(`· ${HOSTILE_ESCAPED}</span><span class="reason">160,000 → 12,000</span>`), band);
        assert.ok(!band.includes('<img') && !band.includes('onerror=alert(1)>'));
        // While the history is read, its figures are lower bounds, as the page's are.
        const reading = renderDetails({ ...v, reading: { by: 'this window' }, open: [id] })[id] ?? '';
        assert.ok(reading.includes(`<dt>Requests</dt><dd>≥3 ${wholeWords('in 7 days')}`) && reading.includes(`<dt>Processed</dt><dd>≥1,278 ${wholeWords('in 7 days')}</dd>`), reading);
    });

    test("an account's details offer Show Only where the page offers the account filter, whose choice it makes, and nowhere else", () => {
        const id = detailId('a', KEY_LIKE);
        const shown = renderDetails({ ...view({ report: accountsLikeReport() }), open: [id] })[id] ?? '';
        assert.ok(shown.includes(`<button type="button" class="show-only" data-band="${id}" data-detail-action="show-only" data-key="${KEY_LIKE}">Show Only This Account</button>`), shown);
        const none = detailId('a', 'none');
        assert.ok((renderDetails({ ...view({ report: accountsLikeReport() }), open: [none] })[none] ?? '').includes('>Show Only These Sessions</button>'));
        // One account alone in the history: no filter, so no Show Only.
        const alone = accountsLikeReport({ accountsSeen: accountsLikeReport().accountsSeen.slice(0, 1) });
        assert.ok(!(renderDetails({ ...view({ report: alone }), open: [id] })[id] ?? '').includes('show-only'));
    });

    test("a project's details: its agents where two worked in it, its accounts, and its largest sessions, those listed", () => {
        const base = report();
        const project = {
            ...base.projects[0],
            sessions: 7,
            agents: [
                { provider: 'codex' as const, processed: 900 },
                { provider: 'claude-code' as const, processed: 378 },
            ],
            accounts: [{ key: 'none', processed: 1_278 }],
            moreAccounts: 0,
        };
        const sessions = Array.from({ length: 6 }, (_, i) => ({ ...base.sessions[0], sessionId: `s${i}`, projectKey: project.projectKey }));
        const v = view({ report: report({ projects: [project], sessions, agentsSeen: ['claude-code', 'codex'], accountsSeen: accountsLikeReport().accountsSeen }) });
        const id = detailId('p', project.projectKey);
        const band = renderDetails({ ...v, open: [id] })[id] ?? '';
        assert.ok(band.includes('<dt>Agents</dt><dd>Codex 900 70% · Claude Code 378 29%</dd>'), band);
        assert.ok(band.includes('<dt>Account</dt><dd>Not recorded 1.3K</dd>'), band);
        // Five of its seven, the largest; two more, which Sessions lists.
        assert.strictEqual((band.match(/<li>/g) ?? []).length, 5);
        assert.ok(band.includes('…and 2 more in Sessions.'), band);
        // One agent alone in it: none to share it with.
        const alone = { ...project, agents: [{ provider: 'codex' as const, processed: 1_278 }] };
        const one = renderDetails({ ...view({ report: report({ projects: [alone], sessions }) }), open: [id] })[id] ?? '';
        assert.ok(one.includes('<dt>Folder</dt>') && !one.includes('<dt>Agents</dt>'), one);
    });

    test("each column a narrow panel's list gives up is in its row's details: what each row processed, a project's sessions and share, an account's agent, requests, sessions and share", () => {
        // A project's sessions beside its requests, what it processed as its Processed column writes it, and its share of the total as its Share column does.
        const small = { ...report().projects[0], sessions: 7, totals: totals(10) };
        const project = bandOf(view({ report: report({ projects: [small] }) }), 'p', small.projectKey);
        const span = `${wholeTime('2026-10-09 10:00')} to ${wholeTime('2026-10-09 11:00')}`;
        assert.ok(
            project.includes(`<dt>Requests</dt><dd>3 ${wholeWords('in 7 days')}, ${span} · 7 sessions</dd><dt>Processed</dt><dd>10 ${wholeWords('in 7 days')}</dd><dt>Share</dt><dd>0.7% of the total processed ${wholeWords('in 7 days')}</dd>`),
            project,
        );
        // An account's, the same.
        const account = bandOf(view({ report: accountsLikeReport() }), 'a', 'none');
        assert.ok(
            account.includes(`<dt>Requests</dt><dd>3 ${wholeWords('in 7 days')}, ${span} · 1 session</dd><dt>Processed</dt><dd>10 ${wholeWords('in 7 days')}</dd><dt>Share</dt><dd>0.7% of the total processed ${wholeWords('in 7 days')}</dd>`),
            account,
        );
        // A session's beside its requests, a lower bound marked as its column marks one.
        const partial = { ...report().sessions[0], totals: totals(98_765, true) };
        const session = bandOf(view({ report: report({ sessions: [partial] }) }), 's', `${partial.provider}\u0000${partial.sessionId}`);
        assert.ok(session.includes(`<dt>Processed</dt><dd>≥98,765 ${wholeWords('in 7 days')}</dd>`), session);
        // Since a day: that day whole, in a fact or a heading, as a time is.
        const since = bandOf(view({ range: 'coverage', report: report({ range: 'coverage', from: '2026-10-07', projects: [small] }) }), 'p', small.projectKey);
        for (const whole of [`3 ${wholeWords('since 2026-10-07')},`, `<dd>10 ${wholeWords('since 2026-10-07')}</dd>`, `processed ${wholeWords('since 2026-10-07')}</dd>`, `<h3>${wholeWords('Processed since 2026-10-07')}</h3>`]) {
            assert.ok(since.includes(whole), whole);
        }
        assert.ok(!since.includes('since 2026'), 'a day a line may end within');
        // One agent's accounts listed: no Agent column, and no Agent in their details.
        assert.ok(!account.includes('<dt>Agent</dt>'), account);
        // Two agents': whose each is, first, as its Agent column says.
        const codexNone = { key: 'codex:none', provider: 'codex' as const, owner: null, sessions: 2, totals: totals(10), models: [], projects: [], projectTotals: [] };
        const both = view({ report: accountsLikeReport({ accounts: [...accountsLikeReport().accounts, codexNone] }) });
        assert.ok(bandOf(both, 'a', 'codex:none').includes('<dl class="facts"><dt>Agent</dt><dd>Codex</dd><dt>Why no account</dt>'), bandOf(both, 'a', 'codex:none'));
        assert.ok(bandOf(both, 'a', KEY_LIKE).includes('<dl class="facts"><dt>Agent</dt><dd>Claude Code</dd><dt>Account</dt>'), bandOf(both, 'a', KEY_LIKE));
        // A total of nothing has no share, as the column writes none.
        const nothing = report({ totals: totals(0), projects: [{ ...small, totals: totals(0) }] });
        assert.ok(!bandOf(view({ report: nothing }), 'p', small.projectKey).includes('<dt>Share</dt>'));
    });

    test("Codex's threads that record none say why, in their own words, with no id and no Name…", () => {
        const owner = null;
        const row = { key: 'codex:none', provider: 'codex' as const, owner, sessions: 2, totals: totals(10), models: [], projects: [], projectTotals: [] };
        const seen = { key: 'codex:none', owner, sessions: 2, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null };
        const id = detailId('a', 'codex:none');
        const band = renderDetails({ ...view({ report: report({ accounts: [row], accountsSeen: [seen] }) }), open: [id] })[id] ?? '';
        assert.ok(band.includes('<dt>Why no account</dt><dd>Threads that record no account, as those Codex created before version 0.157'), band);
        assert.ok(!band.includes('class="id"') && !band.includes('nameAccount'));
    });
});

suite('usage page, rows that open', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `s${String(i).padStart(2, '0')}`, processed: String(100 - i) }));
    const strip = (n = 3) => fakeStrip('sessions', 'processed', ['label', 'processed'], rows(n), 10, true);
    // Made in the page's own realm: read as the host reads them, as JSON.
    const opened = (page: ReturnType<typeof livePage>) =>
        JSON.parse(JSON.stringify(page.posted.filter(m => m.type === 'details').map(m => (m as unknown as { open: string[] }).open))) as string[][];
    const bandAfter = (list: FakeStrip, label: string) => {
        const shown = list.shown();
        const next = shown[shown.indexOf(label) + 1];
        return next?.startsWith('band-') ? next : null;
    };

    test("a row opens beneath itself, with what the host rendered or a placeholder until it comes, and closes again; its button says which", () => {
        const list = strip();
        const [zero, one] = list.twists();
        const fragments = { ...renderFragments(view()), details: { [zero.dataset.detail]: '<div class="band">zero</div>' } };
        const page = livePage(fragments, [list]);
        page.click(zero);
        assert.deepStrictEqual(bandAfter(list, 's00'), `band-${zero.dataset.detail}`);
        const band = page.document.getElementById(`band-${zero.dataset.detail}`) as FakeBand;
        assert.deepStrictEqual([band.cells[0].innerHTML, band.cells[0].colSpan], ['<div class="band">zero</div>', 2]);
        assert.deepStrictEqual([zero.attributes['aria-expanded'], zero.attributes['aria-controls']], ['true', `band-${zero.dataset.detail}`]);
        // One the host has not rendered yet: a placeholder, filled once its details come.
        page.click(one);
        const placeholder = page.document.getElementById(`band-${one.dataset.detail}`) as FakeBand;
        assert.ok(placeholder.cells[0].innerHTML.includes('aria-busy="true"'));
        page.details_({ [one.dataset.detail]: '<div class="band">one</div>' });
        assert.strictEqual(placeholder.cells[0].innerHTML, '<div class="band">one</div>');
        // Closed: taken out, and said so.
        page.click(zero);
        assert.deepStrictEqual([bandAfter(list, 's00'), zero.attributes['aria-expanded'], zero.attributes['aria-controls']], [null, 'false', undefined]);
        assert.deepStrictEqual(opened(page), [[zero.dataset.detail], [zero.dataset.detail, one.dataset.detail], [one.dataset.detail]]);
        // And kept, for when the page comes back.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.kept()?.opened)), [one.dataset.detail]);
    });

    /**
     * A page laid out as a browser lays it out: its own height, the floor
     * after it, and the window's scroll, which a read of the layout pulls back
     * to the document's end, and scrollBy moves no further than it.
     */
    const laidOut = (own: () => number) => {
        let height = 0;
        let win: { scrollY: number; innerHeight: number } | null = null;
        const read = (window?: { scrollY: number; innerHeight: number }) => {
            win = window ?? win;
            if (win) {
                win.scrollY = Math.min(win.scrollY, Math.max(0, own() + height - win.innerHeight));
            }
        };
        const floor = {
            style: {
                set height(value: string) {
                    height = parseFloat(value);
                },
            },
            get offsetHeight() {
                return height;
            },
            getBoundingClientRect: () => {
                read();
                return { height };
            },
        };
        return {
            floor: () => height,
            more: { byId: (id: string) => (id === 'floor' ? floor : undefined), height: () => own() + height, read },
            /** The page's window, scrolled as a browser scrolls it. */
            attach(page: ReturnType<typeof livePage>) {
                win = page.window;
                page.window.scrollBy = (...by: unknown[]) => {
                    page.window.scrollY += by[1] as number;
                    read();
                    page.window.scrolledBy.push(by);
                };
            },
        };
    };

    test("a page turned, its rows' details hidden with it, or a row closed, never pulls the window up at the page's end: a floor makes up what goes from below the window's foot, and gives it up as the window no longer reaches it", () => {
        const list = strip(12);
        const pager = fakePager('sessions');
        const [zero] = list.twists();
        // The page's own height: 3000 px with its first page in view and a row of it open, 2600 without: an inert page's details are hidden.
        const layout = laidOut(() => (list.reachable()[0] === 0 && bandAfter(list, 's00') ? 3000 : 2600));
        const page = livePage({ ...renderFragments(view()), details: { [zero.dataset.detail]: '<div class="band">zero</div>' } }, [list], [pager], { vscodeReduced: true }, undefined, undefined, undefined, layout.more);
        layout.attach(page);
        page.click(zero);
        // At the page's top nothing pulls the window up: no floor, though the next page is shorter than the window's foot was.
        page.click(pager.button('next'));
        page.click(pager.button('previous'));
        assert.deepStrictEqual([page.window.scrollY, layout.floor()], [0, 0]);
        // The window at the page's end, its foot at 3000: the next page, 400 px shorter, is made up to it, and the window stays.
        page.window.scrollY = 2200;
        page.click(pager.button('next'));
        assert.deepStrictEqual([list.reachable(), page.window.scrollY, layout.floor()], [[1], 2200, 400]);
        // Scrolled back up, the floor gives up what the window leaves; far enough, all of it.
        page.scroll(2100);
        assert.strictEqual(layout.floor(), 300);
        page.scroll(1000);
        assert.strictEqual(layout.floor(), 0);
        // A row closed at the page's end: the same.
        page.click(pager.button('previous'));
        page.window.scrollY = 2200;
        page.click(zero);
        assert.deepStrictEqual([bandAfter(list, 's00'), page.window.scrollY, layout.floor()], [null, 2200, 400]);
        // The window made shorter: the floor gives up what it no longer reaches, the window where it was.
        page.window.innerHeight = 600;
        page.resizeWindow();
        assert.deepStrictEqual([page.window.scrollY, layout.floor()], [2200, 200]);
        // Gliding to the next page, as motion allows: the page it leaves goes inert at once, and the floor holds from then.
        const gliding = strip(12);
        const [first] = gliding.twists();
        const glidingPager = fakePager('sessions');
        const glide = laidOut(() => (gliding.reachable()[0] === 0 && bandAfter(gliding, 's00') ? 3000 : 2600));
        const moving = livePage({ ...renderFragments(view()), details: { [first.dataset.detail]: '<div class="band">first</div>' } }, [gliding], [glidingPager], {}, undefined, undefined, undefined, glide.more);
        glide.attach(moving);
        moving.click(first);
        moving.window.scrollY = 2200;
        moving.click(glidingPager.button('next'));
        assert.deepStrictEqual([gliding.glides, gliding.reachable(), moving.window.scrollY, glide.floor()], [[600], [1], 2200, 400]);
    });

    test("an update that writes the page anew at its end, more above the reader and less below, keeps them where they were: the floor holds the window while the place is kept, and only then fits", () => {
        const ref = { written: [] as string[] };
        const updated = () => ref.written.includes('body');
        // 60 px more above Sessions' heading, 200 less below it.
        const layout = laidOut(() => (updated() ? 2860 : 3000));
        const sessions = {
            getBoundingClientRect: () => {
                layout.more.read();
                const top = (updated() ? 2360 : 2300) - page.window.scrollY;
                return { top, bottom: top + 20 };
            },
            closest: (selector: string) => (selector === '[data-anchor]' ? { dataset: { anchor: 'sessions' } } : null),
            matches: (selector: string) => selector === 'h2',
        };
        // A list on the page, which the update arranges again inside its own hold.
        const page: ReturnType<typeof livePage> = livePage(
            renderFragments(view()),
            [strip(12)],
            [],
            { vscodeReduced: true },
            selector => (selector === '[data-anchor="sessions"] h2' ? sessions : undefined),
            undefined,
            () => [sessions],
            layout.more,
        );
        layout.attach(page);
        ref.written = page.written;
        page.window.scrollY = 2200;
        page.update(renderFragments(view({ zone: 'UTC' })), [strip(12)]);
        assert.deepStrictEqual([page.window.scrollY, sessions.getBoundingClientRect().top, layout.floor()], [2260, 100, 200]);
    });

    test("Diagnostics closed at the page's end leaves the window where it is, as a row closed does; a page brought back goes back to where a floor held it; a part of a device pixel is no floor", () => {
        const details = { open: true };
        const layout = laidOut(() => (details.open ? 3000 : 2700));
        const page = livePage(renderFragments(view()), [], [], { vscodeReduced: true }, undefined, undefined, undefined, layout.more);
        layout.attach(page);
        page.window.scrollY = 2200;
        const summary = (top: number) => ({ getBoundingClientRect: () => ({ top, bottom: top + 20 }), parentElement: details });
        // Its heading in view: closed by the page, held.
        const inView = summary(500);
        assert.strictEqual(page.clickAt(selector => (selector === '#diagnostics > summary' ? inView : null)), true);
        assert.deepStrictEqual([details.open, page.window.scrollY, layout.floor()], [false, 2200, 300]);
        // Its toggle, which follows, keeps what the window still needs; opened again, as the browser opens it, the floor gives way to it.
        page.toggle();
        assert.strictEqual(layout.floor(), 300);
        details.open = true;
        page.toggle();
        assert.deepStrictEqual([page.window.scrollY, layout.floor()], [2200, 0]);
        // Out of view, as a keyboard leaves it after scrolling: the browser's.
        assert.strictEqual(page.clickAt(selector => (selector === '#diagnostics > summary' ? summary(-60) : null)), false);
        assert.strictEqual(details.open, true);

        // Brought back from its HTML with the scroll a floor held: the floor again, and the window there.
        const back = laidOut(() => 2600);
        const again = livePage(renderFragments(view()), [], [], { vscodeReduced: true }, undefined, { scrollY: 2400 }, undefined, back.more);
        assert.deepStrictEqual([again.window.scrollY, back.floor()], [2400, 600]);

        // Fractions: the window 800.42 px tall at device scale 2, which innerHeight rounds to 800. The page's end 0.2 px above its foot: no floor,
        // as the browser rounds that away; 0.52 px above it, which innerHeight would miss: a pixel's.
        for (const [end, floor] of [
            [2600.22, 0],
            [2599.9, 1],
        ]) {
            const fine = laidOut(() => end);
            const exact = livePage(renderFragments(view()), [], [], { vscodeReduced: true }, undefined, undefined, undefined, fine.more);
            Object.assign(exact.window, { visualViewport: { height: 800.42 }, devicePixelRatio: 2, scrollY: 1800 });
            exact.update(renderFragments(view({ zone: 'UTC' })), []);
            assert.strictEqual(fine.floor(), floor, String(end));
        }
        // A page shorter than its window, at its top: none, whatever the window's unused height.
        const short = laidOut(() => 500);
        const top = livePage(renderFragments(view()), [], [], { vscodeReduced: true }, undefined, undefined, undefined, short.more);
        top.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual([top.window.scrollY, short.floor()], [0, 0]);
        // The floor follows the page, before the tips.
        assert.ok(renderUsagePage('n0nce', "default-src 'none'", renderFragments(view())).includes('<div id="live" class="sr-only" aria-live="polite"></div>\n</div>\n<div id="floor"></div>\n<div id="tips-slot">'));
    });

    test("a band spans the columns its row shows: one a narrow panel hides is not spanned, and a resize fits it again", () => {
        const list = strip();
        const [zero, one] = list.twists();
        const page = livePage({ ...renderFragments(view()), details: { [zero.dataset.detail]: '<div class="band">zero</div>' } }, [list]);
        page.click(zero);
        const band = page.document.getElementById(`band-${zero.dataset.detail}`) as FakeBand;
        const row = band.previousElementSibling as FakeRow;
        assert.strictEqual(band.cells[0].colSpan, 2);
        // The panel narrows: a column gives way, and the band with it.
        (row.cells[1] as { display?: string }).display = 'none';
        page.resize();
        assert.strictEqual(band.cells[0].colSpan, 1, 'a band spanning a column the row does not show');
        // Opened while it is hidden, another spans what shows.
        const other = list.twists()[1];
        ((other.closest('tr') as FakeRow).cells[1] as { display?: string }).display = 'none';
        page.click(one);
        assert.strictEqual((page.document.getElementById(`band-${one.dataset.detail}`) as FakeBand).cells[0].colSpan, 1);
        // Wider again: back across the row.
        delete (row.cells[1] as { display?: string }).display;
        page.resize();
        assert.strictEqual(band.cells[0].colSpan, 2);
    });

    test("focus on a header's control a narrowed panel hides goes to the nearest one its row still shows, the one before first; focus a reader moves stays where it went", () => {
        const page = livePage(renderFragments(view()), [strip()]);
        const focused: string[] = [];
        const [first, before, gone, after] = [
            fakeHeaderControl('first', true, focused),
            fakeHeaderControl('before', false, focused),
            fakeHeaderControl('gone', false, focused),
            fakeHeaderControl('after', true, focused),
        ];
        const cells = [first.cell, before.cell, gone.cell, after.cell];
        cells.forEach(cell => (cell.parentElement = { cells }));
        page.focusOut(gone.button);
        assert.deepStrictEqual(focused, ['first {"preventScroll":true}'], 'not the nearest shown before it');
        // None shown before it: the nearest after.
        first.button.getClientRects = () => [];
        page.focusOut(gone.button);
        assert.deepStrictEqual(focused.at(-1), 'after {"preventScroll":true}');
        // Focus the reader moved, to another control, or out of the window from one still drawn: left alone, though one is shown to take it.
        first.button.getClientRects = () => [{}];
        page.focusOut(gone.button, after.button);
        page.focusOut(after.button);
        assert.strictEqual(focused.length, 2);
    });

    test("a band's (i) is found again in its band, which an update writes anew: its tip and focus stay there, and close with its band gone", () => {
        const focused: string[] = [];
        const tip = fakeTip();
        // Active's (i)s, in the document's order: the column's header's, then two bands'.
        let infos: ReturnType<typeof fakeInfo>[] = [];
        const inBand = /^button(?:\.info)?\[data-info="active"\]\[data-band="([^"]+)"\]$/;
        const page = livePage(
            renderFragments(view()),
            [],
            [],
            {},
            selector => {
                const band = inBand.exec(selector);
                return band ? (infos.find(i => i.getAttribute('data-band') === band[1]) ?? null) : undefined;
            },
            undefined,
            undefined,
            { byId: id => (id === 'tip-active' ? tip : undefined), all: selector => (selector === 'button.info[data-info="active"]' ? infos : undefined) },
        );
        infos = [fakeInfo('header', focused, null, 100), fakeInfo('first band', focused, 'ds0000000000aa', 300), fakeInfo('second band', focused, 'ds0000000000bb', 500)];
        // The second band's kept open, and focused.
        const second = infos[2];
        page.click(second);
        page.document.activeElement = second;
        assert.ok(second.classes.has('is-pinned') && tip.shown);
        // An update writes every band anew.
        const anew = (gone: ReturnType<typeof fakeInfo>[]) => {
            gone.forEach(i => (i.isConnected = false));
            return gone.map(i => fakeInfo(`${i.name} anew`, focused, i.getAttribute('data-band'), i.top));
        };
        infos = anew(infos);
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual([infos.map(i => i.classes.has('is-pinned')), tip.shown, tip.style.top], [[false, false, true], true, '521px'], 'the tip on another (i) of its key');
        assert.deepStrictEqual(focused, ['second band anew']);
        // Its band gone with an update, its session out of the range: the tip closes rather than go to another's.
        page.document.activeElement = null;
        infos = anew(infos).slice(0, 2);
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), []);
        assert.deepStrictEqual([infos.map(i => i.classes.has('is-pinned')), tip.shown], [[false, false], false]);
    });

    test("a resize that refits an open band puts a tip open back at its (i), which the refit moved; the panel's width is watched on the controls, whose height no band changes", () => {
        const list = strip();
        const [zero] = list.twists();
        const tip = fakeTip();
        const info = fakeInfo('in the band', [], zero.dataset.detail, 300);
        const page = livePage({ ...renderFragments(view()), details: { [zero.dataset.detail]: '<div class="band">zero</div>' } }, [list], [], {}, undefined, undefined, undefined, {
            byId: id => (id === 'tip-active' ? tip : undefined),
        });
        assert.deepStrictEqual(page.observed.map(o => (o as { id?: string }).id), ['controls']);
        page.click(zero);
        const band = page.document.getElementById(`band-${zero.dataset.detail}`) as FakeBand;
        page.click(info);
        assert.strictEqual(tip.style.top, '321px');
        // A resize that changes no band leaves the tip where the resize itself put it.
        const placed = tip.tops.length;
        page.resize();
        assert.strictEqual(tip.tops.length, placed);
        // One that gives a column up refits the band, which moves its (i): the tip goes with it.
        ((band.previousElementSibling as FakeRow).cells[1] as { display?: string }).display = 'none';
        info.top = 250;
        page.resize();
        assert.deepStrictEqual([band.cells[0].colSpan, tip.style.top], [1, '271px']);
    });

    test("focus on a header's control whose column an update gives up, or takes out, goes to the nearest one its list's header draws, the one before first, from where its column is now", () => {
        const focusedOn: string[] = [];
        type Control = { name: string; getClientRects(): unknown[] };
        // The header row of the page in view, as an update leaves it: each column's control, drawn or not, in its cell.
        let row: { cells: { querySelector(): Control }[] } = { cells: [] };
        const header = (columns: [string, boolean][]) => {
            const next: typeof row = { cells: [] };
            next.cells = columns.map(([name, drawn]) => {
                const cell = {
                    parentElement: next,
                    querySelector: (): Control => button,
                };
                const button = {
                    name,
                    getClientRects: () => (drawn ? [{}] : []),
                    focus: () => focusedOn.push(name),
                    closest: (s: string) => (s === 'th' ? cell : null),
                    getBoundingClientRect: () => ({ top: 100, bottom: 120 }),
                    scrollIntoView: () => undefined,
                };
                return cell;
            });
            return next;
        };
        const control = (name: string) => row.cells.map(cell => cell.querySelector()).find(button => button.name === name) ?? null;
        const page = livePage(renderFragments(view()), [], [], {}, selector =>
            selector === '#sessions > .page:nth-child(1) button[data-sort-key="requests"]' ? control('requests') : selector === '#sessions > .page:nth-child(1) thead tr' ? row : undefined,
        );
        // Focus on Requests' sort button, the fourth of its header: Started, Project, Active, Requests, Processed.
        const before: unknown[] = [{}, {}, {}, null, {}];
        const th = { parentElement: { cells: before } };
        before[3] = th;
        page.document.activeElement = {
            matches: (s: string) => s === 'button',
            getAttribute: (name: string) => (name === 'data-sort-key' ? 'requests' : null),
            closest: (s: string) => (s === '.pages[id]' ? { id: 'sessions' } : s === 'th' ? th : s === 'thead' ? {} : null),
            getBoundingClientRect: () => ({ top: 100, bottom: 120 }),
        };
        // An update gives its column up: the nearest drawn before it.
        row = header([['started', true], ['project', true], ['active', true], ['requests', false], ['processed', true]]);
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual(focusedOn, ['active']);
        // One that brings a second agent's column in before it, and gives it up: from where it is now, Active again, not Project.
        row = header([['started', true], ['agent', true], ['project', true], ['active', true], ['requests', false], ['processed', true]]);
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), []);
        assert.deepStrictEqual(focusedOn.at(-1), 'active');
        // Its column taken out, as an agent's with the agent: from where it was.
        row = header([['started', true], ['project', true], ['active', false], ['processed', true]]);
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual(focusedOn.at(-1), 'project');
        // Drawn in the update's layout: its own.
        row = header([['started', true], ['project', true], ['active', true], ['requests', true], ['processed', true]]);
        page.update(renderFragments(view({ zone: 'Europe/Rome' })), []);
        assert.deepStrictEqual(focusedOn, ['active', 'active', 'project', 'requests']);
    });

    test("a group of buttons a narrow panel wraps has each line's ends rounded, marked by the page as its lines change", () => {
        const button = (top: number) => {
            const classes = new Set<string>();
            return {
                offsetTop: top,
                classes,
                classList: { contains: (n: string) => classes.has(n), toggle: (n: string, on: boolean) => void (on ? classes.add(n) : classes.delete(n)) },
            };
        };
        // The range on three lines: Today and 7 days, 30 days alone, then Since.
        const range = [button(10), button(10), button(40), button(70)];
        const choices = { querySelectorAll: (s: string) => (s === '.segmented' ? [{ children: range }] : []), querySelector: () => null };
        const page = livePage(renderFragments(view()), [], [], {}, undefined, undefined, undefined, { byId: id => (id === 'choices' ? choices : undefined) });
        const marks = () => range.map(b => [...b.classes].sort().join(' '));
        assert.deepStrictEqual(marks(), ['', 'line-end', 'line-end line-start', 'line-start']);
        // Wider, on one line, as a resize tells.
        range.forEach(b => (b.offsetTop = 10));
        page.resize();
        assert.deepStrictEqual(marks(), ['', '', '', '']);
        // An update, which may write the choices' labels again: marked anew.
        range[3].offsetTop = 40;
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual(marks(), ['', '', 'line-end', 'line-start']);
    });

    test("a list's name says its sort, which a narrow panel may hide with its column's header", () => {
        const rows = Array.from({ length: 3 }, (_, i) => ({ label: `r${i}`, processed: String(i), requests: String(3 - i) }));
        const list = fakeStrip('sessions', 'processed', ['label', 'processed', 'requests'], rows);
        list.dataset.title = 'Sessions';
        const page = livePage(renderFragments(view()), [list]);
        assert.strictEqual(list.attributes['aria-label'], 'Sessions, sorted by Processed, descending');
        page.click(list.button('requests'));
        assert.strictEqual(list.attributes['aria-label'], 'Sessions, sorted by Requests, descending');
        page.click(list.button('requests'));
        assert.strictEqual(list.attributes['aria-label'], 'Sessions, sorted by Requests, ascending');
        // A list with no title of its own keeps its name.
        const untitled = fakeStrip('projects', 'processed', ['label', 'processed'], rows);
        livePage(renderFragments(view()), [untitled]);
        assert.strictEqual(untitled.attributes['aria-label'], undefined);
    });

    test('a sort moves each band with its row, and a page counts its rows alone', () => {
        const list = strip(12);
        const page = livePage(renderFragments(view()), [list]);
        const s11 = list.twists()[11];
        page.click(s11);
        page.click(list.button('label'));
        // s11 sorts last by label, and its band with it; page 1 holds ten rows, its band no row of them.
        assert.deepStrictEqual(list.pages(), [rows(12).slice(0, 10).map(r => r.label), ['s10', 's11']]);
        assert.deepStrictEqual(bandAfter(list, 's11'), `band-${s11.dataset.detail}`);
        page.click(list.button('processed'));
        page.click(list.button('processed'));
        assert.deepStrictEqual(bandAfter(list, 's11'), `band-${s11.dataset.detail}`);
    });

    test('a click anywhere on a row opens it; not one that ends a selection made in it, nor one in its band', () => {
        const list = strip();
        const page = livePage(renderFragments(view()), [list]);
        const row = list.twists()[0].closest('tr') as FakeRow;
        page.clickRow(row);
        assert.deepStrictEqual(opened(page), [[list.twists()[0].dataset.detail]]);
        // A selection made in the row: copying from it closes nothing.
        page.selection.isCollapsed = false;
        page.selection.anchorNode = row;
        page.clickRow(row);
        assert.strictEqual(opened(page).length, 1);
        page.selection.isCollapsed = true;
        // A click in its band.
        page.clickRow(page.document.getElementById(`band-${list.twists()[0].dataset.detail}`));
        assert.strictEqual(opened(page).length, 1);
    });

    test('past thirty open, opening one more closes the one opened first', () => {
        const list = strip(31);
        const page = livePage(renderFragments(view()), [list]);
        for (const twist of list.twists()) {
            page.click(twist);
        }
        const open = opened(page).at(-1) ?? [];
        assert.deepStrictEqual([open.length, open[0], open.at(-1)], [30, list.twists()[1].dataset.detail, list.twists()[30].dataset.detail]);
        assert.strictEqual(list.twists()[0].attributes['aria-expanded'], 'false');
    });

    test("Collapse All shows while two of its list's rows are open, closes them, and leaves focus on its first row in view", () => {
        const list = strip();
        const page = livePage(renderFragments(view()), [list]);
        const [zero, one] = list.twists();
        page.click(zero);
        assert.strictEqual(page.collapseOf('sessions').hidden, true);
        page.click(one);
        assert.strictEqual(page.collapseOf('sessions').hidden, false);
        page.click({ dataset: { collapse: 'sessions' } });
        assert.deepStrictEqual([opened(page).at(-1), list.shown().some(r => r.startsWith('band-')), page.collapseOf('sessions').hidden], [[], false, true]);
        assert.strictEqual(list.focusedOn.at(-1), 'twist s00');
    });

    test("Collapse All closes its list's rows that the range or a filter hides now too, and no other list's", () => {
        const list = strip();
        const hidden = detailId('s', 'claude-code\u0000gone');
        const project = detailId('p', 'root:/work');
        const page = livePage(renderFragments(view()), [list], [], {}, undefined, { opened: [hidden, project] });
        const [zero, one] = list.twists();
        page.click(zero);
        page.click(one);
        page.click({ dataset: { collapse: 'sessions' } });
        assert.deepStrictEqual(opened(page).at(-1), [project]);
    });

    test('Escape in a band closes it, back on its row; elsewhere it is left to VS Code', () => {
        const list = strip();
        const page = livePage(renderFragments(view()), [list]);
        const zero = list.twists()[0];
        page.click(zero);
        const band = page.document.getElementById(`band-${zero.dataset.detail}`) as FakeBand;
        page.document.activeElement = { closest: (selector: string) => (selector === 'tr.detail' ? band : null) };
        assert.strictEqual(page.press('Escape'), true);
        assert.deepStrictEqual([opened(page).at(-1), list.focusedOn.at(-1)], [[], 'twist s00']);
        page.document.activeElement = { closest: () => null };
        assert.strictEqual(page.press('Escape'), false);
        assert.strictEqual(page.press('Enter'), false);
    });

    test("an update puts each open row's band back before the page is laid out; one it has no details for keeps what it had", () => {
        const first = strip();
        const zero = first.twists()[0].dataset.detail;
        const page = livePage({ ...renderFragments(view()), details: { [zero]: '<div class="band">before</div>' } }, [first]);
        page.click(first.twists()[0]);
        // The body written anew, its rows new ones: the band goes back under its row, as it was.
        const next = strip();
        page.update({ ...renderFragments(view({ zone: 'UTC' })), details: {} }, [next]);
        const band = page.document.getElementById(`band-${zero}`) as FakeBand;
        assert.deepStrictEqual([bandAfter(next, 's00'), band.cells[0].innerHTML, next.twists()[0].attributes['aria-expanded']], [`band-${zero}`, '<div class="band">before</div>', 'true']);
        // Details changed: written; the same again: left as they are.
        page.update({ ...renderFragments(view({ zone: 'Asia/Tokyo' })), details: { [zero]: '<div class="band">after</div>' } }, [next]);
        const writes = band.writes;
        page.update({ ...renderFragments(view({ zone: 'Asia/Tokyo' })), details: { [zero]: '<div class="band">after</div>' } }, [next]);
        assert.deepStrictEqual([band.cells[0].innerHTML, band.writes], ['<div class="band">after</div>', writes]);
    });

    test("a band's Copy sends what it copies and says so in place and aloud; Show Only sends the account filter's own numbered choice", () => {
        const page = livePage(renderFragments(view()), [strip()]);
        const copy = { dataset: { band: 'ds000000000001', detailAction: 'copy-session', copy: 'session-1' }, textContent: 'Copy', getAttribute: (name: string) => (name === 'aria-label' ? 'Copy session ID' : null) };
        page.click(copy);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'copyValue', text: 'session-1' });
        assert.deepStrictEqual([copy.textContent, page.live.textContent], ['Copied', 'session ID copied']);
        page.elapse();
        assert.strictEqual(copy.textContent, 'Copy');
        page.click({ dataset: { band: 'da000000000001', detailAction: 'show-only', key: 'none' } });
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'setAccount', account: 'none', choice: 1 });
    });

    test('a page brought back opens the rows it had open, reads no id it could not have kept, and tells the host which', () => {
        const list = strip();
        const zero = list.twists()[0].dataset.detail;
        const page = livePage({ ...renderFragments(view()), details: { [zero]: '<div class="band">kept</div>' } }, [list], [], {}, undefined, {
            opened: [zero, 'not-an-id', zero, 'ds<script>', 42],
        });
        assert.deepStrictEqual(bandAfter(list, 's00'), `band-${zero}`);
        const ready = page.posted.find(m => m.type === 'ready') as unknown as { open: string[] };
        assert.deepStrictEqual(JSON.parse(JSON.stringify(ready.open)), [zero]);
    });
});

suite('usage panel messages', () => {
    test('only the expected messages, with checked fields, are taken', () => {
        assert.deepStrictEqual(parsePanelMessage({ type: 'ready', zone: 'Europe/Rome' }), { type: 'ready', zone: 'Europe/Rome', open: [] });
        // The rows a page has open: what `detailId` makes, at most thirty, each once; a page with any other opens none, and keeps its zone.
        const id = detailId('s', 'claude-code\u0000x');
        assert.deepStrictEqual(parsePanelMessage({ type: 'ready', zone: 'UTC', open: [id, id] }), { type: 'ready', zone: 'UTC', open: [id] });
        assert.deepStrictEqual(parsePanelMessage({ type: 'ready', zone: 'UTC', open: ['ds<script>'] }), { type: 'ready', zone: 'UTC', open: [] });
        assert.deepStrictEqual(parsePanelMessage({ type: 'details', open: [id] }), { type: 'details', open: [id] });
        const thirty = Array.from({ length: 30 }, (_, i) => `ds${String(i).padStart(12, '0')}`);
        assert.deepStrictEqual(parsePanelMessage({ type: 'details', open: thirty }), { type: 'details', open: thirty });
        for (const bad of [[...thirty, 'ds999999999999'], ['DS000000000000'], ['ds00000000000g'], 'ds000000000000', [42]]) {
            assert.strictEqual(parsePanelMessage({ type: 'details', open: bad }), undefined, JSON.stringify(bad).slice(0, 40));
        }
        // What a band copies: one line, a path at the longest.
        assert.deepStrictEqual(parsePanelMessage({ type: 'copyValue', text: '/repo/a b' }), { type: 'copyValue', text: '/repo/a b' });
        for (const bad of ['', 'a\nb', 'a\u0085b', 'x'.repeat(4_097), 42]) {
            assert.strictEqual(parsePanelMessage({ type: 'copyValue', text: bad }), undefined, JSON.stringify(bad).slice(0, 40));
        }
        assert.deepStrictEqual(parsePanelMessage({ type: 'setRange', range: '30d' }), { type: 'setRange', range: '30d' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'setScope', scope: 'workspace' }), { type: 'setScope', scope: 'workspace' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'clear', extra: 1 }), { type: 'clear' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'turnOn', agent: 'codex' }), { type: 'turnOn', agent: 'codex' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'reloadWindow', command: 'x' }), { type: 'reloadWindow' });
        const account = '0f1e2d3c-4b5a-4968-8776-655443322110';
        for (const filter of ['all', 'none', `${account}/`, `${account}/a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d`]) {
            assert.deepStrictEqual(parsePanelMessage({ type: 'setAccount', account: filter, choice: 7 }), { type: 'setAccount', account: filter, choice: 7 });
        }
        // A choice the page did not number, or numbered as no count is: none.
        for (const choice of [undefined, -1, 1.5, '3', Number.MAX_SAFE_INTEGER + 2]) {
            assert.deepStrictEqual(parsePanelMessage({ type: 'setAccount', account: 'all', choice }), { type: 'setAccount', account: 'all', choice: 0 }, String(choice));
        }
        assert.deepStrictEqual(parsePanelMessage({ type: 'nameAccount', account }), { type: 'nameAccount', account, agent: 'claude-code' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'nameAccount', account, agent: 'claude-code' }), { type: 'nameAccount', account, agent: 'claude-code' });
        // A Codex account by its ChatGPT user's id, as Codex writes it, case and all.
        assert.deepStrictEqual(parsePanelMessage({ type: 'nameAccount', account: 'user-Q7mV2xK9', agent: 'codex' }), { type: 'nameAccount', account: 'user-Q7mV2xK9', agent: 'codex' });
        for (const filter of ['codex:none', 'codex:user-Q7mV2xK9/', `codex:user-Q7mV2xK9/${account}`]) {
            assert.deepStrictEqual(parsePanelMessage({ type: 'setAccount', account: filter, choice: 1 }), { type: 'setAccount', account: filter, choice: 1 });
        }
        // An export says what its page showed, which names its file; a choice no page shows names nothing.
        const choice = { range: 'today', scope: 'workspace', agent: 'codex', account: 'none' };
        assert.deepStrictEqual(parsePanelMessage({ type: 'export', text: 'a', choice }), { type: 'export', text: 'a', choice });
        for (const bad of [{ ...choice, range: 'forever' }, { ...choice, scope: 'x' }, { ...choice, agent: 'gemini' }, { ...choice, account: 'everyone' }, 'today', null]) {
            assert.deepStrictEqual(parsePanelMessage({ type: 'export', text: 'a', choice: bad }), { type: 'export', text: 'a' }, JSON.stringify(bad));
        }
        for (const bad of [
            null,
            'clear',
            { type: 'ready', zone: 'Mars/Olympus' },
            { type: 'ready' },
            { type: 'setRange', range: 'forever' },
            { type: 'setScope', scope: 'everything' },
            { type: 'setAccount', account: 'everyone' },
            { type: 'setAccount', account: '0f1e2d3c-4b5a-4968-8776-655443322110' },
            { type: 'setAccount' },
            { type: 'nameAccount', account: '0f1e2d3c-4b5a-4968-8776-655443322110/' },
            { type: 'nameAccount', account: 'none' },
            { type: 'nameAccount', account: ['0f1e2d3c-4b5a-4968-8776-655443322110'] },
            // Each agent's id is its own: a Codex id is no Claude account's, and the other way round no id with a slash or a quote.
            { type: 'nameAccount', account: 'user-Q7mV2xK9', agent: 'claude-code' },
            { type: 'nameAccount', account: 'user-Q7mV2xK9' },
            { type: 'nameAccount', account: 'user/Q7', agent: 'codex' },
            { type: 'nameAccount', account: 'user-"Q7', agent: 'codex' },
            { type: 'nameAccount', account: '_proto', agent: 'codex' },
            { type: 'nameAccount', account: 'user-Q7mV2xK9', agent: 'gemini' },
            { type: 'setAccount', account: 'codex:', choice: 1 },
            { type: 'setAccount', account: 'codex:user-Q7"/', choice: 1 },
            { type: 'setAccount', account: 'codex:user-Q7/a/b', choice: 1 },
            { type: 'copy', text: 42 },
            { type: 'export', text: 'x'.repeat((16 << 20) + 1) },
            { type: 'openFile', path: '/etc/passwd' },
            { type: '__proto__' },
        ]) {
            assert.strictEqual(parsePanelMessage(bad), undefined, JSON.stringify(bad)?.slice(0, 80));
        }
    });
});

suite('usage page, with two agents', () => {
    const t = totals(1_000);
    const codexSession = { ...report().sessions[0], provider: 'codex' as const, sessionId: 'codex-thread', accounts: [] };
    const both = (overrides: Partial<UsageReport> = {}) =>
        report({
            agentsSeen: ['claude-code', 'codex'],
            agents: [
                { provider: 'codex', sessions: 1, totals: totals(700) },
                { provider: 'claude-code', sessions: 1, totals: totals(300) },
            ],
            sessions: [report().sessions[0], codexSession],
            limitWindows: [
                { provider: 'claude-code', account: 'none', limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 10), date: '2026-10-09' },
                { provider: 'codex', account: null, limitType: 'weekly', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 11), date: '2026-10-09' },
            ],
            dayModels: [{ provider: 'codex', date: '2026-10-09', model: 'gpt-5.5', variant: null, speed: null, inferenceGeo: null, promptSize: null, totals: t }],
            ...overrides,
        });

    test("a session's compactions are counted, and their sizes shown where the records give them: Codex's give none", () => {
        const compaction = (provider: 'claude-code' | 'codex', uuid: string, sizes: boolean) => ({
            provider,
            uuid,
            sessionId: 's',
            kind: 'main' as const,
            timestamp: 0,
            trigger: null,
            preTokens: sizes ? 160_000 : null,
            postTokens: sizes ? 12_000 : null,
        });
        const sessions = [
            { ...report().sessions[0], compactions: [compaction('claude-code', 'c1', true)] },
            { ...codexSession, compactions: [compaction('codex', 'x1', false), compaction('codex', 'x2', false), compaction('codex', 'x3', false)] },
        ];
        const v = view({ report: both({ sessions }) });
        const body = renderFragments(v).body;
        assert.ok(/<td class="num" data-gone="60">1<\/td>/.test(body) && /<td class="num" data-gone="60">3<\/td>/.test(body), body);
        // Their sizes in the session's details, where its records give them.
        assert.ok(bandOf(v, 's', `claude-code\u0000${sessions[0].sessionId}`).includes('<span class="reason">160,000 → 12,000</span>'));
        const codex = bandOf(v, 's', `codex\u0000${codexSession.sessionId}`);
        assert.strictEqual((codex.match(/no size recorded/g) ?? []).length, 3, codex);
        assert.ok(!codex.includes('? → ?'));
    });

    test('a model no record named is an empty cell in the CSV, with a note', () => {
        const t = both().totals;
        const fragments = renderFragments(
            view({ report: both({ dayModels: [{ provider: 'codex', date: '2026-10-09', model: UNRECORDED_MODEL, variant: null, speed: null, inferenceGeo: null, promptSize: null, totals: t }] }) }),
        );
        const at = fragments.csv.header.indexOf('model');
        assert.deepStrictEqual(fragments.csv.rows.map(r => [r[0], r[at]]), [['codex', '']]);
        assert.ok(fragments.csv.notes.some(n => n.startsWith('model is empty where')), fragments.csv.notes.join('|'));
        assert.ok(!JSON.stringify(fragments.csv).includes(UNRECORDED_MODEL));
    });

    test("an agent filter, a By agent section, each session's agent and each limit's, once the history holds two agents'", () => {
        const fragments = renderFragments(view({ report: both(), agentsOn: { 'claude-code': true, codex: true } }));
        assert.deepStrictEqual(fragments.choices?.agent, {
            value: 'all',
            options: [
                { value: 'all', label: 'All agents' },
                { value: 'claude-code', label: 'Claude Code' },
                { value: 'codex', label: 'Codex' },
            ],
        });
        assert.ok(fragments.controls.includes('data-agent-filter="codex" aria-pressed="false"') && fragments.controls.includes('data-agent-filter="all" aria-pressed="true"'));
        assert.ok(fragments.body.includes('<h2>By agent</h2>'));
        assert.ok(fragments.body.includes('data-sort-key="agent"'));
        // Narrowed, a session's agent gives way after its compactions and its requests, before its active time.
        assert.ok(fragments.body.includes('<th data-gone="45" aria-sort="none"><button type="button" data-sort-key="agent">Agent</button></th>'));
        assert.ok(fragments.body.includes('<th class="num" data-gone="51.5" aria-sort="none"><button type="button" data-sort-key="requests">'));
        assert.ok(bandOf(view({ report: both(), agentsOn: { 'claude-code': true, codex: true } }), 's', 'codex\u0000codex-thread').includes('Codex · <span class="id">codex-thread</span>'));
        assert.ok(fragments.body.includes('Codex: weekly limit') && fragments.body.includes('Claude Code: five hour limit'));
        assert.deepStrictEqual(fragments.csv.rows.map(r => r[0]), ['codex']);
        assert.deepStrictEqual(fragments.copy.rows.map(r => [r[0], r.at(-1)]), [
            ['claude-code', 'Not recorded'],
            ['codex', ''],
        ]);
        // One agent's history: no filter, no By agent, no Agent column, no agent on a limit.
        const one = renderFragments(view());
        assert.deepStrictEqual([one.choices?.agent, one.body.includes('By agent'), one.body.includes('data-sort-key="agent"'), one.body.includes('Claude Code: ')], [null, false, false, false]);
    });

    test("with one agent chosen, what was read and how new the history is are still the whole history's", () => {
        const part = { start: Date.UTC(2026, 9, 9, 10), newest: Date.UTC(2026, 9, 9, 10, 30), requests: 1, ahead: 0, files: 1, oversizeLines: 0, malformedLines: 0 };
        const whole = { start: Date.UTC(2026, 9, 1), newest: Date.UTC(2026, 9, 9, 11), requests: 41, ahead: 2, files: 2, oversizeLines: 1, malformedLines: 7 };
        const codex = renderFragments(view({ agent: 'codex', report: both({ agent: 'codex', coverage: part, history: whole }) }));
        assert.ok(codex.diagnostics.includes(`41 requests from 2 files, since ${wholeTime('2026-10-01 00:00')}`) && codex.diagnostics.includes('7 malformed, 1 too long to read'), codex.diagnostics);
        assert.ok(codex.diagnostics.includes("2 requests dated more than a day after this machine's clock"), codex.diagnostics);
        assert.ok(codex.status.includes(`newest record ${wholeTime('2026-10-09 11:00')}`), codex.status);
        // Its range since its own first record.
        assert.strictEqual(codex.choices?.since, 'Since 2026-10-09');
        // A history kept, none of it the chosen agent's: still the history, with its filters to choose another.
        const none = renderFragments(
            view({ status: 'no-roots', agent: 'codex', report: both({ agent: 'codex', coverage: { ...part, requests: 0 }, history: whole, totals: emptyTotals(), sessions: [] }) }),
        );
        assert.ok(!none.body.includes('No data folder found') && none.controls.includes('data-agent-filter="all"'), none.body.slice(0, 400));
    });

    test("a page of Codex's limits names no account, nor says each is one's, however many accounts Claude Code's history holds", () => {
        const accountsSeen = [
            { key: 'a/', owner: { accountUuid: 'a', organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null },
            { key: 'b/', owner: { accountUuid: 'b', organizationUuid: null }, sessions: 1, firstTs: 3, lastTs: 4, ordinal: 2, organizationOrdinal: 1, organizations: 1, plan: null },
        ];
        const codex = renderFragments(view({ agent: 'codex', report: both({ agent: 'codex', accountsSeen, limitWindows: [both().limitWindows[1]] }) }));
        assert.ok(codex.tips.includes('For the whole account, whichever project hit them') && !codex.tips.includes('Each for its whole account'), codex.tips);
    });

    test("a sort kept by the Agent column is the table's own sort while one agent's page has no such column, and comes back with it", () => {
        const rows = [
            { label: 'a', processed: '9', agent: 'codex' },
            { label: 'b', processed: '100', agent: 'claude-code' },
        ];
        const all = fakeStrip('sessions', 'processed', ['agent', 'label', 'processed'], rows);
        const page = livePage(renderFragments(view({ report: both() })), [all]);
        page.click(all.button('agent'));
        assert.notStrictEqual(all.sortOf('agent'), 'none');
        const codex = fakeStrip('sessions', 'processed', ['label', 'processed'], rows.slice(0, 1));
        page.update(renderFragments(view({ agent: 'codex', report: both({ agent: 'codex' }) })), [codex]);
        assert.deepStrictEqual([codex.sortOf('processed'), codex.sortOf('label')], ['descending', 'none']);
        const again = fakeStrip('sessions', 'processed', ['agent', 'label', 'processed'], rows);
        page.update(renderFragments(view({ report: both() })), [again]);
        assert.deepStrictEqual([again.sortOf('agent') !== 'none', again.sortOf('processed')], [true, 'none']);
        // On the page that has no Agent column, a click on the column shown sorted turns it round, as on any other.
        const before = fakeStrip('sessions', 'processed', ['label', 'processed'], rows.slice(0, 1));
        page.update(renderFragments(view({ agent: 'codex', report: both({ agent: 'codex' }) })), [before]);
        page.click(before.button('processed'));
        assert.strictEqual(before.sortOf('processed'), 'ascending');
    });

    test("each agent's tokens are in its own accounts, whose shares are of every agent's; with both agents', the table says whose each is, and the filter lists each agent's under its name", () => {
        const owner = { accountUuid: '00000000-0000-4000-8000-00000000000a', organizationUuid: null };
        const key = `${owner.accountUuid}/`;
        const codexOwner = { accountUuid: 'user-Q7mV2xK9abc', organizationUuid: '11111111-2222-4333-8444-555555555555' };
        const codexKey = `codex:${codexOwner.accountUuid}/${codexOwner.organizationUuid}`;
        const seen = (k: string, o: typeof owner | typeof codexOwner | null, plan: string | null, ordinal: number | null) => ({
            key: k, owner: o, sessions: 1, firstTs: 1, lastTs: 2, ordinal, organizationOrdinal: ordinal, organizations: o ? 1 : 0, plan,
        });
        const accounts = {
            accounts: [
                { key: codexKey, provider: 'codex' as const, owner: codexOwner, sessions: 1, totals: totals(700), models: [], projects: [], projectTotals: [] },
                { key, provider: 'claude-code' as const, owner, sessions: 1, totals: totals(300), models: [], projects: [], projectTotals: [] },
            ],
            accountsSeen: [seen(key, owner, null, 1), seen('none', null, null, null), seen(codexKey, codexOwner, 'prolite', 1), seen('codex:none', null, null, null)],
        };
        const fragments = renderFragments(view({ report: both({ ...accounts, totals: totals(1_000) }), agentsOn: { 'claude-code': true, codex: true } }));
        const page = fragments.body;
        // 300 and 700 of every agent's 1,000, and whose each is.
        assert.ok(page.includes('>30.0%<') && page.includes('>70.0%<') && !page.includes('Shares are of'), page);
        const accountsTable = page.slice(page.indexOf('id="accounts"'), page.indexOf('data-anchor="projects"'));
        assert.ok(accountsTable.includes('data-sort-key="agent"') && accountsTable.includes('data-k-agent="Codex"'), accountsTable);
        // Narrowed, an account's agent gives way last, after its share and its sessions: two agents' Not recorded read alike.
        assert.ok(accountsTable.includes('<th data-gone="29.5" aria-sort="none"><button type="button" data-sort-key="agent">Agent</button></th>'), accountsTable);
        assert.ok(accountsTable.includes('<th class="num" data-gone="35.5" aria-sort="none"><button type="button" data-sort-key="sessions">') && accountsTable.includes('<th class="num" data-gone="41.5" aria-sort="none"><button type="button" data-sort-key="share">'), accountsTable);
        // Codex's, by its number and its plan as Codex names it; named in its own setting by its user's id; its ids and plan in its details.
        assert.ok(page.includes('>Account 1 (Pro 100)</button>'), page);
        assert.ok(page.includes(`data-action="nameAccount" data-agent="codex" data-account="${codexOwner.accountUuid}" data-key="${codexKey}"`), page);
        const codexBand = bandOf(view({ report: both({ ...accounts, totals: totals(1_000) }), agentsOn: { 'claude-code': true, codex: true } }), 'a', codexKey);
        assert.ok(codexBand.includes(`<dt>ChatGPT user</dt><dd><span class="id">${codexOwner.accountUuid}</span>`), codexBand);
        assert.ok(codexBand.includes(`<dt>Workspace</dt><dd><span class="id">${codexOwner.organizationUuid}</span>`), codexBand);
        assert.ok(codexBand.includes('<dt>Plan</dt><dd>Pro 100, as Codex reported it as its newest thread began</dd>'), codexBand);
        // Its plan said once, in its label: not again in the line beneath it.
        assert.ok(!page.includes('<div class="account-hint">Pro 100'), page);
        assert.ok(fragments.tips.includes('A Claude Code account is') && fragments.tips.includes('A Codex account is the ChatGPT user and workspace a thread was created with'));
        // Each agent's under its name; a label the other's reads alike says whose, as the closed select shows one option alone.
        assert.deepStrictEqual(
            fragments.choices?.account?.options.map(o => [o.value, o.label, o.group ?? null]),
            [
                ['all', 'All accounts', null],
                [key, 'Account 1', 'Claude Code'],
                ['none', 'Not recorded · Claude Code', 'Claude Code'],
                [codexKey, 'Account 1 (Pro 100)', 'Codex'],
                ['codex:none', 'Not recorded · Codex', 'Codex'],
            ],
        );
        assert.ok(/<option value="all" selected>All accounts<\/option><optgroup label="Claude Code"><option[^]*<\/optgroup><optgroup label="Codex"><option[^]*<\/optgroup><\/select>/.test(fragments.controls), fragments.controls);
        // With Claude Code's alone, no Agent column, no group, and no word of Codex's.
        const alone = renderFragments(
            view({ report: report({ accounts: [accounts.accounts[1]], accountsSeen: accounts.accountsSeen.slice(0, 2), totals: totals(300), agents: [{ provider: 'claude-code', sessions: 1, totals: totals(300) }] }) }),
        );
        assert.ok(alone.body.includes('>100.0%<') && !alone.body.includes('data-sort-key="agent"') && !alone.body.includes('A Codex account'));
        assert.ok(!alone.controls.includes('<optgroup') && alone.choices?.account?.options.every(o => o.group === undefined && !o.label.includes(' · ')));
    });

    test("Name… says whose account it names; Codex's threads that record none say so when chosen, on the page and in the export", () => {
        const page = runPage(renderFragments(view()));
        page.clickOn({ action: 'nameAccount', account: 'user-a', agent: 'codex' });
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.at(-1))), { type: 'nameAccount', account: 'user-a', agent: 'codex' });
        const unrecorded = { key: 'codex:none', owner: null, sessions: 1, firstTs: 1, lastTs: 2, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null };
        const chosen = renderFragments(
            view({ account: 'codex:none', report: both({ account: 'codex:none', accountsSeen: [unrecorded], totals: emptyTotals(), sessions: [], limitWindows: [], coverage: { ...report().coverage, requests: 3 } }) }),
        );
        assert.ok(chosen.body.includes('No request of a Codex thread that records no account falls in this range.'), chosen.body);
        assert.ok(chosen.csv.notes.some(n => n.endsWith(', the Codex threads that record no account')), chosen.csv.notes.join('|'));
    });

    test("an export of one account says whose, with every agent's on the page, as its file's name does: Codex's Account 1 is not Claude Code's", () => {
        const codexOwner = { accountUuid: 'user-Q7mV2xK9abc', organizationUuid: null };
        const codexKey = `codex:${codexOwner.accountUuid}/`;
        const owner = { accountUuid: '00000000-0000-4000-8000-00000000000a', organizationUuid: null };
        const key = `${owner.accountUuid}/`;
        const seen = (k: string, o: typeof owner) => ({ key: k, owner: o, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null });
        const accountsSeen = [seen(key, owner), seen(codexKey, codexOwner)];
        const note = (account: string, agent: 'all' | 'claude-code' | 'codex' = 'all') =>
            renderFragments(view({ agent, account, report: both({ account, accountsSeen }) })).csv.notes.find(n => n.startsWith('range: ')) ?? '';
        assert.ok(note(key).endsWith(', Claude Code account Account 1'), note(key));
        assert.ok(note(codexKey).endsWith(', Codex account Account 1'), note(codexKey));
        assert.ok(note('none').endsWith(', the Claude Code sessions that record no account'), note('none'));
        // One agent chosen: said once, by the range's own words.
        assert.ok(note(codexKey, 'codex').endsWith(', Codex only, account Account 1'), note(codexKey, 'codex'));
        assert.ok(note('none', 'claude-code').endsWith(', Claude Code only, the sessions that record no account'), note('none', 'claude-code'));
        assert.ok(note('codex:none', 'codex').endsWith(', Codex only, the threads that record no account'), note('codex:none', 'codex'));
    });

    test("one agent chosen is the page's whole: no By agent, no Agent column, and the account filter its accounts alone", () => {
        const accounts = {
            accountsSeen: [
                { key: 'a/', owner: { accountUuid: 'a', organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: null },
                { key: 'b/', owner: { accountUuid: 'b', organizationUuid: null }, sessions: 1, firstTs: 3, lastTs: 4, ordinal: 2, organizationOrdinal: 1, organizations: 1, plan: null },
            ],
        };
        // The report gives the agent chosen's accounts alone: Codex's here.
        const codexSeen = [
            { key: 'codex:user-a/', owner: { accountUuid: 'user-a', organizationUuid: null }, sessions: 1, firstTs: 1, lastTs: 2, ordinal: 1, organizationOrdinal: 1, organizations: 1, plan: 'plus' },
            { key: 'codex:none', owner: null, sessions: 1, firstTs: 3, lastTs: 4, ordinal: null, organizationOrdinal: null, organizations: 0, plan: null },
        ];
        const codex = renderFragments(view({ agent: 'codex', report: both({ accountsSeen: codexSeen, agent: 'codex' }) }));
        assert.deepStrictEqual(
            [codex.choices?.agent?.value, codex.choices?.account?.options.map(o => [o.value, o.label, o.group ?? null]), codex.body.includes('By agent'), codex.body.includes('data-sort-key="agent"')],
            ['codex', [['all', 'All accounts', null], ['codex:user-a/', 'Account 1 (Plus)', null], ['codex:none', 'Not recorded', null]], false, false],
        );
        assert.ok(codex.csv.notes.some(n => n.includes(', Codex only')));
        // A Codex history with no account has none to choose.
        assert.strictEqual(renderFragments(view({ agent: 'codex', report: both({ accountsSeen: [], agent: 'codex' }) })).choices?.account, null);
        const claude = renderFragments(view({ agent: 'claude-code', report: both({ ...accounts, agent: 'claude-code' }) }));
        assert.ok(claude.choices?.account !== null, "Claude Code's accounts are still offered");
        const empty = renderFragments(view({ agent: 'codex', report: both({ agent: 'codex', totals: emptyTotals(), sessions: [], limitWindows: [], coverage: { ...report().coverage, requests: 3 } }) }));
        assert.ok(empty.body.includes('No Codex request falls in this range.'), empty.body);
    });

    test("the off page says what each agent's reading reads and keeps, with a Turn On of its own; diagnostics turn the other on", () => {
        const off = text(renderFragments(view({ status: 'off', report: undefined, agentsOn: { 'claude-code': false, codex: false } })));
        for (const said of [
            'in the sessions and archived_sessions folders of its home (<code>~/.codex</code> by default)',
            "Codex's credentials, configuration, prompt history and databases are never opened",
            "each session record's path, size, file id and how far it was read, with a hash of the last 64 bytes read and its running totals there",
            'Never kept: prompts, responses, reasoning, tool inputs or output.',
        ]) {
            assert.ok(off.includes(said), said);
        }
        const on = text(renderFragments(view({ agentsOn: { 'claude-code': true, codex: false }, codexRoots: [] })));
        assert.ok(on.includes('Claude Code read · Codex off <button type="button" data-action="turnOn" data-agent="codex">Turn On</button>'));
        assert.ok(!on.includes("Where Codex's records are read from"));
        const codexOnly = text(
            renderFragments(view({ agentsOn: { 'claude-code': false, codex: true }, codexRoots: [{ path: '~/.codex', source: 'the default', exists: true }] })),
        );
        assert.ok(codexOnly.includes("Where Codex's records are read from") && !codexOnly.includes("Where Claude Code's records are read from") && !codexOnly.includes('Account names'));
        const noFolder = text(
            renderFragments(view({ status: 'no-roots', report: undefined, agentsOn: { 'claude-code': false, codex: true }, codexRoots: [{ path: '~/.codex', source: 'the default', exists: false }] })),
        );
        assert.ok(noFolder.includes('<h3>Codex</h3>') && noFolder.includes('data-action="chooseFolder" data-agent="codex"') && !noFolder.includes('<h3>Claude Code</h3>'));
    });

    test("the page asks for an agent as clicked, and an agent's Turn On and Choose Folder… name it", () => {
        const page = runPage(renderFragments(view({ report: both() })));
        page.clickOn({ agentFilter: 'codex' });
        page.clickOn({ action: 'turnOn', agent: 'codex' });
        page.clickOn({ action: 'chooseFolder', agent: 'claude-code' });
        page.clickOn({ action: 'refresh' });
        // Made in the page's own context: compared as the editor receives them.
        assert.deepStrictEqual(JSON.parse(JSON.stringify(page.posted.slice(1))), [
            { type: 'setAgent', agent: 'codex' },
            { type: 'turnOn', agent: 'codex' },
            { type: 'chooseFolder', agent: 'claude-code' },
            { type: 'refresh' },
        ]);
    });

    test('an agent chosen is pressed in place, and the filter is taken out alone as it goes, or replaced as it offers another agent', () => {
        const all = fakeButton({ agentFilter: 'all' }, true);
        const codex = fakeButton({ agentFilter: 'codex' }, false);
        const controls = fakeControls(null, [all, codex]);
        controls.agentGroup = controls.group();
        const first = renderFragments(view({ report: both() }));
        const page = runPage(first, { choices: controls });
        page.message(ORIGIN, renderFragments(view({ agent: 'codex', report: both({ agent: 'codex' }) })));
        assert.deepStrictEqual([all.getAttribute('aria-pressed'), codex.getAttribute('aria-pressed'), controls.rebuilt, controls.agentsShown], ['false', 'true', 0, 0]);
        page.message(ORIGIN, renderFragments(view({ report: report() })));
        assert.deepStrictEqual([controls.rebuilt, controls.agentGroup, controls.agentsShown], [0, null, 1], 'the filter went with the second agent, and was not taken away');
    });

    test("a model no record named is shown as not recorded, never by its placeholder's id", () => {
        const unnamed = report({ models: [{ model: '<unrecorded>', variant: null, totals: t }] });
        const body = renderFragments(view({ report: unnamed })).body;
        assert.ok(body.includes('Model not recorded') && !body.includes('&lt;unrecorded&gt;'));
    });

    test('the panel takes an agent it knows, and nothing else', () => {
        assert.deepStrictEqual(parsePanelMessage({ type: 'setAgent', agent: 'codex' }), { type: 'setAgent', agent: 'codex' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'setAgent', agent: 'all' }), { type: 'setAgent', agent: 'all' });
        assert.deepStrictEqual(parsePanelMessage({ type: 'chooseFolder', agent: 'claude-code' }), { type: 'chooseFolder', agent: 'claude-code' });
        for (const bad of [
            { type: 'setAgent', agent: 'gemini' },
            { type: 'setAgent', agent: '__proto__' },
            { type: 'turnOn' },
            { type: 'turnOn', agent: 'all' },
            { type: 'chooseFolder', agent: 1 },
        ]) {
            assert.strictEqual(parsePanelMessage(bad), undefined, JSON.stringify(bad));
        }
    });
});
