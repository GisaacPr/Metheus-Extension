import type { AsbplayerSettings, KeyBindSet } from './settings';
import { defaultSettings } from './settings-provider';
import { matchInterfaceLanguage, targetLanguages } from './languages';

export const settingsBackupFormat = 'metheus-settings';
export const settingsBackupVersion = 1;

type SettingsKey = keyof AsbplayerSettings;

/**
 * Left out of a backup, never accepted from one and never touched by a reset:
 *  - the account (a backup moves between browsers and people; it must not carry who you are or your deck),
 *  - where the extension talks to (a file must not be able to redirect it),
 *  - per-site host rules and state of the last session, which are not preferences.
 */
export const settingsOutsideBackup: readonly SettingsKey[] = [
    'metheusUserId',
    'metheusApiKey',
    'metheusToken',
    'metheusTargetDeckId',
    'metheusUrl',
    'streamingAppUrl',
    'ankiConnectUrl',
    'streamingPages',
    'streamingLastLanguagesSynced',
    'lastSubtitleOffset',
    'lastSelectedAnkiExportMode',
];

const hasOwn = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

const backedUpKeys = (Object.keys(defaultSettings) as SettingsKey[]).filter(
    (key) => !settingsOutsideBackup.includes(key)
);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const forbiddenKeys = ['__proto__', 'constructor', 'prototype'];
const maxDepth = 8;

/** A copy of a JSON value without anything that could do harm when merged into settings; undefined if too deep. */
const cloneJson = (value: unknown, depth = 0): unknown => {
    if (depth > maxDepth) {
        return undefined;
    }

    if (Array.isArray(value)) {
        return value.map((item) => cloneJson(item, depth + 1));
    }

    if (isPlainObject(value)) {
        const copy: Record<string, unknown> = {};

        for (const key of Object.keys(value)) {
            if (!forbiddenKeys.includes(key)) {
                copy[key] = cloneJson(value[key], depth + 1);
            }
        }

        return copy;
    }

    return value;
};

const sameKind = (expected: unknown, value: unknown) => {
    if (Array.isArray(expected)) {
        return Array.isArray(value);
    }

    if (isPlainObject(expected)) {
        return isPlainObject(value);
    }

    return typeof expected === typeof value;
};

// Every shortcut the app has, whatever the file says: names it does not know are dropped, the missing ones keep their default.
const sanitizeKeyBindSet = (value: unknown): KeyBindSet | undefined => {
    if (!isPlainObject(value)) {
        return undefined;
    }

    const keyBindSet: Record<string, { keys: string }> = {};

    for (const [name, defaultBind] of Object.entries(defaultSettings.keyBindSet)) {
        const bind = hasOwn(value, name) ? value[name] : undefined;
        keyBindSet[name] =
            isPlainObject(bind) && typeof bind.keys === 'string' ? { keys: bind.keys } : { ...defaultBind };
    }

    return keyBindSet as unknown as KeyBindSet;
};

const sanitize = (key: SettingsKey, value: unknown): unknown => {
    switch (key) {
        case 'themeType':
            return value === 'light' || value === 'dark' ? value : undefined;
        case 'subtitleAlignment':
            return value === 'top' || value === 'bottom' ? value : undefined;
        case 'language':
            return typeof value === 'string' ? matchInterfaceLanguage(value) : undefined;
        case 'metheusTargetLanguage':
            return typeof value === 'string' && (targetLanguages as readonly string[]).includes(value)
                ? value
                : undefined;
        case 'metheusReadingsMode':
            return value === 'unknown' || value === 'all' ? value : undefined;
        case 'metheusGlobalHoverShortcut':
            return typeof value === 'string' && value.trim() !== '' ? value : undefined;
        case 'keyBindSet':
            return sanitizeKeyBindSet(value);
        default:
            return sameKind(defaultSettings[key], value) ? cloneJson(value) : undefined;
    }
};

const pad2 = (n: number) => String(n).padStart(2, '0');

export const settingsBackupFileName = (now: Date = new Date()) =>
    `metheus-settings-${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}.json`;

/** The JSON file to download: current preferences only (see `settingsOutsideBackup`). */
export const exportSettings = (settings: AsbplayerSettings, now: Date = new Date()): string => {
    const preferences: Record<string, unknown> = {};

    for (const key of backedUpKeys) {
        if (settings[key] !== undefined) {
            preferences[key] = settings[key];
        }
    }

    return JSON.stringify(
        {
            format: settingsBackupFormat,
            version: settingsBackupVersion,
            exportedAt: now.toISOString(),
            settings: preferences,
        },
        null,
        2
    );
};

export type SettingsBackupParseResult =
    | { ok: true; settings: Partial<AsbplayerSettings>; ignored: string[] }
    | { ok: false };

/**
 * Checks the text of a backup file and returns only what is safe to apply: known preference keys with a value
 * of the right kind. Anything else (account, unknown keys, wrong types) is dropped and listed in `ignored`.
 */
export const parseSettingsBackup = (text: string): SettingsBackupParseResult => {
    let data: unknown;

    try {
        data = JSON.parse(text);
    } catch {
        return { ok: false };
    }

    if (
        !isPlainObject(data) ||
        data.format !== settingsBackupFormat ||
        !Number.isInteger(data.version) ||
        (data.version as number) < 1 ||
        (data.version as number) > settingsBackupVersion ||
        !isPlainObject(data.settings)
    ) {
        return { ok: false };
    }

    const settings: Record<string, unknown> = {};
    const ignored: string[] = [];

    for (const key of Object.keys(data.settings)) {
        const clean = backedUpKeys.includes(key as SettingsKey)
            ? sanitize(key as SettingsKey, data.settings[key])
            : undefined;

        if (clean === undefined) {
            ignored.push(key);
        } else {
            settings[key] = clean;
        }
    }

    return Object.keys(settings).length === 0
        ? { ok: false }
        : { ok: true, settings: settings as Partial<AsbplayerSettings>, ignored };
};

/**
 * What a reset writes: the defaults of every preference in a backup. The interface language stays as it is,
 * so nobody ends up in a language they cannot read right after confirming in it.
 */
export const settingsAfterReset = (): Partial<AsbplayerSettings> => {
    const defaults: Record<string, unknown> = {};

    for (const key of backedUpKeys) {
        if (key !== 'language') {
            defaults[key] = cloneJson(defaultSettings[key]);
        }
    }

    return defaults as Partial<AsbplayerSettings>;
};
