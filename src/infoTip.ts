/**
 * The (i) info tip the extension's webview pages share: an icon button beside
 * a term, and the one tip that says what the term means.
 *
 * A tip opens on hover, after the editor's own hover delay, and on keyboard
 * focus; a click, a tap, Enter or Space keeps it open until Escape, a press
 * elsewhere, focus moving to another control, or its (i) again. A native
 * `title` cannot do this: it never shows on keyboard focus or touch, cannot be
 * hovered or dismissed with Escape as WCAG 1.4.13 asks, and does not follow
 * the theme.
 *
 * The tip is a popover, so it is in the top layer: no list's horizontal
 * scroll clips it, and it needs no z-index. The page's script places it:
 * CSS anchor positioning has no shift to keep a tip inside a 360 px panel,
 * would still need the script to move a tip that many (i)s share, and cannot
 * run in a unit test.
 *
 * It is the (i)'s description, through `aria-describedby`, which a screen
 * reader reads whether the tip shows or not. So a tip holds only text a
 * reader can afford to miss, and never a control: a tooltip never takes focus.
 */

import { escapeHtml } from './html';

/**
 * The terms a page explains with an (i). They are fixed words of the page,
 * never data, so they go into ids and selectors as they are.
 */
export type InfoKey = 'processed' | 'limits' | 'accounts' | 'active' | 'not-recorded';

/**
 * The (i) itself, a circle, a dot and a stem, drawn inline in the button's
 * colour: the pages' Content-Security-Policy loads no font and no image, so a
 * codicon or a `data:` image cannot be used.
 */
const GLYPH =
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
    '<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
    '<circle cx="8" cy="4.85" r="0.95" fill="currentColor"/>' +
    '<rect x="7.35" y="6.7" width="1.3" height="4.8" rx="0.65" fill="currentColor"/></svg>';

/**
 * The (i) for the term `label`, named "About <label>" and described by its
 * key's tip. Every (i) of one key points at that one tip, so a header
 * repeated on every page of a list repeats no id. `band`, the details it
 * sits in, finds it again there once an update has written them anew.
 */
export function infoButton(key: InfoKey, label: string, band?: string): string {
    return `<button type="button" class="info" data-info="${key}"${band !== undefined ? ` data-band="${escapeHtml(band)}"` : ''} aria-label="About ${escapeHtml(label)}" aria-describedby="tip-${key}">${GLYPH}</button>`;
}

/**
 * The tip for `key`. `html` is markup the host rendered, every piece of data
 * in it escaped there; it is text only, never a control.
 */
export function infoTip(key: InfoKey, html: string): string {
    return `<div class="tip" id="tip-${key}" role="tooltip" popover="manual"><div class="tip-body">${html}</div><span class="tip-caret" aria-hidden="true"></span></div>`;
}

/**
 * The (i) and its tip, as VS Code draws a toolbar's icon buttons and its
 * hover, in 1.105 as in 1.148: the hover widget's colours, the widget shadow,
 * 13/19 px type, 3 px corners with a caret, and the locked hover's heavier
 * edge for a tip kept open. Every colour is a theme variable; the only
 * literals are fallbacks equal to Dark Modern's. It needs the page's theme
 * tokens, `THEME_TOKENS_CSS`. `.sr-only` is for the page's live region.
 */
