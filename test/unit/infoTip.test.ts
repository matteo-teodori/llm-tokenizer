import * as assert from 'assert';
import * as vm from 'vm';

import { escapeHtml } from '../../src/html';
import { INFO_TIP_CSS, INFO_TIP_SCRIPT, infoButton, infoTip, type InfoKey } from '../../src/infoTip';

/** Every way a term could carry markup, in one. */
const HOSTILE = '<img src=x onerror=alert(1)>"\'&';

/** The terms the pages explain, one for every key: the type makes sure none is missing. */
const LABELS: Record<InfoKey, string> = {
    processed: 'tokens processed',
    limits: 'usage limits',
    accounts: 'accounts',
    active: 'Active',
    'not-recorded': 'Not recorded',
};
const KEYS = Object.keys(LABELS) as InfoKey[];

// ── A hand-made DOM ─────────────────────────────────────────────────────────
// Only what the tips' script and these tests use of one, run in node:vm as
// the page's script is in usageRender.test.ts. It is stricter than the DOM
// where the tips should never ask: a selector or a state it does not know
// throws, and so does showing a popover twice or hiding one that is closed.

/** A box as getBoundingClientRect gives it, in the viewport's pixels. */
interface Rect {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/** One compound selector: a tag, an id, classes, attributes and states. */
interface Compound {
    tag: string | null;
    id: string | null;
    classes: string[];
    attributes: [string, string | undefined][];
    states: string[];
}

function parseSelector(selector: string): Compound[] {
    return selector.split(',').map(part => {
        const text = part.trim();
        const compound: Compound = { tag: null, id: null, classes: [], attributes: [], states: [] };
        const piece = /([a-z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:([\w-]+)/y;
        while (piece.lastIndex < text.length) {
            const at = piece.lastIndex;
            const m = piece.exec(text);
            if (!m) {
                throw new Error(`a selector the fake DOM does not take: "${selector}", at ${at}`);
            }
            if (m[1] !== undefined) {
                compound.tag = m[1];
            } else if (m[2] !== undefined) {
                compound.classes.push(m[2]);
            } else if (m[3] !== undefined) {
                compound.id = m[3];
            } else if (m[4] !== undefined) {
                compound.attributes.push([m[4], m[5]]);
            } else {
                compound.states.push(m[6]);
            }
        }
        return compound;
    });
}

class FakeText {
    readonly nodeType = 3;
    parentNode: FakeElement | null = null;
    constructor(readonly data: string) {}
}

type Child = FakeElement | FakeText;

class FakeStyle {
    maxHeight = '';
    left = '';
    top = '';
    readonly properties = new Map<string, string>();
    setProperty(name: string, value: string): void {
        this.properties.set(name, value);
    }
}

function rootOf(element: FakeElement): FakeElement {
    return element.parentNode ? rootOf(element.parentNode) : element;
}

function descendants(element: FakeElement): FakeElement[] {
    return element.children.flatMap(child => [child, ...descendants(child)]);
}

class FakeElement {
    readonly nodeType = 1;
    readonly localName: string;
    readonly attributes = new Map<string, string>();
    childNodes: Child[] = [];
    parentNode: FakeElement | null = null;
    rect: Rect = { left: 0, right: 0, top: 0, bottom: 0 };
    /** Whether the page draws it: false as display: none makes it, a column given way. */
    drawn = true;
    offsetWidth = 0;
    clientWidth = 0;
    /** Its text's scroll, as a reader leaves it. */
    scrollTop = 0;
    private natural = 0;
    popoverOpen = false;
    readonly style = new FakeStyle();
    readonly classList: {
        add(...names: string[]): void;
        remove(...names: string[]): void;
        toggle(name: string, force?: boolean): boolean;
        contains(name: string): boolean;
    };
    readonly dataset: Record<string, string | undefined>;

    constructor(
        readonly owner: FakeDocument,
        tag: string,
        attributes: Record<string, string> = {},
    ) {
        this.localName = tag.toLowerCase();
        for (const [name, value] of Object.entries(attributes)) {
            this.attributes.set(name, value);
        }
        const classes = () => new Set((this.attributes.get('class') ?? '').split(/\s+/).filter(Boolean));
        const write = (names: Set<string>) => this.attributes.set('class', [...names].join(' '));
        this.classList = {
            add: (...names) => write(new Set([...classes(), ...names])),
            remove: (...names) => write(new Set([...classes()].filter(name => !names.includes(name)))),
            toggle: (name, force) => {
                const on = force ?? !classes().has(name);
                write(new Set([...classes()].filter(n => n !== name).concat(on ? [name] : [])));
                return on;
            },
            contains: name => classes().has(name),
        };
        const attribute = (name: string) => `data-${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
        this.dataset = new Proxy<Record<string, string | undefined>>({}, {
            get: (_target, name) => (typeof name === 'string' ? this.attributes.get(attribute(name)) : undefined),
            set: (_target, name, value) => {
                if (typeof name === 'string') {
                    this.attributes.set(attribute(name), value as string);
                }
                return true;
            },
        });
    }

    get tagName(): string {
        return this.localName.toUpperCase();
    }

    /**
     * As tall as its content, or, cut by its first child's max-height, as
     * that and a 1 px border. Laid out uncut, that child has nothing to
     * scroll, and Chromium puts its scroll back at the top.
     */
    get offsetHeight(): number {
        const body = this.firstElementChild;
        const cut = body?.style.maxHeight;
        if (body && !cut) {
            body.scrollTop = 0;
        }
        return cut ? Math.min(this.natural, parseFloat(cut) + 2) : this.natural;
    }

    set offsetHeight(value: number) {
        this.natural = value;
    }

    get id(): string {
        return this.attributes.get('id') ?? '';
    }

    get children(): FakeElement[] {
        return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
    }

    get firstElementChild(): FakeElement | null {
        return this.children[0] ?? null;
    }

    get textContent(): string {
        return this.childNodes.map(node => (node instanceof FakeText ? node.data : node.textContent)).join('');
    }

    set textContent(value: string) {
        this.childNodes.forEach(node => (node.parentNode = null));
        this.childNodes = [];
        if (value !== '') {
            this.append(new FakeText(value));
        }
    }

    get isConnected(): boolean {
        return rootOf(this) === this.owner.documentElement;
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }

    hasAttribute(name: string): boolean {
        return this.attributes.has(name);
    }

    append(...nodes: Child[]): this {
        for (const node of nodes) {
            node.parentNode = this;
            this.childNodes.push(node);
        }
        return this;
    }

    prepend(node: Child): void {
        node.parentNode = this;
        this.childNodes.unshift(node);
    }

    /** Out of the page: the DOM hides a popover it removes, and focus left in it goes back to the body, with no event. */
    remove(): void {
        if (!this.parentNode) {
            return;
        }
        this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this);
        this.parentNode = null;
        for (const element of [this, ...descendants(this)]) {
            element.popoverOpen = false;
        }
        if (this.contains(this.owner.activeElement)) {
            this.owner.activeElement = this.owner.body;
        }
    }

    contains(node: Child | null): boolean {
        for (let at: Child | null = node; at; at = at.parentNode) {
            if (at === this) {
                return true;
            }
        }
        return false;
    }

    matches(selector: string): boolean {
        return parseSelector(selector).some(
            c =>
                (c.tag === null || c.tag === this.localName) &&
                (c.id === null || c.id === this.id) &&
                c.classes.every(name => this.classList.contains(name)) &&
                c.attributes.every(([name, value]) => this.attributes.has(name) && (value === undefined || this.attributes.get(name) === value)) &&
                c.states.every(state => this.state(state)),
        );
    }

    closest(selector: string): FakeElement | null {
        return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null);
    }

    querySelectorAll(selector: string): FakeElement[] {
        return descendants(this).filter(element => element.matches(selector));
    }

    querySelector(selector: string): FakeElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    getBoundingClientRect(): Rect & { width: number } {
        return { ...this.rect, width: this.rect.right - this.rect.left };
    }

    /** Its boxes: one while the page draws it, none once it does not (display: none) or is not in the page. */
    getClientRects(): Rect[] {
        return this.drawn && this.isConnected ? [{ ...this.rect }] : [];
    }

    showPopover(): void {
        if (!this.hasAttribute('popover') || !this.isConnected || this.popoverOpen) {
            throw new Error(`showPopover() on #${this.id}, ${this.isConnected ? 'already showing' : 'not in the page'}`);
        }
        this.popoverOpen = true;
        this.owner.shown.push(this.id);
    }

    hidePopover(): void {
        if (!this.popoverOpen) {
            throw new Error(`hidePopover() on #${this.id}, not showing`);
        }
        this.popoverOpen = false;
        this.owner.hidden.push(this.id);
    }

    /** Focus, from the keyboard unless `visible` is false, as a click gives it, with the events the DOM fires. */
    focus(visible = true): void {
        if (!this.isConnected || this.closest('[inert]') || this.owner.activeElement === this) {
            return;
        }
        const from = this.owner.activeElement;
        this.owner.activeElement = this.owner.body;
        this.owner.dispatch('focusout', { target: from, relatedTarget: this });
        this.owner.activeElement = this;
        this.owner.focusVisible = visible;
        this.owner.dispatch('focusin', { target: this, relatedTarget: from });
    }

    private state(name: string): boolean {
        if (name === 'popover-open') {
            return this.popoverOpen;
        }
        if (name === 'focus-visible') {
            return this.owner.activeElement === this && this.owner.focusVisible;
        }
        throw new Error(`a state the fake DOM does not know: :${name}`);
    }
}

/** An event as the document's listeners hear it. */
interface FakeEvent {
    type: string;
    target: FakeElement;
    relatedTarget: FakeElement | null;
    pointerType?: string;
    detail?: number;
    stopped: boolean;
    stopPropagation(): void;
}

class FakeDocument {
    readonly documentElement: FakeElement;
    readonly body: FakeElement;
    activeElement: FakeElement;
    focusVisible = false;
    readonly listeners: { type: string; listener: (event: FakeEvent) => void; capture: boolean }[] = [];
    /** Every tip shown and hidden, by id, in order. */
    readonly shown: string[] = [];
    readonly hidden: string[] = [];

    constructor() {
        this.documentElement = new FakeElement(this, 'html');
        this.documentElement.clientWidth = 960;
        this.documentElement.rect = { left: 0, right: 960, top: 0, bottom: 0 };
        this.body = new FakeElement(this, 'body');
        this.documentElement.append(this.body);
        this.activeElement = this.body;
    }

    create(tag: string, attributes: Record<string, string> = {}): FakeElement {
        return new FakeElement(this, tag, attributes);
    }

    addEventListener(type: string, listener: (event: FakeEvent) => void, options?: boolean | { capture?: boolean }): void {
        this.listeners.push({ type, listener, capture: options === true || (typeof options === 'object' && options.capture === true) });
    }

    getElementById(id: string): FakeElement | null {
        return descendants(this.documentElement).find(element => element.id === id) ?? null;
    }

    /**
     * An event fired at `target` and heard on the document: by the listeners
     * that capture it, then by those it bubbles to, unless a handler of the
     * page's below the document stopped it on its way up.
     */
    dispatch(
        type: string,
        init: { target: FakeElement; relatedTarget?: FakeElement | null; pointerType?: string; detail?: number },
        how: { stoppedBelow?: boolean } = {},
    ): FakeEvent {
        const event: FakeEvent = {
            type,
            relatedTarget: null,
            stopped: false,
            stopPropagation() {
                this.stopped = true;
            },
            ...init,
        };
        for (const capture of how.stoppedBelow ? [true] : [true, false]) {
            for (const entry of this.listeners.filter(l => l.type === type && l.capture === capture)) {
                if (!event.stopped) {
                    entry.listener(event);
                }
            }
        }
        return event;
    }

    /** Focus going nowhere: into text that cannot take it, or to another window. */
    blur(): void {
        const from = this.activeElement;
        this.activeElement = this.body;
        this.dispatch('focusout', { target: from, relatedTarget: null });
    }
}

class FakeWindow {
    innerHeight = 700;
    scrollX = 0;
    scrollY = 1000;
    readonly listeners = new Map<string, (() => void)[]>();

    addEventListener(type: string, listener: () => void): void {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }

    fire(type: string): void {
        (this.listeners.get(type) ?? []).forEach(listener => listener());
    }
}

/** Timers and frames that run only when a test says time has passed. */
class FakeClock {
    private now = 0;
    private next = 1;
    private readonly timers = new Map<number, { at: number; run: () => void }>();
    private readonly frames = new Map<number, () => void>();

    readonly setTimeout = (run: () => void, ms: number): number => {
        this.timers.set(this.next, { at: this.now + ms, run });
        return this.next++;
    };

    readonly clearTimeout = (id: number | undefined): void => {
        if (id !== undefined) {
            this.timers.delete(id);
        }
    };

    readonly requestAnimationFrame = (run: () => void): number => {
        this.frames.set(this.next, run);
        return this.next++;
    };

    advance(ms: number): void {
        const until = this.now + ms;
        for (;;) {
            const due = [...this.timers].filter(([, t]) => t.at <= until).sort(([i, x], [j, y]) => x.at - y.at || i - j)[0];
            if (!due) {
                break;
            }
            this.timers.delete(due[0]);
            this.now = due[1].at;
            due[1].run();
        }
        this.now = until;
    }

    /** The frames waiting to be drawn. */
    get waiting(): number {
        return this.frames.size;
    }

    /** One animation frame: every callback waiting for it. */
    frame(): void {
        const runs = [...this.frames.values()];
        this.frames.clear();
        runs.forEach(run => run());
    }
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|#39);/g, (_entity, name: string) => ENTITIES[name]);

/**
 * Markup as the DOM would hold it, for the markup the module writes: tags
 * that pair, self-closing SVG shapes, void elements, double-quoted
 * attributes, and text. Anything else throws, so markup a browser would have
 * to repair fails the test.
 */
function parse(owner: FakeDocument, html: string): Child[] {
    const top = owner.create('template');
    const open = [top];
    const token = /<([a-zA-Z][\w-]*)((?:\s+[^\s"'=<>/]+(?:="[^"<]*")?)*)\s*(\/?)>|<\/([a-zA-Z][\w-]*)>|([^<]+)/y;
    while (token.lastIndex < html.length) {
        const at = token.lastIndex;
        const m = token.exec(html);
        if (!m) {
            throw new Error(`markup the parser does not take, at ${at}: ${html.slice(at, at + 40)}`);
        }
        const parent = open[open.length - 1];
        if (m[1] !== undefined) {
            const element = owner.create(m[1]);
            for (const a of m[2].matchAll(/([^\s"'=<>/]+)(?:="([^"]*)")?/g)) {
                assert.ok(!element.hasAttribute(a[1]), `${a[1]} twice on <${m[1]}>`);
                element.attributes.set(a[1], decode(a[2] ?? ''));
            }
            parent.append(element);
            if (m[3] !== '/' && !VOID.has(element.localName)) {
                open.push(element);
            }
        } else if (m[4] !== undefined) {
            assert.ok(open.length > 1 && parent.localName === m[4].toLowerCase(), `</${m[4]}> closes <${parent.localName}>`);
            open.pop();
        } else {
            parent.append(new FakeText(decode(m[5])));
        }
    }
    assert.strictEqual(open.length, 1, `<${open[open.length - 1].localName}> is never closed`);
    const nodes = [...top.childNodes];
    nodes.forEach(node => (node.parentNode = null));
    return nodes;
}

/** The one element `html` makes. */
function one(owner: FakeDocument, html: string): FakeElement {
    const nodes = parse(owner, html);
    assert.strictEqual(nodes.length, 1, html);
    const node = nodes[0];
    assert.ok(node instanceof FakeElement, html);
    return node;
}

function sized(element: FakeElement, width: number, height: number): FakeElement {
    element.offsetWidth = width;
    element.offsetHeight = height;
    return element;
}

// ── The script, run as a page runs it ───────────────────────────────────────

/** Where placeTip puts a tip. */
interface Spot {
    left: number;
    top: number;
    side: 'below' | 'above';
    height: number;
    cut: boolean;
    caret: number;
}

type PlaceTip = (at: Rect, size: { width: number; height: number }, view: { width: number; height: number }, edge: number, gap: number) => Spot;

interface Tips {
    press(button: FakeElement, event?: { detail: number }): void;
    again(): void;
    update(swap: () => void): void;
    hide(): void;
    escape(): boolean;
}

interface TipOptions {
    findAgain?: (button: FakeElement, key: string) => FakeElement | null;
    live?: () => FakeElement | null;
}

/** INFO_TIP_SCRIPT over a fake page: what it defines, with only the globals it uses. */
function load(doc: FakeDocument, win: FakeWindow, clock: FakeClock) {
    return vm.runInNewContext(`${INFO_TIP_SCRIPT}\n;({ placeTip, infoTips })`, {
        document: doc,
        window: win,
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        requestAnimationFrame: clock.requestAnimationFrame,
    }) as { placeTip: PlaceTip; infoTips(options?: TipOptions): Tips };
}

/** placeTip, as the page has it. */
const placeTip = load(new FakeDocument(), new FakeWindow(), new FakeClock()).placeTip;

const ACTIVE_TIP = '<p><b>Active</b> is a session’s time between requests,\n    its subagents’ included.</p>';
const ACTIVE_SAID = 'Active is a session’s time between requests, its subagents’ included.';

/**
 * A page with the module's own markup: the Active and Accounts (i)s, the Not
 * recorded (i) on its row and beside the account filter, another control,
 * their tips in a slot of their own, and the page's live region; its window
 * 960 by 700, scrolled 1000 px down.
 */
function page(options: { live?: false } = {}) {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    const clock = new FakeClock();
    const at = (element: FakeElement, left: number, top: number) => {
        element.rect = { left, right: left + 20, top, bottom: top + 20 };
        return element;
    };
    const a = at(one(doc, infoButton('active', LABELS.active)), 500, 300);
    const b = at(one(doc, infoButton('accounts', LABELS.accounts)), 100, 200);
    const row = at(one(doc, infoButton('not-recorded', LABELS['not-recorded'])), 200, 400);
    const filter = at(one(doc, infoButton('not-recorded', LABELS['not-recorded'])), 600, 40);
    const other = doc.create('button', { type: 'button', 'data-action': 'refresh' });
    const main = doc.create('main', { id: 'body' }).append(a, b, row, filter, other);
    const tipA = sized(one(doc, infoTip('active', ACTIVE_TIP)), 300, 80);
    const tipB = sized(one(doc, infoTip('accounts', '<p><b>An account</b> is the Claude account a request was made with.</p>')), 300, 80);
    const tipN = sized(one(doc, infoTip('not-recorded', '<p><b>Not recorded</b>: sessions whose transcripts record no account.</p>')), 300, 60);
    const slot = doc.create('div', { id: 'tips-slot' }).append(tipA, tipB, tipN);
    const live = doc.create('div', { id: 'live', class: 'sr-only', 'aria-live': 'polite' });
    doc.body.append(main, slot, live);
    const asked: [FakeElement, string][] = [];
    let finder = (button: FakeElement) => (button.isConnected ? button : null);
    const tips = load(doc, win, clock).infoTips({
        findAgain: (button, key) => {
            asked.push([button, key]);
            return finder(button);
        },
        live: () => (options.live === false ? null : live),
    });
    const bodyOf = (tip: FakeElement) => {
        const body = tip.firstElementChild;
        assert.ok(body && body.matches('.tip-body'));
        return body;
    };
    return {
        doc,
        win,
        clock,
        main,
        slot,
        live,
        a,
        b,
        row,
        filter,
        other,
        tipA,
        tipB,
        tipN,
        tips,
        asked,
        bodyOf,
        /** What the page's findAgain gives from now on. */
        find: (f: (button: FakeElement) => FakeElement | null) => (finder = f),
        /** A new (i) of a key, where an update would put it. */
        fresh: (key: InfoKey, left: number, top: number) => at(one(doc, infoButton(key, LABELS[key])), left, top),
        over: (target: FakeElement, pointerType = 'mouse') => doc.dispatch('pointerover', { target, pointerType }),
        out: (target: FakeElement, to: FakeElement | null, pointerType = 'mouse') => doc.dispatch('pointerout', { target, relatedTarget: to, pointerType }),
        down: (target: FakeElement, pointerType = 'mouse') => doc.dispatch('pointerdown', { target, pointerType }),
    };
}

// ── The tests ───────────────────────────────────────────────────────────────

suite('info tip markup', () => {
    test('an (i) is a button named after its term and described by its key’s tip, a manual popover with the tooltip role', () => {
        for (const key of KEYS) {
            const doc = new FakeDocument();
            const info = one(doc, infoButton(key, LABELS[key]));
            const tip = one(doc, infoTip(key, `<p>${escapeHtml(LABELS[key])}</p>`));
            assert.strictEqual(info.tagName, 'BUTTON', key);
            assert.strictEqual(info.getAttribute('type'), 'button', key);
            assert.ok(info.matches('button.info[data-info]'), key);
            assert.strictEqual(info.dataset.info, key);
            assert.strictEqual(info.getAttribute('aria-label'), `About ${LABELS[key]}`);
            assert.strictEqual(info.getAttribute('aria-describedby'), tip.id, key);
            assert.strictEqual(tip.id, `tip-${key}`);
            assert.strictEqual(tip.getAttribute('role'), 'tooltip', key);
            assert.strictEqual(tip.getAttribute('popover'), 'manual', key);
            // No aria-expanded: the tip is a description, not a region the (i) discloses.
            assert.ok(!info.hasAttribute('aria-expanded'), key);
        }
    });

    test("the term is escaped, so a label can carry no markup into the (i)'s name", () => {
        const html = infoButton('accounts', HOSTILE);
        assert.ok(html.includes(`aria-label="About ${escapeHtml(HOSTILE)}"`), html);
        assert.ok(!html.includes(HOSTILE), html);
        // It reads back as the words given.
        assert.strictEqual(one(new FakeDocument(), html).getAttribute('aria-label'), `About ${HOSTILE}`);
    });

    test('the glyph is drawn inline in the button’s colour, hidden from screen readers, with nothing for the CSP to load', () => {
        const info = one(new FakeDocument(), infoButton('active', LABELS.active));
        const svg = info.firstElementChild;
        assert.ok(svg);
        assert.strictEqual(svg.localName, 'svg');
        assert.strictEqual(info.children.length, 1);
        assert.strictEqual(svg.getAttribute('aria-hidden'), 'true');
        assert.strictEqual(svg.getAttribute('focusable'), 'false');
        // A circle, a dot and a stem, in currentColor.
        assert.deepStrictEqual(svg.children.map(shape => shape.localName), ['circle', 'circle', 'rect']);
        assert.deepStrictEqual(svg.children.map(shape => shape.getAttribute('fill') === 'currentColor' || shape.getAttribute('stroke') === 'currentColor'), [true, true, true]);
        // No image, font, link or url(): default-src 'none' would block it.
        assert.ok(!/<img|<image|<use|href|url\(|<text/.test(infoButton('active', LABELS.active)));
        // No words of its own: its name is its aria-label alone.
        assert.strictEqual(info.textContent, '');
    });

    test("a tip holds the host's markup as it is given, its body first, then the caret, hidden from screen readers", () => {
        const html = '<p><b>Cache reads</b> are the conversation each request sends again.</p><ul><li>one</li></ul>';
        const tip = one(new FakeDocument(), infoTip('processed', html));
        assert.strictEqual(infoTip('processed', html), `<div class="tip" id="tip-processed" role="tooltip" popover="manual"><div class="tip-body">${html}</div><span class="tip-caret" aria-hidden="true"></span></div>`);
        assert.deepStrictEqual(tip.children.map(child => child.getAttribute('class')), ['tip-body', 'tip-caret']);
        assert.strictEqual(tip.children[1].getAttribute('aria-hidden'), 'true');
        assert.strictEqual(tip.textContent, 'Cache reads are the conversation each request sends again.one');
    });

    test('ids stay unique with an (i) on every page of a list, and every (i) describes a tip that exists', () => {
        // Ported from the mockup's markup check: the Active header on every
        // page of Sessions, every other (i) once, and one tip for each key.
        const doc = new FakeDocument();
        const header = `<table class="page"><thead><tr><th>${infoButton('active', LABELS.active)}</th></tr></thead></table>`;
        const html =
            header.repeat(3) +
            KEYS.map(key => infoButton(key, LABELS[key])).join('') +
            KEYS.map(key => infoTip(key, `<p>${escapeHtml(LABELS[key])}</p>`)).join('');
        const all = parse(doc, html).flatMap(node => (node instanceof FakeElement ? [node, ...descendants(node)] : []));
        const ids = all.map(element => element.id).filter(Boolean);
        assert.deepStrictEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'an id repeated');
        const infos = all.filter(element => element.matches('.info'));
        assert.strictEqual(infos.length, 3 + KEYS.length);
        for (const info of infos) {
            const tip = all.find(element => element.id === info.getAttribute('aria-describedby'));
            assert.ok(tip, `no tip for ${info.getAttribute('aria-describedby')}`);
            assert.ok(tip.matches('[role="tooltip"][popover="manual"]'));
        }
    });

    test('no control inside a tip', () => {
        // Ported from the mockup's markup check: a tooltip never takes focus,
        // so whatever the host gives it, the tip adds no control of its own.
        for (const key of KEYS) {
            const tip = one(new FakeDocument(), infoTip(key, '<p><b>Term</b> means this.</p><ul><li>and this</li></ul>'));
            const controls = tip.querySelectorAll('button, a, input, select, textarea, [tabindex], [contenteditable]');
            assert.deepStrictEqual(controls.map(control => control.localName), [], key);
        }
    });

    test('an (i) in a header leaves its sort button first, and adds no words to the column’s name', () => {
        // Ported from the mockup's markup check, which reads the page: the
        // page names the th by its label, and sortOf() and applySort() read its
        // first button. The (i) is one button after it, with no sort key and
        // no text, so neither changes.
        const doc = new FakeDocument();
        const th = one(doc, `<th aria-label="Active"><span class="th-in"><button type="button" data-sort-key="active">Active</button>${infoButton('active', LABELS.active)}</span></th>`);
        const buttons = th.querySelectorAll('button');
        assert.strictEqual(buttons.length, 2, 'the (i) is one button');
        assert.strictEqual(th.querySelector('button'), buttons[0]);
        assert.strictEqual(buttons[0].dataset.sortKey, 'active');
        assert.ok(!buttons[1].hasAttribute('data-sort-key'));
        assert.strictEqual(th.textContent, 'Active');
    });
});

// ── CSS ─────────────────────────────────────────────────────────────────────

interface CssRule {
    /** The @media or @keyframes it is in, if any. */
    within: string | null;
    selector: string;
    declarations: Map<string, string>;
}

function cssRules(css: string): CssRule[] {
    const rules: CssRule[] = [];
    const blocks: string[] = [];
    let text = '';
    for (const piece of css.replace(/\/\*[\s\S]*?\*\//g, ' ').split(/([{}])/)) {
        if (piece === '{') {
            blocks.push(text.trim().replace(/\s+/g, ' '));
            text = '';
        } else if (piece === '}') {
            const prelude = blocks.pop();
            assert.ok(prelude !== undefined, 'a } with no {');
            if (!prelude.startsWith('@')) {
                const declarations = new Map(
                    text
                        .split(';')
                        .filter(d => d.trim())
                        .map(d => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim().replace(/\s+/g, ' ')] as [string, string]),
                );
                rules.push({ within: blocks.at(-1) ?? null, selector: prelude, declarations });
            }
            text = '';
        } else {
            text += piece;
        }
    }
    assert.deepStrictEqual(blocks, [], 'a { never closed');
    return rules;
}

suite('info tip CSS', () => {
    const rules = cssRules(INFO_TIP_CSS);
    const style = (selector: string, within: string | null = null) => {
        const found = rules.filter(rule => rule.selector === selector && rule.within === within);
        assert.ok(found.length > 0, `no rule for ${selector}${within ? ` in ${within}` : ''}`);
        return new Map(found.flatMap(rule => [...rule.declarations]));
    };
    const HC = ':is(.vscode-high-contrast, .vscode-high-contrast-light)';

    test('can be put in a style block whole', () => {
        assert.ok(!/<\/style/i.test(INFO_TIP_CSS));
        assert.ok(rules.length > 20);
        assert.ok(style('.sr-only').has('clip-path'), 'the live region’s');
    });

    test('the (i): 20 px, muted at rest, the toolbar’s fills on hover, open and kept, and an inset focus ring', () => {
        const info = style('.info');
        assert.deepStrictEqual([info.get('width'), info.get('height'), info.get('color'), info.get('border-radius')], ['20px', '20px', 'var(--ink-muted)', '5px']);
        assert.strictEqual(style('.info svg').get('width'), '14px');
        const open = style('.info:hover, .info.is-open');
        assert.strictEqual(open.get('color'), 'var(--vscode-icon-foreground, var(--ink))');
        assert.match(open.get('background') ?? '', /^var\(--vscode-toolbar-hoverBackground, /);
        assert.match(style('.info.is-pinned').get('background') ?? '', /^var\(--vscode-toolbar-activeBackground, /);
        const focus = style('.info:focus-visible');
        assert.deepStrictEqual([focus.get('outline'), focus.get('outline-offset')], ['1px solid var(--vscode-focusBorder)', '-1px']);
    });

    test('the tip: the editor hover’s colours, shadow, type and corners, and a heavier edge kept open', () => {
        const tip = style('.tip');
        assert.strictEqual(tip.get('color'), 'var(--vscode-editorHoverWidget-foreground, var(--ink))');
        assert.strictEqual(tip.get('background'), 'var(--vscode-editorHoverWidget-background, var(--surface))');
        assert.strictEqual(tip.get('border'), '1px solid var(--vscode-editorHoverWidget-border, var(--hairline))');
        assert.strictEqual(tip.get('box-shadow'), '0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36))');
        assert.deepStrictEqual([tip.get('border-radius'), tip.get('font-size'), tip.get('line-height')], ['3px', '13px', '19px']);
        assert.strictEqual(tip.get('max-width'), 'var(--tip-widest, min(340px, calc(100vw - 16px)))');
        // In the top layer, placed in the document's coordinates; its text can be selected.
        assert.deepStrictEqual([tip.get('position'), tip.get('user-select')], ['absolute', 'text']);
        // Each over Chromium's own [popover] rule (inset 0, auto margins, 0.25em padding, fit-content, overflow
        // auto), which would clip the caret, size the tip by where it last was, and leave no room for the cut.
        assert.deepStrictEqual(
            [tip.get('inset'), tip.get('margin'), tip.get('padding'), tip.get('width'), tip.get('overflow')],
            ['auto', '0', '0', 'max-content', 'visible'],
        );
        const body = style('.tip-body');
        assert.deepStrictEqual([body.get('padding'), body.get('overflow-y')], ['6px 10px', 'auto']);
        assert.strictEqual(style('.tip-body p + p, .tip-body p + ul').get('margin-top'), '6px');
        assert.strictEqual(style('.tip-body ul').get('padding-left'), '18px');
        assert.strictEqual(style('.tip-body b').get('font-weight'), '600');
        assert.strictEqual(style('.tip.pinned').get('outline'), '1px solid var(--vscode-editorHoverWidget-border, var(--hairline))');
        const caret = style('.tip-caret');
        assert.deepStrictEqual([caret.get('width'), caret.get('height'), caret.get('transform')], ['8px', '8px', 'rotate(45deg)']);
        assert.strictEqual(style('.tip[data-side="below"] .tip-caret').get('top'), '-5px');
        assert.strictEqual(style('.tip[data-side="above"] .tip-caret').get('bottom'), '-5px');
    });

    test('high contrast: outlines where the theme has no fills, solid once kept, and no shadow', () => {
        const open = style(`${HC} .info:hover, ${HC} .info.is-open`);
        assert.strictEqual(open.get('background'), 'none');
        assert.strictEqual(open.get('outline'), '1px dashed var(--vscode-toolbar-hoverOutline, var(--vscode-contrastActiveBorder))');
        assert.strictEqual(style(`${HC} .info.is-pinned`).get('outline-style'), 'solid');
        // Focused, a solid ring, over the dashed outline its tip open would give it.
        assert.strictEqual(style(`${HC} .info:focus-visible`).get('outline'), '1px solid var(--vscode-focusBorder)');
        // widget.shadow is undefined there, so the fallback shadow would show.
        assert.strictEqual(style(`${HC} .tip`).get('box-shadow'), 'none');
    });

    test('forced colors: system colours, and no caret', () => {
        const forced = '@media (forced-colors: active)';
        assert.deepStrictEqual([style('.tip', forced).get('border-color'), style('.tip', forced).get('box-shadow')], ['CanvasText', 'none']);
        assert.strictEqual(style('.tip-caret', forced).get('display'), 'none');
        assert.strictEqual(style('.info:hover, .info.is-open', forced).get('outline'), '1px solid Highlight');
    });

    test('the 100 ms fade-in is left out under reduced motion, VS Code’s or the system’s', () => {
        const animated = rules.filter(rule => rule.declarations.has('animation'));
        assert.deepStrictEqual(
            animated.map(rule => [rule.within, rule.selector, rule.declarations.get('animation')]),
            [['@media (prefers-reduced-motion: no-preference)', 'body:not(.vscode-reduce-motion) .tip:popover-open', 'tip-in 100ms linear']],
        );
        assert.strictEqual(style('from', '@keyframes tip-in').get('opacity'), '0');
    });
});

// ── Placement ───────────────────────────────────────────────────────────────

suite('placeTip', () => {
    // Ported from the mockup's checks, then the edges they leave out.
    test('centred under its (i) on a wide page, below it by the caret’s gap', () => {
        const p = placeTip({ left: 500, right: 520, top: 300, bottom: 320 }, { width: 300, height: 100 }, { width: 960, height: 700 }, 8, 7);
        assert.deepStrictEqual([p.left, p.top, p.side, p.cut, p.caret], [360, 327, 'below', false, 150]);
    });

    test('at the right edge of a 360 px webview it keeps 8 px, its caret still on the (i)', () => {
        const p = placeTip({ left: 326, right: 346, top: 100, bottom: 120 }, { width: 344, height: 200 }, { width: 360, height: 640 }, 8, 7);
        assert.deepStrictEqual([p.left, p.caret], [8, 328]);
        const q = placeTip({ left: 326, right: 346, top: 100, bottom: 120 }, { width: 400, height: 200 }, { width: 360, height: 640 }, 8, 7);
        assert.strictEqual(q.left, 8, 'wider than the page: cut to it');
        assert.strictEqual(q.caret, 328);
        // Cut to the page less 8 px a side, its caret kept off that width's corner.
        const s = placeTip({ left: 340, right: 360, top: 100, bottom: 120 }, { width: 400, height: 200 }, { width: 360, height: 640 }, 8, 7);
        assert.deepStrictEqual([s.left, s.caret], [8, 334]);
        // Narrower than the page, near its right edge: 8 px from it, the caret kept off the corner.
        const r = placeTip({ left: 340, right: 356, top: 100, bottom: 120 }, { width: 200, height: 100 }, { width: 360, height: 640 }, 8, 7);
        assert.deepStrictEqual([r.left, r.caret], [152, 190]);
    });

    test('at the left edge it keeps 8 px, the caret kept off the corner', () => {
        const p = placeTip({ left: 0, right: 20, top: 100, bottom: 120 }, { width: 300, height: 100 }, { width: 960, height: 700 }, 8, 7);
        assert.deepStrictEqual([p.left, p.caret], [8, 10]);
    });

    test('near the bottom it flips above; with no room either side it is cut to the larger, and a tie goes below', () => {
        const p = placeTip({ left: 100, right: 120, top: 600, bottom: 620 }, { width: 300, height: 150 }, { width: 960, height: 700 }, 8, 7);
        assert.deepStrictEqual([p.side, p.top, p.cut], ['above', 443, false]);
        const q = placeTip({ left: 100, right: 120, top: 160, bottom: 180 }, { width: 300, height: 400 }, { width: 960, height: 320 }, 8, 7);
        assert.deepStrictEqual([q.side, q.height, q.top, q.cut], ['above', 145, 8, true]);
        const r = placeTip({ left: 100, right: 120, top: 150, bottom: 170 }, { width: 300, height: 400 }, { width: 960, height: 320 }, 8, 7);
        assert.deepStrictEqual([r.side, r.height, r.top, r.cut], ['below', 135, 177, true], 'a tie goes below');
    });

    test('a tip that fits below goes below, though there is more room above', () => {
        const p = placeTip({ left: 100, right: 120, top: 500, bottom: 520 }, { width: 300, height: 100 }, { width: 960, height: 700 }, 8, 7);
        assert.deepStrictEqual([p.side, p.top, p.cut], ['below', 527, false]);
    });

    test('however short the panel, a cut tip keeps 48 px', () => {
        const p = placeTip({ left: 100, right: 120, top: 40, bottom: 60 }, { width: 300, height: 200 }, { width: 960, height: 100 }, 8, 7);
        assert.deepStrictEqual([p.side, p.height, p.top, p.cut], ['below', 48, 67, true]);
    });
});

// ── Behaviour ───────────────────────────────────────────────────────────────

suite('info tips: hover', () => {
    test('a tip opens 300 ms after the pointer enters its (i), and stays while the pointer crosses onto it', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, false, 'open before the delay');
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, true);
        assert.ok(t.a.classList.contains('is-open') && !t.a.classList.contains('is-pinned'));
        assert.ok(!t.tipA.classList.contains('pinned'));
        // Off the (i), across the caret's gap, onto the tip within the grace.
        t.out(t.a, t.doc.body);
        t.over(t.doc.body);
        t.clock.advance(200);
        t.over(t.bodyOf(t.tipA));
        t.clock.advance(500);
        assert.strictEqual(t.tipA.popoverOpen, true, 'closed while the pointer was on it');
        t.out(t.bodyOf(t.tipA), t.doc.body);
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, true, 'closed before the grace was out');
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.ok(!t.a.classList.contains('is-open'));
    });

    test('the grace runs from leaving the (i), not from each thing the pointer crosses after', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.out(t.a, t.main);
        t.over(t.main);
        t.clock.advance(150);
        t.over(t.doc.body);
        t.clock.advance(150);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('leaving the (i) before the delay opens nothing', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(150);
        t.out(t.a, t.doc.body);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('moving within the (i) does not start the delay again', () => {
        const t = page();
        const glyph = t.a.firstElementChild;
        assert.ok(glyph);
        t.over(t.a);
        t.clock.advance(150);
        t.out(t.a, glyph);
        t.over(glyph);
        t.clock.advance(150);
        assert.strictEqual(t.tipA.popoverOpen, true);
    });

    test('the pointer coming back to its (i) within the grace keeps the tip', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.out(t.a, t.doc.body);
        t.clock.advance(200);
        t.over(t.a);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true);
    });

    test('from one (i) to the next while a tip shows: the next at once, one tip at a time', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.out(t.a, t.b);
        t.over(t.b);
        assert.strictEqual(t.tipB.popoverOpen, true);
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.ok(!t.a.classList.contains('is-open') && t.b.classList.contains('is-open'));
        assert.deepStrictEqual([t.doc.shown, t.doc.hidden], [['tip-active', 'tip-accounts'], ['tip-active']]);
    });

    test('a pen hovers as a mouse does', () => {
        const t = page();
        t.over(t.a, 'pen');
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.out(t.a, t.doc.body, 'pen');
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('touch has no hover: a tap keeps the tip, and lifting the finger does not close it', () => {
        const t = page();
        t.over(t.a, 'touch');
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.tips.press(t.a, { detail: 1 });
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.out(t.a, null, 'touch');
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true);
        // A tap anywhere else closes it.
        t.down(t.doc.body, 'touch');
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a finger leaving an (i) is not the mouse leaving it: a tip the mouse holds stays', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.out(t.a, null, 'touch');
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true);
    });

    test('onto the other (i) of its key, the tip moves there, and leaves with the pointer', () => {
        const t = page();
        t.over(t.row);
        t.clock.advance(300);
        t.out(t.row, t.filter);
        t.over(t.filter);
        assert.ok(t.tipN.popoverOpen && t.filter.classList.contains('is-open') && !t.row.classList.contains('is-open'));
        assert.strictEqual(t.tipN.style.left, '460px');
        t.out(t.filter, t.doc.body);
        t.clock.advance(300);
        assert.strictEqual(t.tipN.popoverOpen, false);
    });
});

suite('info tips: waiting out the delay', () => {
    test('the pointer leaving one (i), or focus leaving one, cancels no tip waiting on another', () => {
        const t = page();
        t.over(t.b);
        t.a.focus();
        t.out(t.b, t.doc.body);
        t.clock.advance(300);
        assert.ok(t.tipA.popoverOpen, 'the pointer leaving another (i) cancelled it');
        t.tips.hide();
        t.over(t.b);
        t.clock.advance(100);
        t.other.focus();
        // Due 300 ms after the pointer came: neither cancelled nor started again.
        t.clock.advance(200);
        assert.ok(t.tipB.popoverOpen, 'focus leaving another (i) cancelled it');
    });

    test('the pointer leaving an (i) leaves the tip its keyboard focus waits for, and focus leaving leaves the one the pointer waits for', () => {
        const t = page();
        t.over(t.a);
        t.a.focus();
        t.out(t.a, t.doc.body);
        t.clock.advance(300);
        assert.ok(t.tipA.popoverOpen, 'the pointer leaving cancelled the tip focus waited for');
        t.tips.hide();
        // Focus from a click, which opens nothing; the pointer back on it; then Tab away.
        t.b.focus(false);
        t.over(t.b);
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(200);
        assert.ok(t.tipB.popoverOpen, 'focus leaving cancelled the tip the pointer waited for');
    });

    test('the pointer crossing another (i) leaves the tip keyboard focus waits for', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(100);
        t.over(t.b);
        t.clock.advance(50);
        t.out(t.b, t.doc.body);
        t.over(t.doc.body);
        t.clock.advance(1000);
        assert.strictEqual(t.doc.activeElement, t.a);
        assert.ok(t.tipA.popoverOpen, 'keyboard focus on its (i), and its tip never opened');
        assert.ok(!t.tipB.popoverOpen);
    });

    test('a hover tip closing at the end of its grace leaves the tip keyboard focus waits for on another (i)', () => {
        const t = page();
        t.over(t.b);
        t.clock.advance(300);
        assert.ok(t.tipB.popoverOpen);
        t.out(t.b, t.doc.body);
        t.over(t.doc.body);
        // Tab onto the other (i) within the grace: its tip is due after the grace is out.
        t.clock.advance(100);
        t.a.focus();
        t.clock.advance(1000);
        assert.ok(!t.tipB.popoverOpen);
        assert.strictEqual(t.doc.activeElement, t.a);
        assert.ok(t.tipA.popoverOpen, 'keyboard focus on its (i), and its tip never opened');
    });

    test('keyboard focus gone before its tip opened, the pointer resting on an (i) all along: that tip opens 300 ms later', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(100);
        // Onto the (i) whose tip focus waits for: the pointer's wait is the same one.
        t.over(t.a);
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, true, 'the pointer rested on its (i), and its tip never opened');
        t.tips.hide();
        // Or onto another (i), which the keyboard's wait stood in for.
        t.a.focus();
        t.clock.advance(100);
        t.over(t.b);
        t.other.focus();
        t.clock.advance(300);
        assert.ok(t.tipB.popoverOpen && !t.tipA.popoverOpen);
    });

    test('the pointer gone from the panel off an (i), focus leaving another opens nothing for the one it left', () => {
        const t = page();
        t.over(t.b);
        t.clock.advance(100);
        t.out(t.b, null);
        t.a.focus();
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(1000);
        assert.ok(!t.tipA.popoverOpen && !t.tipB.popoverOpen);
    });

    test('a tip closed as focus leaves its (i) is not opened again by the pointer resting there', () => {
        const t = page();
        t.over(t.a);
        t.a.focus(false);
        t.tips.press(t.a, { detail: 1 });
        t.other.focus();
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false, 'Tab away from a kept tip, and it came back under the pointer');
    });

    test('a tip the reader closed does not come back under the pointer resting on its (i) when Tab moves focus on', () => {
        for (const close of ['its (i) again', 'Escape'] as const) {
            const t = page();
            t.over(t.a);
            t.a.focus(false);
            t.tips.press(t.a, { detail: 1 });
            if (close === 'Escape') {
                assert.strictEqual(t.tips.escape(), true);
            } else {
                t.tips.press(t.a, { detail: 1 });
            }
            assert.strictEqual(t.tipA.popoverOpen, false, close);
            t.other.focus();
            t.clock.advance(1000);
            assert.strictEqual(t.tipA.popoverOpen, false, `closed by ${close}, and back after a Tab`);
        }
        // Nor does the tip of another (i) the pointer rests on, once a keyboard tip is dismissed and focus moves on.
        const t = page();
        t.over(t.b);
        t.a.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tips.escape(), true);
        t.other.focus();
        t.clock.advance(1000);
        assert.ok(!t.tipA.popoverOpen && !t.tipB.popoverOpen);
    });

