import type { KeyBindSet } from './settings';

/** The dictionary shortcut is a setting of its own, outside `keyBindSet`. */
export const hoverShortcutId = 'metheusGlobalHoverShortcut';

const keyAliases: Record<string, string> = {
    '⌃': 'ctrl',
    control: 'ctrl',
    macctrl: 'ctrl',
    '⇧': 'shift',
    '⌥': 'alt',
    option: 'alt',
    '⌘': 'meta',
    command: 'meta',
    cmd: 'meta',
    esc: 'escape',
    del: 'delete',
    return: 'enter',
};

/**
 * Canonical form of a shortcut so that 'Ctrl+Shift+Z', 'shift+ctrl+z' and 'Control+Shift+Z' compare equal.
 * Order does not matter ('W+1' is W held down while pressing 1); a trailing '+' key ('ctrl++') is kept.
 */
export const normalizeKeys = (keys: string): string => {
    const tokens = keys
        .trim()
        .toLowerCase()
        .replace(/\+\+$/, '+plus')
        .split('+')
        .map((token) => token.trim())
        .filter((token) => token !== '')
        .map((token) => keyAliases[token] ?? token);

    return Array.from(new Set(tokens)).sort().join('+');
};

/**
 * The `keyBindSet` commands with a row in the settings list, by section. Every command the page binds with a
 * default shortcut must be here, or the user would be held to a key they cannot see or change.
 */
export const keyBindSections = {
    playback: [
        'togglePlay',
        'seekBackward',
        'seekForward',
        'decreasePlaybackRate',
        'increasePlaybackRate',
        'toggleFastForwardPlayback',
    ],
    mining: [
        'copySubtitle',
        'seekToPreviousSubtitle',
        'seekToNextSubtitle',
        'seekToBeginningOfCurrentSubtitle',
        'toggleAutoPause',
        'toggleCondensedPlayback',
    ],
    tools: [
        'toggleRepeat',
        'decreaseOffset',
        'increaseOffset',
        'adjustOffsetToPreviousSubtitle',
        'adjustOffsetToNextSubtitle',
        'resetOffset',
        'unblurAsbplayerTrack1',
        'unblurAsbplayerTrack2',
        'unblurAsbplayerTrack3',
        'toggleSidePanel',
    ],
} as const satisfies Record<string, readonly (keyof KeyBindSet)[]>;

// Bound by the page but empty by default, so without a row: only a shortcut stored by an older version can hold keys.
const unlistedKeyBindNames: readonly (keyof KeyBindSet)[] = [
    'toggleSubtitles',
    'toggleVideoSubtitleTrack1',
    'toggleVideoSubtitleTrack2',
    'toggleVideoSubtitleTrack3',
    'moveBottomSubtitlesUp',
    'moveBottomSubtitlesDown',
    'moveTopSubtitlesUp',
    'moveTopSubtitlesDown',
];

/**
 * Commands that do something when their keys are pressed. The rest of `keyBindSet` is left over from asbplayer
 * (Anki, a subtitle list Metheus does not have, Chrome commands that Chrome itself reports): they never conflict.
 */
export const activeKeyBindNames: readonly string[] = [
    ...keyBindSections.playback,
    ...keyBindSections.mining,
    ...keyBindSections.tools,
    ...unlistedKeyBindNames,
];

export interface KeyBindOwner {
    /** A `keyBindSet` name, or `hoverShortcutId`. */
    id: string;
    keys: string;
    /** False when the shortcut cannot be emptied from these settings (Chrome shortcuts, the dictionary shortcut). */
    releasable: boolean;
}

interface CollectOwnersInput {
    keyBindSet: KeyBindSet;
    /** Shortcuts Chrome holds, keyed like `keyBindSet` (see `chromeCommandBindsToKeyBinds`). They win over `keyBindSet`. */
    chromeKeyBinds?: { [name: string]: string | undefined };
    hoverShortcut?: string;
}

/** Every shortcut that is in effect: the ones the user can see in the list and the ones that are not shown. */
export const collectKeyBindOwners = ({
    keyBindSet,
    chromeKeyBinds = {},
    hoverShortcut,
}: CollectOwnersInput): KeyBindOwner[] => {
    const owners: KeyBindOwner[] = [];
    const names = new Set([...activeKeyBindNames, ...Object.keys(chromeKeyBinds)]);
    names.delete('undefined'); // chromeCommandBindsToKeyBinds files unknown commands under this key

    for (const name of names) {
        const fromChrome = chromeKeyBinds[name];

        // A command Chrome manages is bound there, even when unbound: `keyBindSet` holds nothing real for it.
        if (fromChrome !== undefined) {
            if (fromChrome) {
                owners.push({ id: name, keys: fromChrome, releasable: false });
            }
            continue;
        }

        const keys = keyBindSet[name as keyof KeyBindSet]?.keys;

        if (keys) {
            owners.push({ id: name, keys, releasable: true });
        }
    }

    if (hoverShortcut) {
        owners.push({ id: hoverShortcutId, keys: hoverShortcut, releasable: false });
    }

    return owners;
};

/** The other shortcut already using `keys`, if any. `ownerId` is the one being recorded: it never conflicts with itself. */
export const findKeyBindConflict = (
    keys: string,
    ownerId: string,
    owners: readonly KeyBindOwner[]
): KeyBindOwner | undefined => {
    const wanted = normalizeKeys(keys);

    if (wanted === '') {
        return undefined;
    }

    return owners.find((owner) => owner.id !== ownerId && normalizeKeys(owner.keys) === wanted);
};