export const INFO_TIP_CSS = `/* ── Info tips ──────────────────────────────────────────────────── */

/* The (i): an icon button as VS Code draws its toolbars' (5 px corners, its
   hover and active fills), 20 px square around a 14 px glyph. */
.info {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 20px;
    height: 20px;
    margin: 0 0 0 2px;
    padding: 0;
    vertical-align: middle;
    color: var(--ink-muted);
    background: none;
    border: 0;
    border-radius: 5px;
    cursor: pointer;
}
.info svg { width: 14px; height: 14px; pointer-events: none; }
.info:hover, .info.is-open {
    color: var(--vscode-icon-foreground, var(--ink));
    background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31));
}
.info.is-pinned { background: var(--vscode-toolbar-activeBackground, rgba(99, 102, 103, 0.31)); }
.info:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
/* High contrast defines no toolbar fills: VS Code's dashed outline on hover, solid once kept. */
:is(.vscode-high-contrast, .vscode-high-contrast-light) .info:hover,
:is(.vscode-high-contrast, .vscode-high-contrast-light) .info.is-open {
    background: none;
    outline: 1px dashed var(--vscode-toolbar-hoverOutline, var(--vscode-contrastActiveBorder));
    outline-offset: -1px;
}
:is(.vscode-high-contrast, .vscode-high-contrast-light) .info.is-pinned { outline-style: solid; }
:is(.vscode-high-contrast, .vscode-high-contrast-light) .info:focus-visible { outline: 1px solid var(--vscode-focusBorder); }

/* The tip: VS Code's workbench hover (its colours, 13/19 px type, 3 px
   corners with a pointer), in the top layer as a popover, which nothing
   clips, placed by the page's script in the document's coordinates. */
.tip {
    position: absolute;
    inset: auto;
    margin: 0;
    padding: 0;
    width: max-content;
    max-width: var(--tip-widest, min(340px, calc(100vw - 16px)));
    overflow: visible;
    color: var(--vscode-editorHoverWidget-foreground, var(--ink));
    background: var(--vscode-editorHoverWidget-background, var(--surface));
    border: 1px solid var(--vscode-editorHoverWidget-border, var(--hairline));
    border-radius: 3px;
    box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
    font-family: var(--vscode-font-family);
    font-size: 13px;
    line-height: 19px;
    font-weight: normal;
    text-align: start;
    text-transform: none;
    letter-spacing: normal;
    cursor: default;
    user-select: text;
}
.tip-body { padding: 6px 10px; overflow-y: auto; overscroll-behavior: contain; }
.tip-body p { margin: 0; }
.tip-body p + p, .tip-body p + ul { margin-top: 6px; }
.tip-body ul { margin: 0; padding-left: 18px; }
.tip-body b { font-weight: 600; }
/* Kept open: VS Code's locked hover, an edge twice as heavy. */
.tip.pinned { outline: 1px solid var(--vscode-editorHoverWidget-border, var(--hairline)); }
.tip-caret {
    position: absolute;
    left: calc(var(--caret, 16px) - 4px);
    width: 8px;
    height: 8px;
    background: var(--vscode-editorHoverWidget-background, var(--surface));
    border: 1px solid var(--vscode-editorHoverWidget-border, var(--hairline));
    transform: rotate(45deg);
    pointer-events: none;
}
.tip[data-side="below"] .tip-caret { top: -5px; border-right: 0; border-bottom: 0; }
.tip[data-side="above"] .tip-caret { bottom: -5px; border-left: 0; border-top: 0; }
.tip.pinned[data-side="below"] .tip-caret { border-top-width: 2px; border-left-width: 2px; }
.tip.pinned[data-side="above"] .tip-caret { border-bottom-width: 2px; border-right-width: 2px; }
/* High contrast leaves widget.shadow undefined, so the fallback above must be cancelled. */
:is(.vscode-high-contrast, .vscode-high-contrast-light) .tip { box-shadow: none; }
@media (forced-colors: active) {
    .tip { border-color: CanvasText; box-shadow: none; }
    .tip.pinned { outline-color: CanvasText; }
    .tip-caret { display: none; }
    .info:hover, .info.is-open { outline: 1px solid Highlight; }
}
@media (prefers-reduced-motion: no-preference) {
    body:not(.vscode-reduce-motion) .tip:popover-open { animation: tip-in 100ms linear; }
}
@keyframes tip-in { from { opacity: 0; } }
.sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
}`;