    test('a hover tip moving on to another (i) leaves the tip keyboard focus waits for to open on time, and to stay while focus does', () => {
        for (const onto of ['another', 'the focused'] as const) {
            const t = page();
            t.over(t.a);
            t.clock.advance(300);
            t.out(t.a, t.doc.body);
            // Tab onto an (i) while the hover tip's grace runs; the pointer then reaches an (i), and its tip shows at once.
            t.row.focus();
            t.clock.advance(80);
            const target = onto === 'another' ? t.b : t.row;
            t.over(target);
            assert.ok(target === t.b ? t.tipB.popoverOpen : t.tipN.popoverOpen, onto);
            t.out(target, t.doc.body);
            t.clock.advance(1000);
            assert.strictEqual(t.doc.activeElement, t.row);
            assert.ok(t.tipN.popoverOpen && !t.tipB.popoverOpen, `the pointer onto ${onto} (i): the focused (i)'s tip lost`);
        }
    });

    test("the pointer's wait the keyboard's took the place of comes back when focus leaves before the keyboard's tip opened", () => {
        const t = page();
        t.over(t.b);
        t.clock.advance(100);
        t.a.focus();
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(299);
        assert.ok(!t.tipB.popoverOpen);
        t.clock.advance(1);
        assert.ok(t.tipB.popoverOpen && !t.tipA.popoverOpen, "the pointer's tip lost to the keyboard's wait");
    });

