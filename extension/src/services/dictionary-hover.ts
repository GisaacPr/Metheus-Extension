/**
 * METHEUS DICTIONARY HOVER - Global Website Support
 *
 * Shows dictionary popup when user presses the configured keyboard shortcut on any webpage.
 */

import type { ContentScriptContext } from '#imports';
import { SettingsProvider } from '@metheus/common/settings';
import { ExtensionSettingsStorage } from './extension-settings-storage';
import { getWordPopup, WordPopup } from './word-popup';
import { resolveSentenceForWord } from './word-sentence';
import { isUserGesture } from './user-gesture';
import { scriptLanguageOf } from './language-utils';

const extensionDisabledOnMetheusContexts = () => {
    const host = window.location.hostname.toLowerCase();
    const referrer = document.referrer.toLowerCase();

    const hostBlocked =
        host === 'metheus.app' || host === 'www.metheus.app' || host === 'localhost' || host === '127.0.0.1';

    const referrerBlocked =
        referrer.includes('metheus.app') || referrer.includes('localhost') || referrer.includes('127.0.0.1');

    return hostBlocked || referrerBlocked;
};

// Get the word at the mouse position within a text node
function getWordAtPosition(
    element: HTMLElement,
    clientX: number,
    clientY: number
): { word: string; context: string } | null {
    const range =
        document.caretRangeFromPoint?.(clientX, clientY) ||
        (() => {
            const pos = (document as any).caretPositionFromPoint?.(clientX, clientY);
            if (!pos?.offsetNode) {
                return null;
            }
            const fallbackRange = document.createRange();
            fallbackRange.setStart(pos.offsetNode, Math.max(0, pos.offset || 0));
            fallbackRange.collapse(true);
            return fallbackRange;
        })();
    if (!range) return null;

    const textNode = range.startContainer;
    if (textNode.nodeType !== Node.TEXT_NODE) return null;

    const text = textNode.textContent || '';
    const offset = range.startOffset;

    // Find word boundaries
    let start = offset;
    let end = offset;

    while (start > 0 && /[\p{L}\p{M}\p{N}_']/u.test(text[start - 1])) {
        start--;
    }

    while (end < text.length && /[\p{L}\p{M}\p{N}_']/u.test(text[end])) {
        end++;
    }

    const word = text.substring(start, end).trim();
    if (!word || word.length < 2) return null;

    const sentenceStart = Math.max(0, start - 50);
    const sentenceEnd = Math.min(text.length, end + 50);
    let context = text.substring(sentenceStart, sentenceEnd).trim();
    context = context.replace(/\s+/g, ' ');

    return { word, context };
}

function getWordFromSelection(): { word: string; context: string } | null {
    const selection = window.getSelection();
    const text = (selection?.toString() || '').trim();
    if (text.length >= 2 && text.length <= 48) {
        return { word: text, context: text };
    }

    const node = selection?.focusNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) {
        return null;
    }

    const content = node.textContent || '';
    const offset = selection?.focusOffset || 0;
    let start = offset;
    let end = offset;

    while (start > 0 && /[\p{L}\p{M}\p{N}_'’-]/u.test(content[start - 1])) {
        start--;
    }
    while (end < content.length && /[\p{L}\p{M}\p{N}_'’-]/u.test(content[end])) {
        end++;
    }

    const word = content.substring(start, end).trim();
    if (!word || word.length < 2) {
        return null;
    }

    const sentenceStart = Math.max(0, start - 60);
    const sentenceEnd = Math.min(content.length, end + 60);
    const context = content.substring(sentenceStart, sentenceEnd).replace(/\s+/g, ' ').trim();
    return { word, context };
}

function findLnWordElement(target: HTMLElement | null, x: number, y: number): HTMLElement | null {
    const fromTarget = target?.closest('.ln-word') as HTMLElement | null;
    if (fromTarget) {
        return fromTarget;
    }

    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) {
        const lnWord = (el as HTMLElement).closest?.('.ln-word') as HTMLElement | null;
        if (lnWord) {
            return lnWord;
        }
    }

    return null;
}

function resolveTargetAtPoint(lastTarget: HTMLElement | null, x: number, y: number): HTMLElement | null {
    if (lastTarget) {
        return lastTarget;
    }

    const fromPoint = document.elementFromPoint(x, y) as HTMLElement | null;
    if (fromPoint) {
        return fromPoint;
    }

    return document.body;
}

// Check if element is editable
function isEditableElement(element: HTMLElement): boolean {
    const tagName = element.tagName.toLowerCase();
    if (tagName === 'input' || tagName === 'textarea') return true;
    if (element.isContentEditable) return true;
    return false;
}

/**
 * Where the key was typed: the focused field, not the element under the mouse. The first node of the composed path is
 * the field itself even inside an open shadow root (event.target is retargeted to the host there).
 */
function isTypingInField(e: KeyboardEvent): boolean {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (const node of [path[0], e.target]) {
        if (node instanceof HTMLElement && isEditableElement(node)) return true;
    }
    return false;
}

// Check if element is inside the dictionary popup
function isInsideDictionaryPopup(element: HTMLElement): boolean {
    let current: HTMLElement | null = element;
    while (current) {
        if (current.id === 'metheus-popup-host' || current.id === 'ln-popup-root') {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

// Parse shortcut string (e.g., "ctrl+d", "alt+s")
function parseShortcut(shortcut: string): { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; key: string } {
    const parts = shortcut
        .toLowerCase()
        .split('+')
        .map((p) => p.trim());
    return {
        ctrl: parts.includes('ctrl'),
        alt: parts.includes('alt'),
        shift: parts.includes('shift'),
        meta: parts.includes('meta') || parts.includes('cmd') || parts.includes('command'),
        key: parts[parts.length - 1] || '',
    };
}

class GlobalDictionaryHover {
    private settingsProvider: SettingsProvider;
    private popup: WordPopup;
    private shortcut: string = 'ctrl+d';
    private lastMouseX: number = 0;
    private lastMouseY: number = 0;
    private lastTarget: HTMLElement | null = null;
    // Set by destroy(): initialize() awaits the settings and must not add listeners after it.
    private destroyed: boolean = false;
    private shortcutReadSeq = 0;
    private targetLanguage?: string;

    constructor() {
        const storage = new ExtensionSettingsStorage();
        this.settingsProvider = new SettingsProvider(storage);
        this.popup = getWordPopup(this.settingsProvider);
    }

    async initialize(): Promise<void> {
        const s = await this.settingsProvider.get([
            'metheusGlobalHoverShortcut',
            'metheusTargetLanguage',
            'metheusEnabled',
        ]);

        if (this.destroyed) {
            return;
        }

        if (!s.metheusEnabled) {
            console.log('[LN Global Hover] Metheus disabled');
            return;
        }

        this.shortcut = (s.metheusGlobalHoverShortcut || 'ctrl+D').toLowerCase();
        this.targetLanguage = s.metheusTargetLanguage;
        console.log('[LN Global Hover] Shortcut:', this.shortcut);

        this.setupEventListeners();
        void this.popup.preload().catch(() => undefined);
    }

    /**
     * The extension was reloaded or updated: this script is orphaned but its listeners would live on in the page,
     * taking the shortcut (and holding on to the last element under the mouse) for a popup that can no longer open.
     */
    destroy(): void {
        this.destroyed = true;
        document.removeEventListener('mousemove', this.handleMouseMove, true);
        document.removeEventListener('keydown', this.handleKeyDown, true);
        browser.storage.onChanged.removeListener(this.handleStorageChange);
        this.lastTarget = null;
    }

    private setupEventListeners(): void {
        // Track mouse position
        document.addEventListener('mousemove', this.handleMouseMove, true);
        // Listen for keyboard shortcut
        document.addEventListener('keydown', this.handleKeyDown, true);
        // The shortcut can be changed in the settings while the page is open.
        browser.storage.onChanged.addListener(this.handleStorageChange);
    }

    private handleStorageChange = (changes: Record<string, unknown>, area: string): void => {
        if (area !== 'local') return;
        const touched = Object.keys(changes).some(
            (key) =>
                key === 'activeSettingsProfile' ||
                key.endsWith('metheusGlobalHoverShortcut') ||
                key.endsWith('metheusTargetLanguage')
        );
        if (touched) void this.reloadSettings();
    };

    // The language too: switching to or from Japanese kept the old rule for kanji-only words until a reload.
    private async reloadSettings(): Promise<void> {
        const seq = ++this.shortcutReadSeq;
        const { metheusGlobalHoverShortcut, metheusTargetLanguage } = await this.settingsProvider.get([
            'metheusGlobalHoverShortcut',
            'metheusTargetLanguage',
        ]);
        if (seq !== this.shortcutReadSeq || this.destroyed) return;
        this.shortcut = (metheusGlobalHoverShortcut || 'ctrl+D').toLowerCase();
        this.targetLanguage = metheusTargetLanguage;
    }

    private handleMouseMove = (e: MouseEvent): void => {
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        this.lastTarget = e.target as HTMLElement;
    };

    private handleKeyDown = async (e: KeyboardEvent): Promise<void> => {
        if (!isUserGesture(e)) return; // S-019
        const parsed = parseShortcut(this.shortcut);

        // Check if the pressed key matches
        if (e.key.toLowerCase() !== parsed.key) return;

        // Check if modifier keys match
        if (parsed.ctrl !== e.ctrlKey) return;
        if (parsed.alt !== e.altKey) return;
        if (parsed.shift !== e.shiftKey) return;
        if (parsed.meta !== e.metaKey) return;
        // Typing in a field (the mouse may rest on a painted word meanwhile): the key belongs to the field.
        if (isTypingInField(e)) return;

        const target = resolveTargetAtPoint(this.lastTarget, this.lastMouseX, this.lastMouseY);
        if (!target) return;

        // Skip if inside popup or editable
        if (isInsideDictionaryPopup(target)) return;
        if (isEditableElement(target)) return;

        const lnWord = findLnWordElement(target, this.lastMouseX, this.lastMouseY);
        if (lnWord) {
            const word = (lnWord.dataset.word || lnWord.textContent || '').trim();
            if (!word) {
                return;
            }

            const sentence = resolveSentenceForWord(lnWord);
            const rect = lnWord.getBoundingClientRect();

            e.preventDefault();
            e.stopPropagation();

            await this.showPopup(word, sentence, rect.left + rect.width / 2, rect.bottom + 8, lnWord);
            return;
        }

        const fromSelection = getWordFromSelection();
        if (fromSelection) {
            e.preventDefault();
            e.stopPropagation();

            await this.showPopup(fromSelection.word, fromSelection.context, this.lastMouseX, this.lastMouseY, target);
            return;
        }

        // Get word at last mouse position
        const result = getWordAtPosition(target, this.lastMouseX, this.lastMouseY);
        if (!result) return;

        e.preventDefault();
        e.stopPropagation();

        await this.showPopup(result.word, result.context, this.lastMouseX, this.lastMouseY, target);
    };

    private async showPopup(word: string, context: string, x: number, y: number, target: HTMLElement): Promise<void> {
        const rect = target.getBoundingClientRect();

        const position = {
            x,
            y: y + 20,
            anchorRect: {
                top: rect.top,
                bottom: rect.bottom,
                left: rect.left,
                right: rect.right,
                width: rect.width,
                height: rect.height,
            },
        };

        // Detect language from context
        // Only when the script gives the language away. Otherwise none: the popup then uses the language being
        // learned. Saying "en" made it treat every word as English first (lemmas, variants, lookup order).
        const detectedLang = scriptLanguageOf(context, this.targetLanguage);

        await this.popup.show(word, context, { ...position, subtitleLanguage: detectedLang, surfaceKind: 'text' });
    }
}

/**
 * Arranca el diccionario por atajo en la página. Lo llama el content script `page-colorizer`: los dos se
 * cargan siempre juntos, y como bundles separados cada uno traía su propia copia de React y del popup.
 */
export function startGlobalDictionaryHover(ctx: ContentScriptContext) {
    if (extensionDisabledOnMetheusContexts()) {
        return;
    }

    console.log('[LN Global Hover] Content script loaded');

    const hover = new GlobalDictionaryHover();
    ctx.onInvalidated(() => hover.destroy());
    hover.initialize().catch((e) => console.warn('[LN Global Hover] Failed to initialize', e));
}
