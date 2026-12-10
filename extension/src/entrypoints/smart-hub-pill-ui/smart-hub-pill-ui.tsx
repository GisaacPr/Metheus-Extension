import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import { StyledEngineProvider } from '@mui/material/styles';
import SmartHudPill from '../../ui/SmartHudPill/SmartHudPill';
import { SettingsProvider } from '@metheus/common/settings';
import { ExtensionSettingsStorage } from '../../services/extension-settings-storage';
import { readPillStats } from '../../services/metheus-sync';
import { isVocabularyStorageKey, storedWordsCountChange } from '../../services/vocab-storage';
import { isKnownWordStatus } from '@metheus/common/word-status';
import { createTheme } from '@metheus/common/theme';
import { useI18n } from '../../ui/hooks/use-i18n';
import { resolveInterfaceLanguage } from '@metheus/common/settings';

const settings = new SettingsProvider(new ExtensionSettingsStorage());

import GlobalStyles from '@mui/material/GlobalStyles';

const resolveUiLanguage = (value?: string): string => resolveInterfaceLanguage(value || browser.i18n.getUILanguage());

// FORCE transparent background at all levels
const TransparentBackground = () => (
    <GlobalStyles
        styles={{
            ':root': { backgroundColor: 'transparent !important', background: 'transparent !important' },
            body: { backgroundColor: 'transparent !important' },
            html: { backgroundColor: 'transparent !important' },
            '#root': { backgroundColor: 'transparent !important' },
        }}
    />
);