    test('a tip the reader closed stays closed when Tab passes another (i) on its way, the pointer resting all the while', () => {
        const t = page();
        t.over(t.a);
        t.a.focus(false);
        t.tips.press(t.a, { detail: 1 });
        t.tips.press(t.a, { detail: 1 });
        // Onto another (i), and on before its tip opened: its wait stood in for no hover wait.
        t.b.focus();
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(1000);
        assert.ok(!t.tipA.popoverOpen && !t.tipB.popoverOpen);
    });

    test('focus gone before the delay, the pointer then on the (i): its tip opens 300 ms after the pointer came', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(100);
        t.other.focus();
        t.over(t.a);
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, true);
    });
});

suite('info tips: kept open', () => {
    test('a click keeps it: the pointer leaving does not close it, nor a press on the tip or its (i); a press elsewhere does', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        assert.strictEqual(t.tipA.popoverOpen, true);
        assert.ok(t.tipA.classList.contains('pinned') && t.a.classList.contains('is-pinned') && t.a.classList.contains('is-open'));
        t.out(t.a, t.doc.body);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.down(t.bodyOf(t.tipA));
        assert.strictEqual(t.tipA.popoverOpen, true, 'a press on the tip, to select its text, closed it');
        t.down(t.a);
        assert.strictEqual(t.tipA.popoverOpen, true, 'its own (i): the click is the one to decide');
        t.down(t.doc.body);
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.ok(!t.tipA.classList.contains('pinned') && !t.a.classList.contains('is-pinned'));
    });

    test('a hovered tip, clicked, is kept; clicked again, closed', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.tips.press(t.a, { detail: 1 });
        assert.ok(t.tipA.popoverOpen && t.tipA.classList.contains('pinned') && t.a.classList.contains('is-pinned'));
        t.tips.press(t.a, { detail: 1 });
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.ok(!t.a.classList.contains('is-open'));
    });

    test('another (i) pressed: the kept tip closes, and the other is kept', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        t.down(t.b);
        assert.strictEqual(t.tipA.popoverOpen, false, 'a press on another (i) left the kept tip open');
        t.tips.press(t.b, { detail: 1 });
        assert.ok(t.tipB.popoverOpen && t.tipB.classList.contains('pinned'));
        // Straight from one to the other, the press alone.
        t.tips.press(t.a, { detail: 1 });
        assert.ok(t.tipA.popoverOpen && !t.tipB.popoverOpen);
        assert.ok(!t.b.classList.contains('is-open') && !t.tipB.classList.contains('pinned'));
    });

    test('a kept tip stays while another (i) is hovered or focused', () => {
        const t = page();
        t.a.focus(false);
        t.tips.press(t.a, { detail: 1 });
        // A press into the tip's text: focus goes nowhere, and the tip stays.
        t.doc.blur();
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.over(t.b);
        t.clock.advance(1000);
        assert.ok(t.tipA.popoverOpen && !t.tipB.popoverOpen, 'hovering another (i) took it');
        t.b.focus();
        t.clock.advance(1000);
        assert.ok(t.tipA.popoverOpen && !t.tipB.popoverOpen, 'focusing another (i) took it');
        t.other.focus();
        assert.ok(t.tipA.popoverOpen, 'focus leaving another (i) closed it');
    });

    test('a kept tip closes when focus moves from its (i) to another control', () => {
        const t = page();
        t.a.focus(false);
        t.tips.press(t.a, { detail: 1 });
        t.other.focus();
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a press on the other (i) of its key leaves the kept tip open, for the click to move it there', () => {
        const t = page();
        t.tips.press(t.row, { detail: 1 });
        t.down(t.filter);
        assert.ok(t.tipN.popoverOpen, 'the press closed it before the click');
        t.tips.press(t.filter, { detail: 1 });
        assert.ok(t.tipN.popoverOpen && t.filter.classList.contains('is-pinned') && !t.row.classList.contains('is-open'));
        assert.deepStrictEqual(t.doc.hidden, [], 'hidden and shown again, fading in again');
    });

    test('the same tip on another (i) of its key: pressed there, it moves there', () => {
        const t = page();
        t.tips.press(t.row, { detail: 1 });
        t.tips.press(t.filter, { detail: 1 });
        assert.ok(t.tipN.popoverOpen && t.filter.classList.contains('is-pinned'));
        assert.ok(!t.row.classList.contains('is-open'));
        // Under the filter's (i), at 600 + 10, and kept: its (i) again closes it.
        assert.strictEqual(t.tipN.style.left, '460px');
        t.tips.press(t.filter, { detail: 1 });
        assert.strictEqual(t.tipN.popoverOpen, false);
    });
});