/**
 * The tips' behaviour, as source to paste into a page's own script. It
 * defines two functions in the scope it is pasted into, and nothing else.
 *
 * - `placeTip(at, size, view, edge, gap)` says where a tip goes, in the
 *   viewport's pixels; it is pure, and the tests give it any page.
 * - `infoTips({ findAgain, live })` starts the tips and returns
 *   `{ press, again, update, hide, escape }`. `findAgain(button, key)` is the
 *   page's: the (i) a tip belongs to once an update or a turned page has
 *   replaced or hidden `button`, or null. `live()` gives the page's polite
 *   live region, which other parts of the page may share, or null.
 *
 * The page calls `press(button, event)` from its click listener for an (i);
 * `escape()` first in its one keydown listener for Escape, calling
 * `stopPropagation()` only when it returns true, since VS Code forwards every
 * keydown the page lets through to the editor; `update(swap)` around an
 * update, its swaps and its focus restore; `again()` once a list has turned
 * to another page; and `hide()` to close whatever tip is open. The tips listen
 * for the pointer and for focus themselves, on the document.
 */
export const INFO_TIP_SCRIPT = `
    /**
     * Where a tip goes, in the viewport's pixels: centred under its (i), or
     * above it when it does not fit below and there is more room above, a tie
     * going below; never nearer an edge than edge, nor wider than the
     * viewport less an edge a side; cut to the room on its side, its text
     * scrolling, only when it fits on neither, and never below 48 px. gap is
     * the room the caret takes between the (i) and the tip.
     */
    function placeTip(at, size, view, edge, gap) {
        const width = Math.min(size.width, Math.max(0, view.width - 2 * edge));
        const middle = (at.left + at.right) / 2;
        const left = Math.max(edge, Math.min(middle - width / 2, view.width - edge - width));
        const below = view.height - at.bottom - gap - edge;
        const above = at.top - gap - edge;
        const side = size.height <= below || below >= above ? 'below' : 'above';
        const height = Math.min(size.height, Math.max(48, side === 'below' ? below : above));
        return {
            left: left,
            top: side === 'below' ? at.bottom + gap : at.top - gap - height,
            side: side,
            height: height,
            cut: height < size.height,
            // The caret at the (i)'s middle, kept off the tip's corners.
            caret: Math.max(10, Math.min(width - 10, middle - left)),
        };
    }

    /**
     * The (i)s of the page and their tips, one tip open at a time: on hover,
     * on keyboard focus, or kept open by a click, a tap, Enter or Space.
     */
    function infoTips(options) {
        const OPEN_MS = 300;    // editor.hover.delay's default: help the reader asked for, sooner than the workbench's hovers
        const CLOSE_MS = 300;   // the time the pointer has to cross the caret's gap onto the tip
        const SAY_MS = 150;
        const EDGE = 8;
        const GAP = 7;
        const WIDEST = 340;
        const findAgain = (options && options.findAgain) || (button => (button.isConnected ? button : null));
        const liveRegion = (options && options.live) || (() => null);
        // The tip open: { key, tip, invoker, how }, how being 'hover', 'focus' or 'pinned', kept open.
        let open = null;
        // A tip waiting out the delay: { invoker, how, standsFor }, and its timer; standsFor, for the keyboard's, the (i) whose hover wait it took the place of.
        let waiting = null;
        let opening = 0;
        // A hover tip's grace once the pointer has left: 0 while none runs.
        let closing = 0;
        let saying = 0;
        // The tip's own words in the live region: closing clears those, and nothing else the page put there.
        let said = '';
        let placing = 0;
        // The key whose tip Escape or its (i) closed while that (i) has focus: focus does not reopen it until it leaves.
        let dismissed = null;
        // While an update swaps parts of the page in: the focus it moves is not the reader's.
        let quiet = false;
        // The (i) under a mouse or pen: its tip waits again when the keyboard's wait that stood in for its own ends before its tip opened.
        let hovered = null;

        const infoOf = node => (node && node.closest ? node.closest('button.info[data-info]') : null);
        const tipOf = key => document.getElementById('tip-' + key);
        const onTip = node => !!(open && node && node.nodeType === 1 && open.tip.contains(node));

        function mark() {
            open.invoker.classList.add('is-open');
            open.invoker.classList.toggle('is-pinned', open.how === 'pinned');
            open.tip.classList.toggle('pinned', open.how === 'pinned');
        }

        function unmark(invoker) {
            invoker.classList.remove('is-open', 'is-pinned');
        }

        /** The pointer back on the tip or an (i): the grace is over. */
        function stay() {
            clearTimeout(closing);
            closing = 0;
        }

        /** The pointer gone from a hover tip and its (i): it closes when the grace is out, unless the pointer comes back. */
        function leave() {
            if (open && open.how === 'hover' && !closing) { closing = setTimeout(hide, CLOSE_MS); }
        }

        /**
         * No tip opens after the delay: the one waiting to open on invoker as
         * how, or, with none given, any. The pointer leaving an (i) is no
         * reason to drop the tip its keyboard focus waits for, nor the other way.
         */
        function cancel(invoker, how) {
            if (invoker && !(waiting && waiting.invoker === invoker && waiting.how === how)) { return; }
            clearTimeout(opening);
            waiting = null;
        }

        function soon(invoker, how) {
            // The keyboard's wait takes the place of the pointer's: the one to give back if it ends before its tip opened.
            const standsFor = how === 'focus' && waiting && waiting.how === 'hover' ? waiting.invoker : null;
            cancel();
            waiting = { invoker: invoker, how: how, standsFor: standsFor };
            opening = setTimeout(() => {
                waiting = null;
                if (how === 'hover') {
                    if (invoker.isConnected) { show(invoker, 'hover'); }
                    return;
                }
                // On the (i) of its key that has focus: an update meanwhile may have put a new one in its place.
                const focused = infoOf(document.activeElement);
                if (focused && focused.dataset.info === invoker.dataset.info) { show(focused, 'focus'); }
            }, OPEN_MS);
        }

        function show(invoker, how) {
            const key = invoker.dataset.info;
            const tip = tipOf(key);
            // A hover tip moving on leaves the keyboard's wait to open its own on time.
            if (!(how === 'hover' && waiting && waiting.how === 'focus')) { cancel(); }
            stay();
            if (!tip) { return; }
            if (open && open.tip !== tip) { hide(); }
            if (open && open.invoker !== invoker) { unmark(open.invoker); }
            // Opened again, a cut tip starts at its first words: Chromium keeps where its text was scrolled while it was closed.
            if (!tip.matches(':popover-open')) {
                tip.showPopover();
                tip.firstElementChild.scrollTop = 0;
            }
            open = { key: key, tip: tip, invoker: invoker, how: how };
            mark();
            place();
        }

        /** The tip open closed. A tip waiting to open on another (i) still opens: the keyboard's, once a hover tip's grace is out. */
        function hide() {
            stay();
            clearTimeout(saying);
            if (!open) { return; }
            const was = open;
            open = null;
            unmark(was.invoker);
            was.tip.classList.remove('pinned');
            // One an update took away is hidden already: the DOM hides a popover it removes.
            if (was.tip.isConnected && was.tip.matches(':popover-open')) { was.tip.hidePopover(); }
            const live = liveRegion();
            if (live && said && live.textContent === said) { live.textContent = ''; }
            said = '';
        }

        function place() {
            if (!open) { return; }
            // An (i) the page no longer draws, as one in a column a narrowed panel gave up, takes its tip with it.
            if (open.invoker.getClientRects().length === 0) {
                hide();
                return;
            }
            const tip = open.tip;
            const body = tip.firstElementChild;
            // The page's own width: where the window keeps a scrollbar's room with no bar in it, the browser counts that room as the page's.
            const view = { width: Math.min(document.documentElement.clientWidth, Math.floor(document.documentElement.getBoundingClientRect().width)), height: window.innerHeight };
            tip.style.setProperty('--tip-widest', Math.max(0, Math.min(WIDEST, view.width - 2 * EDGE)) + 'px');
            // Measured whole, a cut tip's text goes back to its top: the reader's place in it, kept.
            const read = body.scrollTop;
            body.style.maxHeight = '';
            const spot = placeTip(open.invoker.getBoundingClientRect(), { width: tip.offsetWidth, height: tip.offsetHeight }, view, EDGE, GAP);
            // Cut within its border: its text scrolls.
            body.style.maxHeight = spot.cut ? Math.max(0, spot.height - 2) + 'px' : '';
            body.scrollTop = read;
            tip.dataset.side = spot.side;
            tip.style.setProperty('--caret', Math.round(spot.caret) + 'px');
            // In the document's coordinates, not the viewport's: it scrolls with what it points at.
            tip.style.left = Math.round(spot.left + window.scrollX) + 'px';
            tip.style.top = Math.round(spot.top + window.scrollY) + 'px';
        }

        /** A tip's words on one line, its paragraphs and items apart, which its textContent runs together. */
        function wordsOf(tip) {
            const blocks = tip.querySelectorAll('p, li');
            const text = blocks.length > 0 ? Array.prototype.map.call(blocks, block => block.textContent).join(' ') : tip.textContent;
            return text.replace(/\\s+/g, ' ').trim();
        }

        /** The open tip's words in the live region, a beat after clearing it, so that the same words again are a change a screen reader hears. */
        function say() {
            const live = liveRegion();
            if (!live) { return; }
            clearTimeout(saying);
            live.textContent = '';
            said = '';
            saying = setTimeout(() => {
                said = wordsOf(open.tip);
                live.textContent = said;
            }, SAY_MS);
        }

        /** A click, a tap, Enter or Space on an (i): its tip kept open, or the one it keeps open closed. */
        function press(invoker, event) {
            if (open && open.how === 'pinned' && open.invoker === invoker) {
                hide();
                dismissed = invoker.dataset.info;
                return;
            }
            dismissed = null;
            show(invoker, 'pinned');
            // Enter or Space, a click with no pointer: said as well, for a screen reader that reads no descriptions.
            if (open && open.invoker === invoker && event && event.detail === 0) { say(); }
        }

        /** Escape: the tip open closed, and true, for the page to keep the key from the editor; false with none open. */
        function escape() {
            cancel();
            if (!open) { return false; }
            const focused = infoOf(document.activeElement);
            dismissed = focused && focused.dataset.info === open.key ? open.key : null;
            hide();
            return true;
        }

        /** After an update, or a list turned to another page: the tip at its (i) found again, or closed with it gone. */
        function again() {
            // Inside an update it waits for the update's end, when the page is whole again.
            if (!open || quiet) { return; }
            const invoker = findAgain(open.invoker, open.key);
            const tip = tipOf(open.key);
            // A tip opened by focus stays only on the (i) that has it.
            if (!invoker || !tip || (open.how === 'focus' && invoker !== document.activeElement)) {
                hide();
                return;
            }
            if (invoker !== open.invoker) { unmark(open.invoker); }
            // A tip whose text changed is another element: it takes the old one's place.
            if (tip !== open.tip && open.tip.isConnected && open.tip.matches(':popover-open')) { open.tip.hidePopover(); }
            open.invoker = invoker;
            open.tip = tip;
            if (!tip.matches(':popover-open')) { tip.showPopover(); }
            mark();
            place();
        }

        /** An update swapping parts of the page in: the focus it moves opens and closes nothing, and the tip follows once it is done. */
        function update(swap) {
            if (quiet) {
                swap();
                return;
            }
            quiet = true;
            try { swap(); } finally { quiet = false; }
            // Focus the update took off the (i) whose tip was dismissed has left it: focus coming back may open it again.
            const focused = infoOf(document.activeElement);
            if (dismissed !== null && !(focused && focused.dataset.info === dismissed)) { dismissed = null; }
            again();
        }

        document.addEventListener('pointerover', e => {
            if (e.pointerType === 'touch') { return; }
            // Onto the tip: it stays.
            if (onTip(e.target)) {
                stay();
                return;
            }
            const info = infoOf(e.target);
            // Onto the page around it. Leaving an (i) an update has replaced tells of nothing, so this is what does.
            if (!info) {
                hovered = null;
                leave();
                return;
            }
            hovered = info;
            // A tip kept open, or opened from the keyboard, stays until it is dismissed.
            if (open && open.how !== 'hover') { return; }
            // Onto the next (i) while a tip shows, or back onto its own: there at once.
            if (open) {
                show(info, 'hover');
                return;
            }
            // Within the (i) a tip already waits on, the delay runs on; and the keyboard's wait stands while the pointer crosses others, standing for the one it rests on.
            if (!waiting || (waiting.invoker !== info && waiting.how !== 'focus')) {
                soon(info, 'hover');
            } else if (waiting.how === 'focus') {
                waiting.standsFor = info;
            }
        });

        document.addEventListener('pointerout', e => {
            if (e.pointerType === 'touch') { return; }
            const info = infoOf(e.target);
            const fromTip = onTip(e.target);
            if (!info && !fromTip) { return; }
            const to = e.relatedTarget;
            if (to && ((info && info.contains(to)) || (fromTip && open.tip.contains(to)))) { return; }
            if (info) {
                cancel(info, 'hover');
                if (hovered === info) { hovered = null; }
            }
            leave();
        });

        document.addEventListener('focusin', e => {
            const info = infoOf(e.target);
            if (!info || quiet) { return; }
            const key = info.dataset.info;
            // A click's focus opens nothing by itself: the click decides.
            if (dismissed === key || !info.matches(':focus-visible')) { return; }
            if (open && open.key === key) {
                // Shown on hover already: now it stays while focus does.
                if (open.how === 'hover') { show(info, 'focus'); }
                return;
            }
            if (open && open.how === 'pinned') { return; }
            soon(info, 'focus');
        });

        document.addEventListener('focusout', e => {
            const info = infoOf(e.target);
            if (!info || quiet) { return; }
            // Only a keyboard wait that ends here stood in for the pointer's, and for one (i): focus from a click, or a tip closed, waited for nothing.
            const waited = waiting && waiting.invoker === info && waiting.how === 'focus' ? waiting.standsFor : null;
            cancel(info, 'focus');
            dismissed = null;
            if (open) {
                // A kept tip stays while focus goes nowhere: to another window, or to the tip's text.
                if (open.invoker === info && (open.how === 'focus' || (open.how === 'pinned' && e.relatedTarget))) { hide(); }
                return;
            }
            // The keyboard's wait, gone, stood in for the pointer's: the (i) the pointer rests on waits for its tip as on hover.
            if (waited && !waiting && hovered === waited && hovered.isConnected) { soon(hovered, 'hover'); }
        });

        // Caught on its way down, so that no handler of the page's can keep it from the tips.
        document.addEventListener('pointerdown', e => {
            if (!open || onTip(e.target)) { return; }
            const info = infoOf(e.target);
            // Its own (i): the click decides.
            if (info && info.dataset.info === open.key) { return; }
            hide();
        }, true);

        // Placed again once a frame while the panel is resized; scrolling moves it with its (i) on its own.
        window.addEventListener('resize', () => {
            if (!open || placing) { return; }
            placing = requestAnimationFrame(() => {
                placing = 0;
                place();
            });
        });

        return { press: press, again: again, update: update, hide: hide, escape: escape };
    }
`;