const SmartHubPillContent: React.FC = () => {
    const theme = useMemo(() => createTheme('dark'), []);

    // Real Data State
    const [targetLanguage, setTargetLanguage] = useState<string>('en');
    const [knownWords, setKnownWords] = useState<number | undefined>(undefined);
    const [dailyMined, setDailyMined] = useState<number>(0);
    const [streak, setStreak] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);
    const [readingsEnabled, setReadingsEnabled] = useState(true);
    const [translationEnabled, setTranslationEnabled] = useState(true);
    // Colores: the page colorizer keeps it in storage (ln_global_colorizer_enabled, missing = on).
    const [colorsEnabled, setColorsEnabled] = useState(true);
    useEffect(() => {
        browser.storage.local
            .get(['ln_global_colorizer_enabled'])
            .then((stored) => setColorsEnabled(stored?.ln_global_colorizer_enabled !== false));
        const listener = (changes: Record<string, any>, areaName: string) => {
            if (areaName === 'local' && 'ln_global_colorizer_enabled' in changes) {
                setColorsEnabled(changes.ln_global_colorizer_enabled.newValue !== false);
            }
        };
        browser.storage.onChanged.addListener(listener);
        return () => browser.storage.onChanged.removeListener(listener);
    }, []);

    // Initialize i18n - get language first before rendering
    const [i18nLanguage, setI18nLanguage] = useState<string>('en');
    const [languageLoaded, setLanguageLoaded] = useState(false);
    const { initialized: i18nInitialized } = useI18n({ language: i18nLanguage });

    // Get initial language
    useEffect(() => {
        settings.get(['language', 'metheusTargetLanguage']).then(({ language, metheusTargetLanguage }) => {
            const finalUiLang = resolveUiLanguage(language);
            const finalTargetLang = metheusTargetLanguage || 'en';

            setI18nLanguage(finalUiLang);
            setTargetLanguage(finalTargetLang);
            setLanguageLoaded(true);
        });
    }, []);

    /** Known words counted in this frame, for the language counted (null: none, count again when needed). */
    const localKnownRef = useRef<{ language: string; count: number } | null>(null);

    const refreshLinguaStats = useCallback(async () => {
        const { metheusTargetLanguage, language, metheusReadingsEnabled, showSecondarySubtitles } = await settings.get([
            'metheusTargetLanguage',
            'language',
            'metheusReadingsEnabled',
            'showSecondarySubtitles',
        ]);
        setReadingsEnabled(metheusReadingsEnabled !== false);
        setTranslationEnabled(showSecondarySubtitles !== false);
        const targetLang = metheusTargetLanguage || 'en';
        const uiLang = resolveUiLanguage(language);

        setTargetLanguage(targetLang);
        setI18nLanguage(uiLang);

        const local = localKnownRef.current;
        const stats = await readPillStats(
            browser.storage.local,
            targetLang,
            local?.language === targetLang ? local.count : undefined
        );
        // Counted here (the web never sent its total): later changes adjust it from the storage events.
        localKnownRef.current = stats.knownFromWeb ? null : { language: targetLang, count: stats.knownWords };
        setKnownWords(stats.knownWords);
        setStreak(stats.streak);
        setDailyMined(stats.dailyMined);
    }, []);

    // Fetch vocabulary stats on mount
    useEffect(() => {
        void refreshLinguaStats();

        const storageListener = (changes: Record<string, any>, areaName: string) => {
            if (areaName !== 'local' && areaName !== 'session') return;
            const local = localKnownRef.current;
            if (areaName === 'local' && local) {
                const delta = storedWordsCountChange(changes || {}, local.language, isKnownWordStatus);
                localKnownRef.current = delta === undefined ? null : { ...local, count: local.count + delta };
            }
            const touched = Object.keys(changes || {});
            const hasRelevantChange = touched.some(
                (key) =>
                    key === 'ln_stats' ||
                    isVocabularyStorageKey(key) ||
                    key === 'ln_cached_target_language' ||
                    key.startsWith('ln_daily_mined_')
            );
            if (hasRelevantChange) void refreshLinguaStats();
        };

        const runtimeListener = (request: any) => {
            const command = request?.message?.command ?? request?.command;
            if (
                command === 'metheus-word-status-updated' ||
                command === 'settings-updated' ||
                command === 'METHEUS_CONFIG_UPDATED'
            ) {
                void refreshLinguaStats();
            }
        };

        browser.storage.onChanged.addListener(storageListener);
        browser.runtime.onMessage.addListener(runtimeListener);

        return () => {
            browser.storage.onChanged.removeListener(storageListener);
            browser.runtime.onMessage.removeListener(runtimeListener);
        };
    }, [refreshLinguaStats]);

    const handleOpenSidePanel = useCallback(() => {
        browser.runtime.sendMessage({
            sender: 'asbplayerv2',
            message: { command: 'toggle-side-panel' },
        });
    }, []);

    const handleHideOverlay = useCallback(async () => {
        // Persist hidden state for both pill and subtitles
        await browser.storage.local.set({
            ln_global_pill_hidden: true,
            streamingDisplaySubtitles: false,
        });

        // Tell parent to hide the pill
        window.parent.postMessage(
            {
                sender: 'asbplayer-mobile-overlay',
                message: { command: 'hide-overlay' },
            },
            '*'
        );

        // Tell video scripts to hide subtitle overlay
        browser.runtime
            .sendMessage({
                sender: 'asbplayer-mobile-overlay-to-video',
                message: { command: 'hide-all-subtitles' },
            })
            .catch(() => {});
    }, []);

    const handleToggleOverlay = useCallback(() => {
        // Tell parent to toggle colorize (toggles web text painting & video subtitles)
        window.parent.postMessage(
            {
                sender: 'asbplayer-mobile-overlay',
                message: { command: 'toggle-colorize' },
            },
            '*'
        );
    }, []);

    const handleToggleReadings = useCallback(async () => {
        const { metheusReadingsEnabled } = await settings.get(['metheusReadingsEnabled']);
        const enabled = metheusReadingsEnabled === false;
        await settings.set({ metheusReadingsEnabled: enabled });
        setReadingsEnabled(enabled);
        // Los videos abiertos releen el ajuste y redibujan el subtítulo.
        browser.runtime
            .sendMessage({ sender: 'asbplayer-settings', message: { command: 'settings-updated' } })
            .catch(() => {});
    }, []);

    const handleToggleTranslation = useCallback(async () => {
        const { showSecondarySubtitles } = await settings.get(['showSecondarySubtitles']);
        const enabled = showSecondarySubtitles === false;
        await settings.set({ showSecondarySubtitles: enabled });
        setTranslationEnabled(enabled);
        browser.runtime
            .sendMessage({ sender: 'asbplayer-settings', message: { command: 'settings-updated' } })
            .catch(() => {});
    }, []);

    const handleDragDelta = useCallback((deltaX: number, deltaY: number = 0) => {
        window.parent.postMessage(
            {
                sender: 'asbplayer-mobile-overlay',
                message: { command: 'pill-drag-delta', source: 'global', deltaX, deltaY },
            },
            '*'
        );
    }, []);

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            if (event.data?.sender !== 'asbplayer-page-colorizer') {
                return;
            }

            if (event.data?.message?.command !== 'global-playback-state') {
                return;
            }

            setIsPlaying(Boolean(event.data?.message?.isPlaying));
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, []);

    const handleDragEnd = useCallback(() => {
        window.parent.postMessage(
            {
                sender: 'asbplayer-mobile-overlay',
                message: { command: 'pill-drag-end', source: 'global' },
            },
            '*'
        );
    }, []);

    // Wait for language and i18n to be ready
    if (!languageLoaded || !i18nInitialized) {
        return null;
    }

    return (
        <StyledEngineProvider injectFirst>
            <ThemeProvider theme={theme}>
                <CssBaseline />
                <TransparentBackground />
                <SmartHudPill
                    streak={streak}
                    dailyGoalCurrent={dailyMined}
                    dailyGoalTotal={20}
                    languageCode={targetLanguage}
                    knownWordsCount={knownWords}
                    onOpenSidePanel={handleOpenSidePanel}
                    onHideOverlay={handleHideOverlay}
                    onToggleOverlay={handleToggleOverlay}
                    colorsEnabled={colorsEnabled}
                    readingsEnabled={readingsEnabled}
                    onToggleReadings={handleToggleReadings}
                    translationEnabled={translationEnabled}
                    onToggleTranslation={handleToggleTranslation}
                    onDragDelta={handleDragDelta}
                    onDragEnd={handleDragEnd}
                    isPlaying={isPlaying}
                />
            </ThemeProvider>
        </StyledEngineProvider>
    );
};

const root = document.getElementById('root');
if (root) {
    createRoot(root).render(<SmartHubPillContent />);
}