suite('info tips: keyboard', () => {
    /** The page drawing the (i) again, outside an update, and putting focus back on it. */
    function drawnAgain(t: ReturnType<typeof page>) {
        const fresh = t.fresh('active', 500, 300);
        t.a.remove();
        t.main.append(fresh);
        fresh.focus();
        return fresh;
    }

    test('focus opens it after 300 ms; Enter keeps it and says it; Escape closes it and is taken; focus does not reopen it until it has left', () => {
        // Ported from the mockup's check, with Escape through escape(), as the page's one keydown listener calls it.
        const t = page();
        t.a.focus();
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.tips.press(t.a, { detail: 0 });
        assert.ok(t.tipA.classList.contains('pinned'));
        t.clock.advance(150);
        assert.strictEqual(t.live.textContent, ACTIVE_SAID);
        assert.strictEqual(t.tips.escape(), true, 'Escape would go on to the editor');
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.strictEqual(t.live.textContent, '');
        const fresh = drawnAgain(t);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false, 'reopened by focus after Escape');
        t.other.focus();
        fresh.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, true, 'not reopened once focus left and came back');
    });

    test('Escape’s dismissal ends when an update takes focus off its (i): focus coming back opens it again', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tips.escape(), true);
        t.find(() => null);
        t.tips.update(() => t.a.remove());
        assert.strictEqual(t.doc.activeElement, t.doc.body);
        const fresh = t.fresh('active', 500, 300);
        t.main.append(fresh);
        fresh.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, true, 'focus left the dismissed (i) with the update, and coming back opened nothing');
    });

    test('Escape with no tip open is the editor’s', () => {
        const t = page();
        assert.strictEqual(t.tips.escape(), false);
    });

    test('Escape cancels a tip still waiting to open, and still leaves the key to the editor', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(100);
        assert.strictEqual(t.tips.escape(), false);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('Escape on a hovered tip while focus is elsewhere does not keep focus from opening it later', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        assert.strictEqual(t.tips.escape(), true);
        assert.strictEqual(t.tipA.popoverOpen, false);
        t.a.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, true);
    });

    test('Enter on a kept tip closes it, and focus does not reopen it until it has left', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        t.tips.press(t.a, { detail: 0 });
        t.tips.press(t.a, { detail: 0 });
        assert.strictEqual(t.tipA.popoverOpen, false);
        drawnAgain(t);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a mouse click’s focus opens nothing by itself', () => {
        const t = page();
        t.a.focus(false);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a tip opened by focus closes when focus leaves', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        t.other.focus();
        assert.strictEqual(t.tipA.popoverOpen, false);
        // And one still waiting opens not at all.
        t.a.focus();
        t.clock.advance(100);
        t.other.focus();
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a hovered tip whose (i) takes keyboard focus stays while focus does, the pointer gone', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        t.a.focus();
        t.out(t.a, t.doc.body);
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true, 'closed as the pointer left');
        t.other.focus();
        assert.strictEqual(t.tipA.popoverOpen, false, 'stayed after focus left');
    });

    test('a hovered tip whose key another (i) takes focus on moves there, and closes when focus leaves it', () => {
        const t = page();
        t.over(t.row);
        t.clock.advance(300);
        t.filter.focus();
        assert.ok(t.filter.classList.contains('is-open') && !t.row.classList.contains('is-open'));
        t.other.focus();
        assert.strictEqual(t.tipN.popoverOpen, false);
    });

    test('the tips leave Escape to the page’s one keydown listener, and catch a press outside before the page does', () => {
        const t = page();
        const heard = t.doc.listeners.map(l => `${l.type}${l.capture ? ' capture' : ''}`).sort();
        assert.deepStrictEqual(heard, ['focusin', 'focusout', 'pointerdown capture', 'pointerout', 'pointerover']);
        assert.deepStrictEqual([...t.win.listeners.keys()], ['resize']);
        // A handler of the page's that stops the press on its way up does not keep a tip open.
        t.tips.press(t.a, { detail: 1 });
        t.doc.dispatch('pointerdown', { target: t.other, pointerType: 'mouse' }, { stoppedBelow: true });
        assert.strictEqual(t.tipA.popoverOpen, false);
    });
});

