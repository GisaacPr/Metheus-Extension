import { hoverShortcutId } from '../settings/key-bind-conflicts';

type Translate = (key: string, options?: Record<string, unknown>) => string;

// 'toggleVideoSubtitleTrack1' -> 'Toggle video subtitle track 1'
const humanize = (name: string) => {
    const words = name
        .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
        .toLowerCase()
        .trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
};

/** What the user calls a shortcut: its row in the list, or, for commands with no row, a readable name. */
export const keyBindLabel = (t: Translate, id: string): string => {
    if (id === hoverShortcutId) {
        return t('settings.hoverShortcutKey', { defaultValue: 'Dictionary Shortcut' });
    }

    if (id === 'copySubtitle') {
        return t('action.mineSubtitle');
    }

    const unblurTrack = /^unblurAsbplayerTrack(\d+)$/.exec(id);

    if (unblurTrack) {
        return t('binds.unblurAsbplayerTrack', { trackNumber: unblurTrack[1] });
    }

    return t(`binds.${id}`, { defaultValue: humanize(id) });
};
