import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

import { escapeHtml } from '../../src/html';
import { emptyTotals, type UsageTotals } from '../../src/usage/aggregate';
import { UNRECORDED_MODEL } from '../../src/usage/modelIds';
import { parsePanelMessage } from '../../src/usage/panel';
import { cutPercent, renderFragments, renderUsagePage, type PanelFragments, type PanelView } from '../../src/usage/render';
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
        projects: [{ project: { kind: 'root', path: `/repo/${HOSTILE}` }, label: HOSTILE, sessions: 1, totals: t, models: [] }],
        sessions: [
            {
                provider: 'claude-code',
                sessionId: HOSTILE,
                project: { kind: 'root', path: `/repo/${HOSTILE}` },
                label: HOSTILE,
                accounts: ['none'],
                moreAccounts: 0,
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
        accounts: [{ key: 'none', provider: 'claude-code', owner: null, sessions: 1, totals: t, models: [], projects: [HOSTILE] }],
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
        ...overrides,
    };
}

const text = (f: PanelFragments) => f.controls + f.status + f.body + f.diagnostics;

interface FakeRow {
    values: Record<string, string>;
    getAttribute(name: string): string | null;
}

interface FakePage {
    classList: { contains(name: string): boolean };
    tBodies: { rows: FakeRow[]; appendChild(row: FakeRow): void }[];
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
function fakeStrip(id: string, initial: string | undefined, keys: string[], rows: Record<string, string>[], perPage = 10) {
    const pages: FakePage[] = [];
    const count = Math.max(1, Math.ceil(rows.length / perPage));
    for (let p = 0; p < count; p++) {
        const headers = keys.map(key => {
            const attributes: Record<string, string> = {};
            return { key, attributes, querySelector: () => ({ dataset: { sortKey: key } }), setAttribute: (name: string, value: string) => (attributes[name] = value) };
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
    rows.forEach((values, i) =>
        pages[Math.floor(i / perPage)].tBodies[0].rows.push({ values, getAttribute: name => values[name.replace(/^data-k-/, '')] ?? null }),
    );
    const strip = {
        id,
        dataset: { sort: initial, pageRows: String(perPage), rows: String(rows.length) },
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
        querySelectorAll: (selector: string) => (selector === 'th' ? pages.flatMap(page => page.headers) : []),
        /** Row labels, page by page, in the order shown. */
        pages: () => pages.map(page => page.tBodies[0].rows.map(r => r.values.label)),
        order: () => pages.flatMap(page => page.tBodies[0].rows.map(r => r.values.label)),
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

/** A list's pager as the page's script sees it; its line counts the times it is written. */
function fakePager(id: string) {
    const attributes: Record<string, Record<string, string>> = { previous: {}, next: {} };
    const output = {
        writes: 0,
        line: '',
        get textContent() {
            return this.line;
        },
        set textContent(value: string) {
            this.line = value;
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
    const written: string[] = [];
    const document = {
        activeElement: null as unknown,
        hasFocus: () => true,
        body: { classList: { contains: (name: string) => name === 'vscode-reduce-motion' && motion.vscodeReduced === true } },
        getElementById: (id: string) =>
            id === 'diagnostics'
                ? details.current
                : (strips.find(s => s.id === id) ?? {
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
                  }),
        querySelectorAll: (selector: string) => (selector === '.pages' ? strips : []),
        querySelector: (selector: string) => {
            const pager = /^nav\[data-pages="([^"]+)"\]$/.exec(selector);
            return found?.(selector) ?? (pager ? (pagers.find(p => p.dataset.pages === pager[1]) ?? null) : { focus: () => focused.push(selector) });
        },
        // Kept apart by phase: scrollend does not bubble, so only a listener
        // that captures it hears it from a strip.
        addEventListener: (name: string, fn: (e: unknown) => void, capture?: boolean) => (listeners[capture === true ? `${name} capture` : name] = fn),
    };
    const kept = { state: saved };
    const window = {
        origin: ORIGIN,
        scrollY: 0,
        scrolledTo: [] as number[],
        scrollTo(_x: number, y: number) {
            this.scrollY = y;
            this.scrolledTo.push(y);
        },
        addEventListener: (name: string, fn: (e: unknown) => void) => (listeners[`window:${name}`] = fn),
        matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' && motion.systemReduced === true }),
    };
    vm.runInNewContext(script, {
        acquireVsCodeApi: () => ({ postMessage: (m: { type: string }) => posted.push(m), getState: () => kept.state, setState: (state: unknown) => (kept.state = state) }),
        document,
        window,
        // A frame at once, as if it had come: no frame is left waiting, so 0, as none.
        requestAnimationFrame: (fn: () => void) => (fn(), 0),
        Intl,
    });
    return {
        posted,
        focused,
        written,
        details,
        document,
        window,
        /** What the page keeps for when it comes back: vscode.setState()'s last. */
        kept: () => kept.state as { scrollY?: number; sorts?: Record<string, unknown>; at?: Record<string, number>; diagnostics?: boolean } | undefined,
        /** The window scrolled by the reader: scroll, which the page listens for. */
        scroll: (y: number) => ((window.scrollY = y), listeners['window:scroll']?.({})),
        /** Diagnostics opened or closed: toggle, which does not bubble, fired at it. */
        toggle: () => listeners['toggle capture']?.({ target: details.current }),
        click: (target: unknown) => listeners.click({ target: { closest: () => target } }),
        /** A strip coming to rest after a swipe or a glide: scrollend, fired at the strip. */
        rest: (strip: FakeStrip) => listeners['scrollend capture']?.({ target: strip }),
        /** Focus landing on `target`: focusin, which bubbles. */
        focusIn: (target: unknown) => listeners.focusin?.({ target }),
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
    const element = () => ({ innerHTML: '', open: false, querySelector: () => null, querySelectorAll: () => [] });
    // Timers that run only when the test says time has passed.
    const timers = new Map<number, () => void>();
    let timer = 0;
    const document = {
        getElementById: (id: string) => (id === 'choices' && dom.choices ? dom.choices : element()),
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
        window: { origin: ORIGIN, scrollY: 0, scrollTo: () => undefined, addEventListener: (name: string, fn: (e: unknown) => void) => (listeners[`window:${name}`] = fn) },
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
        assert.ok(text(renderFragments(view({ historyDisabled: true }))).includes('CLAUDE_CODE_SKIP_PROMPT_HISTORY'));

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
        assert.strictEqual((reading.body.match(/<td class="num">≥1,278<\/td>/g) ?? []).length, 2, 'a project and a session');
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
        assert.ok(page(11_997_234_660, 239_749_843).includes('tokens processed · 98% cache reads, the conversation each request sends again · 3 requests'));
        assert.ok(page(996, 4).includes('· 99% cache reads'), 'rounded up to all of it');
        assert.ok(page(1, 999).includes('· under 1% cache reads'));
        assert.ok(!page(0, 1_000).includes('cache reads,'));
    });

    test("the cache reads' share is one figure, cut alike on the total's line and on its bar", () => {
        // Found in the README's GIF: today's 95.94% was 95% on the line and
        // 96% on the Cache read bar just below it.
        const shown = (cacheRead: number, rest: number) => {
            const body = renderFragments(view({ report: report({ totals: { ...totals(cacheRead + rest), input: rest, cacheRead } }) })).body;
            const line = /· ([^ ]+) cache reads, the conversation/.exec(body)?.[1];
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
            view({ report: report({ totals: whole, projects: [{ project: { kind: 'root', path: '/repo/a' }, label: 'a', sessions: 1, totals: part, models: [] }] }) }),
        ).body;
        assert.ok(body.includes('<td class="num">19.4%</td>'), 'the share rounded up');
        assert.ok(body.includes('99% of output was thinking'), 'the thinking share rounded up');
    });

    test('processed, never used, and cache reads explained', () => {
        const all = text(renderFragments(view({ report: report({ totals: { ...totals(1_278), input: 278, cacheRead: 1_000 } }) }))).toLowerCase();
        assert.ok(all.includes('tokens processed'));
        assert.ok(!/tokens used|used tokens/.test(all));
        assert.ok(all.includes('78% cache reads, the conversation each request sends again'));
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
        assert.deepStrictEqual(kept(), { scrollY: 640, sorts: { sessions: { key: 'label', ascending: true } }, at: { sessions: 1 }, diagnostics: true });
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
        assert.deepStrictEqual(JSON.parse(JSON.stringify(plain.kept())), { scrollY: 0, sorts: { sessions: { key: 'label', ascending: true } }, at: { sessions: 1 }, diagnostics: false });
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
        assert.strictEqual((body.match(/<table class="page"/g) ?? []).length, 4);
        assert.strictEqual((body.match(/data-sort-key="active"/g) ?? []).length, 3);
        assert.strictEqual((body.match(/<table class="page" inert>/g) ?? []).length, 2, 'a page out of view can be reached as rendered');
        assert.strictEqual((body.match(/<tr data-k-started/g) ?? []).length, 23);
        assert.ok(body.includes('<div class="pages" id="sessions" role="region" aria-label="Sessions" data-rows="23" data-page-rows="10" data-sort="processed" data-ascending="false">'));
        assert.ok(body.includes('<nav class="pager" data-pages="sessions" aria-label="Sessions, by page">'));
        assert.ok(body.includes('<output aria-live="polite">1–10 of 23</output>'));
        assert.ok(/data-page="previous"[^>]*aria-disabled="true"/.test(body) && !/data-page="next"[^>]*aria-disabled/.test(body));
        // Ten or fewer: one page, and no pager.
        const few = renderFragments(view({ report: report({ sessions: manySessions(10) }) })).body;
        assert.ok(!few.includes('<nav class="pager"'));
        assert.strictEqual((few.match(/<table class="page"/g) ?? []).length, 2);
        assert.ok(!few.includes(' inert'));
    });

    test('Usage limits reached lists the newest first, a page at a time', () => {
        const windows = Array.from({ length: 12 }, (_, i) => ({ provider: 'claude-code' as const, account: 'none', limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, i), date: '2026-10-09' }));
        const body = renderFragments(view({ report: report({ limitWindows: windows }) })).body;
        const newest = body.indexOf('refused from 2026-10-09 11:00');
        const oldest = body.indexOf('refused from 2026-10-09 00:00');
        assert.ok(newest !== -1 && oldest !== -1 && newest < oldest, 'not the newest first');
        assert.strictEqual((body.match(/<ul class="page plain-list"/g) ?? []).length, 2);
        assert.ok(body.includes('<ul class="page plain-list" inert>'));
        assert.ok(body.includes('<nav class="pager" data-pages="limits" aria-label="Usage limits reached, by page">'));
        assert.ok(body.includes('<output aria-live="polite">1–10 of 12</output>'));
    });

    test('the pager turns a list a page at a time, says which rows are in view, and stops at either end', () => {
        const rows = Array.from({ length: 23 }, (_, i) => ({ label: `r${i}`, processed: String(100 - i) }));
        const sessions = fakeStrip('sessions', 'processed', ['label', 'processed'], rows);
        const pager = fakePager('sessions');
        const page = livePage(renderFragments(view()), [sessions], [pager]);
        const state = () => [pager.output.textContent, pager.disabled('previous'), pager.disabled('next'), sessions.reachable()];
        assert.deepStrictEqual(state(), ['1–10 of 23', 'true', 'false', [0]]);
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

    test('a list with nothing to focus in it, Usage limits reached, keeps its focus across an update', () => {
        // Its strip is then itself a stop on Tab, and the arrow keys turn its pages.
        const page = livePage(renderFragments(view()), []);
        page.document.activeElement = { matches: (s: string) => s === '.pages[id]', id: 'limits', closest: () => null, getAttribute: () => null };
        page.update(renderFragments(view({ zone: 'UTC' })), []);
        assert.deepStrictEqual(page.focused, ['#limits']);
    });

    test("in a narrow panel only a project's name is cut, its title whole; every figure wraps", () => {
        const fragments = renderFragments(view({ report: report({ sessions: manySessions(12) }) }));
        const html = renderUsagePage('n0nce', "default-src 'none'", fragments);
        assert.ok(html.includes('table.page td.label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }'));
        assert.ok(html.includes('table.page td, table.page th button { overflow-wrap: anywhere; }'));
        assert.ok(!/table\.page td,[^{]*\{[^}]*nowrap/.test(html), 'a figure can be cut');
        // The project's cell is the one cut, and its title holds the whole name.
        assert.ok(fragments.body.includes(`<td class="label"><span title="${'p0'}">p0</span></td>`));
        assert.strictEqual((fragments.body.match(/<td class="label">/g) ?? []).length, 12 + 1, 'every project cell, of the sessions and of the projects');
        // Each list's strip is named, so that one with nothing focusable in it is named when Tab reaches it.
        for (const [id, name] of [['sessions', 'Sessions'], ['projects', 'Projects'], ['limits', 'Usage limits reached']]) {
            assert.ok(fragments.body.includes(`<div class="pages" id="${id}" role="region" aria-label="${name}"`), id);
        }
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

    test("a session's or a project's tokens name their models on hover, each with its share, cut", () => {
        const models = (shares: number[]) => shares.map((n, i) => ({ model: i === 0 ? HOSTILE : `claude-model-${i}`, variant: i === 0 ? '1m' : null, totals: totals(n) }));
        const session = { ...report().sessions[0], totals: totals(1_000), models: models([996, 4]) };
        const project = { ...report().projects[0], totals: totals(1_000), models: models([500, ...Array.from({ length: 9 }, () => 50)]) };
        const body = renderFragments(view({ report: report({ sessions: [session], projects: [project] }), modelLabel: id => (id === HOSTILE ? HOSTILE : id.toUpperCase()) })).body;
        // 99.6% is not all of it, and a transcript's model id is escaped.
        assert.ok(body.includes('title="&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp; (1m) 99%, CLAUDE-MODEL-1 0.4%">1,000</span>'), body);
        // Eight named, the rest counted.
        assert.ok(body.includes('CLAUDE-MODEL-7 5.0%, and 2 more">1,000</span>'), body);
        // A row with nothing to name has no title.
        const bare = renderFragments(view()).body;
        assert.ok(bare.includes('<td class="num">1,278</td>'));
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
                { key: `${A}/${ORG}`, provider: 'claude-code', owner: ownerA, sessions: 2, totals: half, models: [], projects: ['one', 'two'] },
                { key: `${B}/`, provider: 'claude-code', owner: ownerB, sessions: 1, totals: { ...t, processed: 300 }, models: [], projects: [HOSTILE] },
                { key: 'none', provider: 'claude-code', owner: null, sessions: 4, totals: { ...t, processed: 100 }, models: [], projects: ['old'] },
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
        assert.ok(body.includes(`a@example.com (${HOSTILE_ESCAPED})</span><span class="badge">signed in now</span>`), body);
        assert.ok(body.includes('>Account 2</span>') && body.includes('>Not recorded</span>'));
        // What tells them apart, below each: when it was used and in which projects.
        assert.ok(body.includes('<div class="account-hint">2026-10-01 – 2026-10-09 · one, two</div>'));
        assert.ok(body.includes(`<div class="account-hint">2026-10-03 – 2026-10-04 · ${HOSTILE_ESCAPED}</div>`));
        // The sessions that record none, told apart the same way.
        assert.ok(body.includes('<div class="account-hint">2026-09-01 – 2026-09-30 · old</div>'));
        // Its ids on hover, whole, as the setting keys names by them, and when it was used: its requests, or its limits where a session made none.
        assert.ok(body.includes(`Account ${ID_A}\nOrganization a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d\nUsed from 2026-10-01`));
        // A button to name each recorded account, by its agent, its id, its row's key and its name; none for the sessions that record none.
        assert.ok(body.includes(`data-action="nameAccount" data-agent="claude-code" data-account="${ID_A}" data-key="${KEY_A}" aria-label="Name a@example.com (${HOSTILE_ESCAPED})"`), body);
        assert.ok(body.includes(`data-action="nameAccount" data-agent="claude-code" data-account="${ID_B}" data-key="${ID_B}/" aria-label="Name Account 2"`));
        assert.strictEqual((body.match(/data-action="nameAccount"/g) ?? []).length, 2);
        // Why some record none: among the reasons, the Claude app, whose Claude Code writes no account record.
        assert.ok(body.includes('Not recorded, of Claude Code: sessions whose transcripts record no account, as those Claude Code wrote before it recorded accounts, from version 2.1.318 or so, in November 2026, those run from the Claude app,'));
        assert.ok(body.includes('and those Claude Code had deleted before this version first read them.'));
        // Of one agent's accounts alone, no word of the other's.
        assert.ok(!body.includes('A Codex account is'));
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

    test("a session's account is on hover and in Copy; a limit says whose it is once there are two; one account's export says which", () => {
        const both = accountsReport({
            limitWindows: [
                { provider: 'claude-code', account: KEY_A, limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 10), date: '2026-10-09' },
                { provider: 'claude-code', account: `${ID_B}/`, limitType: 'five_hour', resetsAt: null, hits: 2, firstTs: Date.UTC(2026, 9, 9, 11), date: '2026-10-09' },
            ],
        });
        const fragments = renderFragments(view({ report: both }));
        assert.ok(fragments.body.includes('\nAccount: Account 2"'), 'the session');
        assert.ok(fragments.body.includes('<li><span>Account 2: five hour limit, 2 requests refused from'));
        assert.ok(fragments.body.includes(`<li><span>a@example.com (${HOSTILE_ESCAPED}): five hour limit, 1 request refused`));
        assert.ok(fragments.body.includes('Each for its whole account, whichever project hit them'));
        assert.deepStrictEqual([fragments.copy.header.at(-1), fragments.copy.rows[0]?.at(-1)], ['account', 'Account 2']);
        assert.ok(fragments.copy.notes.some(n => n.startsWith("account is the account a session's requests were made with")));
        // A session resumed under another account names both, the first used first.
        const resumed = renderFragments(view({ report: accountsReport({ sessions: [{ ...both.sessions[0], accounts: [KEY_A, `${ID_B}/`] }] }) }));
        assert.ok(resumed.body.includes(`\nAccounts: a@example.com (${HOSTILE_ESCAPED}), then Account 2"`), 'the session resumed');
        const copied = resumed.copy.rows[0]?.at(-1) ?? '';
        assert.ok(copied.startsWith('a@example.com (') && copied.endsWith('; Account 2'), copied);
        // One account alone hit any, with others on the page: still whose.
        const one = renderFragments(view({ report: accountsReport({ limitWindows: [both.limitWindows[1]] }) }));
        assert.ok(one.body.includes('<li><span>Account 2: five hour limit') && one.body.includes('Each for its whole account'));
        // One account chosen, or a history of one: no need to say whose.
        const chosen = renderFragments(view({ account: `${ID_B}/`, report: accountsReport({ account: `${ID_B}/`, limitWindows: [both.limitWindows[1]] }) }));
        assert.ok(chosen.body.includes('<li><span>five hour limit') && chosen.body.includes('For the whole account, whichever project'));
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

    test("another agent's limit, of no account, names none, and makes no page of one account say whose", () => {
        const claude = { provider: 'claude-code' as const, account: `${ID_B}/`, limitType: 'five_hour', resetsAt: null, hits: 2, firstTs: Date.UTC(2026, 9, 9, 11), date: '2026-10-09' };
        const codex = { provider: 'codex' as const, account: null, limitType: 'five_hour', resetsAt: null, hits: 1, firstTs: Date.UTC(2026, 9, 9, 11, 30), date: '2026-10-09' };
        const both = accountsReport({ limitWindows: [claude, codex] });
        // One account seen: neither line says whose.
        const single = renderFragments(view({ report: { ...both, accountsSeen: both.accountsSeen.slice(1, 2) } })).body;
        assert.ok(single.includes('<li><span>five hour limit, 2 requests refused') && single.includes('For the whole account, whichever project'), single);
        // Two seen: Claude Code's says whose; Codex's names no account, not even as one not recorded.
        const two = renderFragments(view({ report: both })).body;
        assert.ok(two.includes('<li><span>Account 2: five hour limit, 2 requests refused'), two);
        assert.ok(two.includes('<li><span>five hour limit, 1 request refused'), two);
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
        const { body, controls } = renderFragments(view({ report: accountsReport(), givenNames: { [ID_A]: 'Work', [ID_B]: '<b>Old</b>' } }));
        assert.ok(body.includes(`>Work (${HOSTILE_ESCAPED})</span>`));
        assert.ok(body.includes(`Claude Code calls it a@example.com (${HOSTILE_ESCAPED})`));
        assert.ok(body.includes('>&lt;b&gt;Old&lt;/b&gt;</span>') && !body.includes('<b>Old</b>'));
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
        assert.ok(body.includes('>&lt; 1 min</span>') && !body.includes('>0 min<'));
        assert.ok(body.includes('>2 h 5 min</span>'));
        // From first to last stays at hand, on the cell.
        assert.ok(body.includes('title="Requests from 2026-10-09 10:00 to 2026-10-09 11:30"'));
        assert.ok(body.includes("Active is a session's time between requests in this range, its subagents' included, leaving out every pause of over 15 minutes"));
        assert.ok(!/>Span</.test(body) && !body.includes('first request to its last'));
        const active = fragments.copy.header.indexOf('active_minutes');
        assert.ok(active > 0);
        assert.deepStrictEqual(fragments.copy.rows.map(r => r[active]), ['0', '125']);
        assert.ok(fragments.copy.notes.some(n => n.startsWith('active_minutes is the time between')));
    });
});

suite('usage panel messages', () => {
    test('only the expected messages, with checked fields, are taken', () => {
        assert.deepStrictEqual(parsePanelMessage({ type: 'ready', zone: 'Europe/Rome' }), { type: 'ready', zone: 'Europe/Rome' });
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
        const body = renderFragments(view({ report: both({ sessions }) })).body;
        assert.ok(body.includes('<span title="160,000 → 12,000">1</span>'), body.slice(body.indexOf('Compactions'), body.indexOf('Compactions') + 200));
        assert.ok(!body.includes('? → ?') && /<td[^>]*>3<\/td>/.test(body));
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
        assert.ok(fragments.body.includes('data-sort-key="agent"') && fragments.body.includes('Codex session codex-thread'));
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
        assert.ok(codex.diagnostics.includes('41 requests from 2 files, since 2026-10-01 00:00') && codex.diagnostics.includes('7 malformed, 1 too long to read'), codex.diagnostics);
        assert.ok(codex.diagnostics.includes("2 requests dated more than a day after this machine's clock"), codex.diagnostics);
        assert.ok(codex.status.includes('newest record 2026-10-09 11:00'), codex.status);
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
        const page = renderFragments(view({ agent: 'codex', report: both({ agent: 'codex', accountsSeen, limitWindows: [both().limitWindows[1]] }) })).body;
        assert.ok(page.includes('For the whole account, whichever project hit them') && !page.includes('Each for its whole account'), page);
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
                { key: codexKey, provider: 'codex' as const, owner: codexOwner, sessions: 1, totals: totals(700), models: [], projects: [] },
                { key, provider: 'claude-code' as const, owner, sessions: 1, totals: totals(300), models: [], projects: [] },
            ],
            accountsSeen: [seen(key, owner, null, 1), seen('none', null, null, null), seen(codexKey, codexOwner, 'prolite', 1), seen('codex:none', null, null, null)],
        };
        const fragments = renderFragments(view({ report: both({ ...accounts, totals: totals(1_000) }), agentsOn: { 'claude-code': true, codex: true } }));
        const page = fragments.body;
        // 300 and 700 of every agent's 1,000, and whose each is.
        assert.ok(page.includes('>30.0%<') && page.includes('>70.0%<') && !page.includes('Shares are of'), page);
        assert.ok(page.includes('data-sort-key="agent"') && page.includes('data-k-agent="Codex"'));
        // Codex's, by its number and its plan as Codex names it; named in its own setting by its user's id; its ids and plan on hover.
        assert.ok(page.includes('>Account 1 (Pro 100)</span>'), page);
        assert.ok(page.includes(`data-action="nameAccount" data-agent="codex" data-account="${codexOwner.accountUuid}" data-key="${codexKey}"`), page);
        assert.ok(page.includes(`ChatGPT user ${codexOwner.accountUuid}\nWorkspace ${codexOwner.organizationUuid}\nPlan Pro 100, as Codex reported it as its newest thread began`), page);
        assert.ok(page.includes('<div class="account-hint">Pro 100 · '), page);
        assert.ok(page.includes('A Claude Code account is') && page.includes('A Codex account is the ChatGPT user and workspace a thread was created with'));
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