suite('info tips: the live region', () => {
    test('Enter or Space says the tip 150 ms later, in its words with the spaces collapsed; a click says nothing', () => {
        const t = page();
        t.tips.press(t.a, { detail: 0 });
        t.clock.advance(149);
        assert.strictEqual(t.live.textContent, '');
        t.clock.advance(1);
        assert.strictEqual(t.live.textContent, ACTIVE_SAID);
        t.tips.hide();
        t.tips.press(t.a, { detail: 1 });
        t.clock.advance(1000);
        assert.strictEqual(t.live.textContent, '');
    });

    test('said again from another (i) of its key, it is cleared first, so that a screen reader hears it again', () => {
        const t = page();
        t.tips.press(t.row, { detail: 0 });
        t.clock.advance(150);
        const words = t.live.textContent;
        assert.ok(words.startsWith('Not recorded: sessions'), words);
        t.tips.press(t.filter, { detail: 0 });
        assert.strictEqual(t.live.textContent, '');
        t.clock.advance(150);
        assert.strictEqual(t.live.textContent, words);
    });

    test('its words are cleared when the tip closes, and nothing else the page wrote there', () => {
        const t = page();
        t.tips.press(t.a, { detail: 0 });
        t.clock.advance(150);
        t.tips.press(t.a, { detail: 1 });
        assert.strictEqual(t.live.textContent, '', 'its (i) again');
        t.tips.press(t.a, { detail: 0 });
        t.clock.advance(150);
        // The region is the page's, shared: Copy's words written since stay.
        t.live.textContent = 'Copied 23 rows';
        assert.strictEqual(t.tips.escape(), true);
        assert.strictEqual(t.live.textContent, 'Copied 23 rows');
    });

    test('a tip closed within the 150 ms says nothing', () => {
        const t = page();
        t.tips.press(t.a, { detail: 0 });
        t.clock.advance(100);
        t.tips.escape();
        t.clock.advance(1000);
        assert.strictEqual(t.live.textContent, '');
    });

    test('a tip of several paragraphs and items is said with each apart, as its description is read', () => {
        const t = page();
        const body = t.bodyOf(t.tipN);
        body.textContent = '';
        body.append(...parse(t.doc, '<p><b>Not recorded</b>: sessions that record no account, as</p><ul><li>those from before November 2026,</li><li>those run from the Claude app.</li></ul><p>Their tokens count all the same.</p>'));
        t.tips.press(t.row, { detail: 0 });
        t.clock.advance(150);
        assert.strictEqual(
            t.live.textContent,
            'Not recorded: sessions that record no account, as those from before November 2026, those run from the Claude app. Their tokens count all the same.',
        );
    });

    test('with no live region, Enter still keeps the tip', () => {
        const t = page({ live: false });
        t.tips.press(t.a, { detail: 0 });
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, true);
        assert.strictEqual(t.live.textContent, '');
    });
});

suite('info tips: updates', () => {
    test('focus the page hands from a kept tip’s (i) to its twin, as a list’s page turns, inside an update: the tip stays kept, at the twin', () => {
        const t = page();
        t.row.focus(false);
        t.tips.press(t.row, { detail: 1 });
        // The page turned: the (i) on the page in view is the one the page finds again.
        t.find(button => (button === t.row ? t.filter : button));
        t.tips.update(() => t.filter.focus(false));
        assert.ok(t.tipN.popoverOpen && t.tipN.classList.contains('pinned'));
        assert.ok(t.filter.classList.contains('is-pinned') && !t.row.classList.contains('is-open'));
    });

    test('a swap that throws is the page’s error to see, and leaves the tips hearing focus', () => {
        const t = page();
        assert.throws(() => t.tips.update(() => {
            throw new Error('the swap failed');
        }), /the swap failed/);
        t.a.focus();
        t.clock.advance(300);
        assert.strictEqual(t.tipA.popoverOpen, true, 'focus opened nothing after the failed update');
    });

    test('an update: the tip follows its (i) found again, placed under it', () => {
        // Ported from the mockup's check, findAgain given as the page gives it.
        const t = page();
        t.a.focus(false);
        t.tips.press(t.a, { detail: 1 });
        const fresh = t.fresh('active', 520, 340);
        t.find(() => fresh);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
            // A browser may tell of the removed (i)'s focus, which the page then puts back.
            t.doc.dispatch('focusout', { target: t.a, relatedTarget: fresh });
            fresh.focus(false);
        });
        assert.strictEqual(t.asked.length, 1);
        assert.ok(t.asked[0][0] === t.a && t.asked[0][1] === 'active', 'findAgain(button, key)');
        assert.strictEqual(t.tipA.popoverOpen, true);
        assert.ok(fresh.classList.contains('is-open') && fresh.classList.contains('is-pinned'));
        assert.ok(!t.a.classList.contains('is-open') && !t.a.classList.contains('is-pinned'));
        // Under the new (i): its middle 530, 300 wide, below at 360 + 7, in the document scrolled to 1000.
        assert.strictEqual(t.tipA.style.left, '380px');
        assert.strictEqual(t.tipA.style.top, '1367px');
        // Still kept: its (i) again closes it.
        t.tips.press(fresh, { detail: 1 });
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('the focus an update moves neither closes a tip nor opens one', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        const fresh = t.fresh('active', 500, 300);
        t.find(() => fresh);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
            t.doc.dispatch('focusout', { target: t.a, relatedTarget: null });
            fresh.focus();
        });
        assert.ok(t.tipA.popoverOpen && fresh.classList.contains('is-open'), 'the update closed the tip open on focus');
        t.tips.hide();
        t.tips.update(() => t.b.focus());
        t.clock.advance(1000);
        assert.strictEqual(t.tipB.popoverOpen, false, 'the update’s focus opened a tip');
    });

    test('an update that takes its (i) away closes it', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        t.find(() => null);
        t.tips.update(() => t.a.remove());
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('an update that replaces the tips: the new one is shown in its place', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        const fresh = sized(one(t.doc, infoTip('active', '<p>Active, reworded</p>')), 300, 80);
        t.tips.update(() => {
            t.tipA.remove();
            t.slot.append(fresh);
        });
        assert.strictEqual(fresh.popoverOpen, true);
        assert.strictEqual(t.tipA.popoverOpen, false);
        assert.strictEqual(fresh.style.top, '1327px');
        // And it is the one that closes.
        t.out(t.a, t.doc.body);
        t.clock.advance(300);
        assert.strictEqual(fresh.popoverOpen, false);
    });

    test('a page that keeps the old tip beside the new one still shows one', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        const fresh = sized(one(t.doc, infoTip('active', '<p>Active, reworded</p>')), 300, 80);
        // Found first by its id, the old one still in the page.
        t.tips.update(() => t.slot.prepend(fresh));
        assert.ok(fresh.popoverOpen && !t.tipA.popoverOpen);
    });

    test('again() inside an update waits for the update’s end, when the page is whole again', () => {
        // As settle() calls it from inside show()'s update: the strips are
        // arranged before focus is put back, and the (i) found only after.
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        const fresh = t.fresh('active', 500, 300);
        let whole = false;
        t.find(() => (whole ? fresh : null));
        t.tips.update(() => {
            t.a.remove();
            t.tips.again();
            t.main.append(fresh);
            whole = true;
        });
        assert.ok(t.tipA.popoverOpen && fresh.classList.contains('is-pinned'));
    });

    test('an update inside an update keeps the focus it moves quiet to the end', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        t.tips.update(() => {
            t.tips.update(() => undefined);
            t.other.focus();
            t.a.focus();
        });
        assert.ok(t.tipA.popoverOpen && t.a.classList.contains('is-open'));
    });

    test('a tip opened by focus closes after an update that leaves focus elsewhere', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(300);
        const fresh = t.fresh('active', 500, 300);
        t.find(() => fresh);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
        });
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a tip waiting on keyboard focus opens on the (i) an update put in its place', () => {
        const t = page();
        t.a.focus();
        t.clock.advance(100);
        const fresh = t.fresh('active', 500, 300);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
            fresh.focus();
        });
        t.clock.advance(200);
        assert.ok(t.tipA.popoverOpen && fresh.classList.contains('is-open'));
    });

    test('a list turned to another page: the tip moves to the (i) the page finds there, or closes with none', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        // The header's twin, on the page now in view.
        const twin = t.fresh('active', 520, 300);
        t.main.append(twin);
        t.find(() => twin);
        t.tips.again();
        assert.ok(twin.classList.contains('is-pinned') && !t.a.classList.contains('is-open'));
        assert.strictEqual(t.tipA.style.left, '380px');
        // A row's (i), its row turned out of view.
        t.find(() => null);
        t.tips.again();
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a hovered tip an update moved to a new (i) still goes once the pointer is on the page around it', () => {
        // The (i) the pointer was on is gone, so no pointerout tells of the pointer leaving it.
        const t = page();
        t.over(t.a);
        t.clock.advance(300);
        const fresh = t.fresh('active', 500, 300);
        t.find(() => fresh);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
        });
        assert.ok(t.tipA.popoverOpen && fresh.classList.contains('is-open'));
        t.over(t.main);
        t.clock.advance(299);
        assert.strictEqual(t.tipA.popoverOpen, true);
        t.clock.advance(1);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });

    test('a tip waiting on the pointer opens not at all once an update has taken its (i) away', () => {
        const t = page();
        t.over(t.a);
        t.clock.advance(100);
        const fresh = t.fresh('active', 500, 300);
        t.tips.update(() => {
            t.a.remove();
            t.main.append(fresh);
        });
        t.clock.advance(1000);
        assert.strictEqual(t.tipA.popoverOpen, false);
    });
});

suite('info tips: placed on the page', () => {
    test('in the document’s coordinates, its caret on the (i), no wider than the panel allows', () => {
        const t = page();
        t.win.scrollX = 40;
        t.tips.press(t.a, { detail: 1 });
        assert.deepStrictEqual(
            [t.tipA.style.left, t.tipA.style.top, t.tipA.dataset.side, t.tipA.style.properties.get('--caret'), t.tipA.style.properties.get('--tip-widest')],
            ['400px', '1327px', 'below', '150px', '340px'],
        );
        assert.strictEqual(t.bodyOf(t.tipA).style.maxHeight, '');
        // A 300 px panel: 8 px a side.
        t.doc.documentElement.clientWidth = 300;
        t.win.fire('resize');
        t.clock.frame();
        assert.strictEqual(t.tipA.style.properties.get('--tip-widest'), '284px');
    });

    test('within the page’s own width where the window keeps a scrollbar’s room with no bar in it, which the browser counts as the page’s', () => {
        const t = page();
        // A 330 px window keeping 15 px for a bar a page shorter than it does not draw.
        t.doc.documentElement.clientWidth = 330;
        t.doc.documentElement.rect = { left: 0, right: 315, top: 0, bottom: 0 };
        t.a.rect = { left: 290, right: 310, top: 160, bottom: 180 };
        t.tips.press(t.a, { detail: 1 });
        // No wider than the page less 8 px a side, and 8 px from its edge, not the window's: no part of it under the room kept, the page not scrolled sideways.
        assert.deepStrictEqual([t.tipA.style.properties.get('--tip-widest'), t.tipA.style.left], ['299px', '8px']);
    });

    test('cut to the room left, its text scrolling within its border, and whole again once there is room', () => {
        const t = page();
        t.win.innerHeight = 320;
        t.a.rect = { left: 100, right: 120, top: 160, bottom: 180 };
        t.tipA.offsetHeight = 400;
        t.tips.press(t.a, { detail: 1 });
        assert.deepStrictEqual([t.tipA.dataset.side, t.tipA.style.top, t.bodyOf(t.tipA).style.maxHeight], ['above', '1008px', '143px']);
        // The panel grown, the (i) near its foot: measured whole again, 400 px above it.
        t.win.innerHeight = 700;
        t.a.rect = { left: 100, right: 120, top: 600, bottom: 620 };
        t.win.fire('resize');
        t.clock.frame();
        assert.deepStrictEqual([t.tipA.dataset.side, t.tipA.style.top, t.bodyOf(t.tipA).style.maxHeight], ['above', '1193px', '']);
    });

    test('a cut tip’s text keeps the reader’s place when the tip is placed again: after an update, a page turned, a resize', () => {
        const t = page();
        t.win.innerHeight = 320;
        t.a.rect = { left: 100, right: 120, top: 160, bottom: 180 };
        t.tipA.offsetHeight = 400;
        t.tips.press(t.a, { detail: 1 });
        const body = t.bodyOf(t.tipA);
        assert.strictEqual(body.style.maxHeight, '143px');
        body.scrollTop = 87;
        t.tips.update(() => undefined);
        assert.strictEqual(body.scrollTop, 87, 'an update sent it back to its top');
        t.tips.again();
        assert.strictEqual(body.scrollTop, 87, 'a page turned sent it back to its top');
        t.win.fire('resize');
        t.clock.frame();
        assert.strictEqual(body.scrollTop, 87, 'a resize sent it back to its top');
    });

    test('a cut tip opened again starts at its first words, wherever its text was left', () => {
        const t = page();
        t.win.innerHeight = 320;
        t.a.rect = { left: 100, right: 120, top: 160, bottom: 180 };
        t.tipA.offsetHeight = 400;
        t.tips.press(t.a, { detail: 1 });
        const body = t.bodyOf(t.tipA);
        body.scrollTop = 87;
        t.down(t.doc.body);
        assert.strictEqual(t.tipA.popoverOpen, false);
        // Chromium keeps a closed popover's scroll: the tip would open on its 87th pixel.
        t.tips.press(t.a, { detail: 1 });
        assert.strictEqual(body.scrollTop, 0);
    });

    test('a tip whose (i) the page stops drawing, as a column a narrowed panel gives up, closes as it is placed again, and none moves to the corner', () => {
        const t = page();
        t.tips.press(t.a, { detail: 1 });
        assert.ok(t.tipA.popoverOpen);
        t.a.drawn = false;
        t.win.fire('resize');
        t.clock.frame();
        assert.ok(!t.tipA.popoverOpen, 'still open, at an (i) that is not drawn');
        assert.ok(!t.a.classList.contains('is-open') && !t.a.classList.contains('is-pinned'), 'its (i) still marked open');
        // Drawn again, it opens as before.
        t.a.drawn = true;
        t.tips.press(t.a, { detail: 1 });
        assert.ok(t.tipA.popoverOpen);
    });

    test('placed again once a frame while the panel is resized, and only while a tip is open', () => {
        const t = page();
        t.win.fire('resize');
        assert.strictEqual(t.clock.waiting, 0);
        t.tips.press(t.a, { detail: 1 });
        t.a.rect = { left: 300, right: 320, top: 300, bottom: 320 };
        t.win.fire('resize');
        t.win.fire('resize');
        assert.strictEqual(t.clock.waiting, 1);
        assert.strictEqual(t.tipA.style.left, '360px', 'placed before the frame');
        t.clock.frame();
        assert.strictEqual(t.tipA.style.left, '160px');
        t.win.fire('resize');
        assert.strictEqual(t.clock.waiting, 1, 'no frame once the first had run');
    });
});

suite('info tips: the script', () => {
    test('defines placeTip and infoTips where it is pasted, and nothing else, touching nothing until called', () => {
        const context = vm.createContext({});
        vm.runInContext(INFO_TIP_SCRIPT, context);
        assert.deepStrictEqual(Object.keys(context).sort(), ['infoTips', 'placeTip']);
    });

    test('can be pasted into a script block whole', () => {
        assert.ok(!/<\/script/i.test(INFO_TIP_SCRIPT));
        assert.ok(!INFO_TIP_SCRIPT.includes('<!--'));
    });

    test('with no options it needs no live region, and keeps a tip at its (i) while the (i) is in the page', () => {
        const doc = new FakeDocument();
        const clock = new FakeClock();
        const info = one(doc, infoButton('limits', LABELS.limits));
        const tip = sized(one(doc, infoTip('limits', '<p>Each for its whole account.</p>')), 200, 40);
        doc.body.append(info, tip);
        const tips = load(doc, new FakeWindow(), clock).infoTips();
        tips.press(info, { detail: 0 });
        clock.advance(1000);
        tips.again();
        assert.ok(tip.popoverOpen && info.classList.contains('is-pinned'));
        info.remove();
        tips.again();
        assert.strictEqual(tip.popoverOpen, false);
    });
});
