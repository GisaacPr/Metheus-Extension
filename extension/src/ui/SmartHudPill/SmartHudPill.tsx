import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './SmartHudPill.module.css';
import { Flag } from '@metheus/common/components/Flag';
import { readingLanguage } from '../../services/readings/types';

interface Props {
    streak?: number;
    dailyGoalCurrent?: number;
    dailyGoalTotal?: number;
    onOpenSidePanel?: () => void;
    onOpenDashboard?: () => void;
    onOpenSettings?: () => void;
    onHideOverlay?: () => void;
    onToggleOverlay?: () => void;
    /** Colores (painting the page and the subtitles) is on. */
    colorsEnabled?: boolean;
    translationEnabled?: boolean;
    onToggleTranslation?: () => void;
    /** Lecturas sobre el subtítulo (furigana, pinyin...): botón junto a Colores, solo en los idiomas que las tienen. */
    readingsEnabled?: boolean;
    onToggleReadings?: () => void;
    knownWordsCount?: number;
    languageCode?: string;
    isPlaying?: boolean;
    onDragDelta?: (deltaX: number, deltaY: number) => void;
    onDragDeltaX?: (deltaX: number) => void;
    onDragEnd?: () => void;
}

// Flag emoji helper removed in favor of @metheus/common/components/Flag

const MetheusLogo = ({ className }: { className?: string }) => (
    <svg
        viewBox="300 240 420 540"
        xmlns="http://www.w3.org/2000/svg"
        className={`${className} drop-shadow-[0_0_8px_rgba(6,182,212,0.8)] animate-pulse brightness-110`}
    >
        <g className="origin-center">
            <path
                fill="#1CB0F6"
                d="M496 264a156 156 0 0 1 31 30c37 41 70 96 70 153v8l-1 14q22-16 38-39l9-9c8 0 8 0 14 5q18 30 29 63l2 6a205 205 0 0 1-14 173q-17 30-43 50l-6 5c-25 18-58 35-90 35l10-4q42-13 60-54 13-36-4-70-11-17-25-32l-6-6c-8-10-8-10-18-18v-2h-2l-4-7-5-5v-2h-2l-3-11-3-9-1-25c0-6 0-6-6-10-17 0-30 15-42 26l-4 3-26 28-3 4c-26 33-42 72-37 114a106 106 0 0 0 75 79v1a176 176 0 0 1-163-205q11-41 35-76l4-5 23-31 6-7 14-18c52-63 52-63 73-141 2-10 6-11 15-11"
            />
            <path
                fill="#8CE0FF"
                d="M526 502c6 5 6 5 7 11v6q0 17 6 34v5h2c9 11 9 11 9 14h2v2l4 2 8 8 5 5 11 12 4 4c16 19 28 37 27 63v7q-2 32-25 55l-3 4q-20 17-45 24v1l-28 1h-9c-12 0-12 0-16-3l-7-3q-47-20-63-68c-10-39 3-78 26-110l9-12 4-5c47-57 47-57 72-57"
            />
        </g>
    </svg>
);

const SidePanelIcon = ({ className }: { className?: string }) => (
    <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
    >
        <rect width="18" height="18" x="3" y="3" rx="2" />
        <path d="M9 3v18" />
    </svg>
);

const SettingsIcon = ({ className }: { className?: string }) => (
    <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
    >
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.1a2 2 0 0 1-1-1.72v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
    </svg>
);

/** Rayo de minar: el mismo de la web (MiningZap en Metheus), degradado ambar a amarillo con reflejo. */
const MiningZapIcon = ({ className }: { className?: string }) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <defs>
            <linearGradient id="metheus-pill-zap" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#f5b800" />
                <stop offset="1" stopColor="#fcee0a" />
            </linearGradient>
        </defs>
        <path
            d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
            fill="url(#metheus-pill-zap)"
            stroke="url(#metheus-pill-zap)"
            strokeWidth="2"
            strokeLinejoin="round"
        />
        <path d="M12.3 4.6 6.4 10.7" stroke="rgba(255,255,255,0.6)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
);

// Flag emoji helper removed in favor of @metheus/common/components/Flag

// ... (Icons remain the same)

const PaletteIcon = ({ className }: { className?: string }) => (
    <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
    >
        <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
        <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
        <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
        <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
        <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </svg>
);

const SmartHudPill: React.FC<Props> = ({
    streak = 14,
    dailyGoalCurrent = 14,
    dailyGoalTotal = 20,
    onOpenSidePanel,
    onHideOverlay,
    onToggleOverlay,
    colorsEnabled,
    readingsEnabled,
    onToggleReadings,
    translationEnabled,
    onToggleTranslation,
    languageCode,
    knownWordsCount,
    isPlaying,
    onDragDelta,
    onDragDeltaX,
    onDragEnd,
}) => {
    const { t } = useTranslation();
    const [isExpanded, setIsExpanded] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const dragFrameRef = useRef<number | null>(null);
    const passiveRef = useRef<HTMLDivElement>(null);
    const pendingDragRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
    // Removes the window listeners of the drag in progress, if any.
    const detachDragListenersRef = useRef<(() => void) | null>(null);

    const flushDragDeltas = useCallback(() => {
        if (dragFrameRef.current !== null) {
            cancelAnimationFrame(dragFrameRef.current);
            dragFrameRef.current = null;
        }

        const { x, y } = pendingDragRef.current;
        pendingDragRef.current = { x: 0, y: 0 };

        if (Math.abs(x) > 0) {
            onDragDeltaX?.(x);
        }

        if (Math.abs(x) > 0 || Math.abs(y) > 0) {
            onDragDelta?.(x, y);
        }
    }, [onDragDelta, onDragDeltaX]);

    useEffect(() => {
        return () => {
            detachDragListenersRef.current?.();
            detachDragListenersRef.current = null;

            if (dragFrameRef.current !== null) {
                cancelAnimationFrame(dragFrameRef.current);
                dragFrameRef.current = null;
            }
        };
    }, []);

    // Invisible Wall Fix
    useEffect(() => {
        document.body.style.pointerEvents = 'none';
        return () => {
            document.body.style.pointerEvents = '';
        };
    }, []);

    // Broadcast size changes. With the pill's real size the page sizes its iframe to it: a fixed 320x108 frame
    // took the clicks around a ~250x55 pill (Sign up, Create account, the YouTube avatar).
    const pillRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const post = () => {
            const rect = pillRef.current?.getBoundingClientRect();
            window.parent.postMessage(
                {
                    sender: 'asbplayer-mobile-overlay',
                    message: {
                        command: 'pill-state-changed',
                        isExpanded,
                        width: rect ? Math.ceil(rect.width) : undefined,
                        height: rect ? Math.ceil(rect.height) : undefined,
                    },
                },
                '*'
            );
        };
        post();
        if (isExpanded || !pillRef.current || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(post);
        observer.observe(pillRef.current);
        return () => observer.disconnect();
    }, [isExpanded]);

    const toggleExpand = () => setIsExpanded(!isExpanded);

    // Escape closes the expanded menu and returns focus to the pill
    useEffect(() => {
        if (!isExpanded) {
            return;
        }

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setIsExpanded(false);
                passiveRef.current?.focus();
            }
        };

        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [isExpanded]);

    const handlePassiveKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            toggleExpand();
        }
    };

    const handlePassivePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (target.closest('button,a,input,textarea,select')) {
            return;
        }

        const initialScreenX = event.screenX;
        const initialScreenY = event.screenY;
        let lastScreenX = event.screenX;
        let lastScreenY = event.screenY;
        let moved = false;
        const dragThresholdPx = 4;
        setIsDragging(true);

        event.currentTarget.setPointerCapture?.(event.pointerId);

        const handlePointerMove = (moveEvent: PointerEvent) => {
            const deltaX = lastScreenX - moveEvent.screenX;
            const deltaY = moveEvent.screenY - lastScreenY;
            lastScreenX = moveEvent.screenX;
            lastScreenY = moveEvent.screenY;

            if (
                !moved &&
                (Math.abs(moveEvent.screenX - initialScreenX) >= dragThresholdPx ||
                    Math.abs(moveEvent.screenY - initialScreenY) >= dragThresholdPx)
            ) {
                moved = true;
            }

            if (Math.abs(deltaX) > 0 || Math.abs(deltaY) > 0) {
                pendingDragRef.current.x += deltaX;
                pendingDragRef.current.y += deltaY;

                if (dragFrameRef.current === null) {
                    dragFrameRef.current = requestAnimationFrame(() => {
                        dragFrameRef.current = null;
                        flushDragDeltas();
                    });
                }
            }
        };

        const detachDragListeners = () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            window.removeEventListener('pointercancel', handlePointerUp);

            if (detachDragListenersRef.current === detachDragListeners) {
                detachDragListenersRef.current = null;
            }
        };

        const handlePointerUp = () => {
            detachDragListeners();
            flushDragDeltas();
            setIsDragging(false);
            onDragEnd?.();

            if (!moved) {
                if (isExpanded) {
                    setIsExpanded(false);
                } else {
                    toggleExpand();
                }
            }
        };

        // A drag that never got its pointerup (e.g. a second pointer) must not leave listeners behind.
        detachDragListenersRef.current?.();
        detachDragListenersRef.current = detachDragListeners;
        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        window.addEventListener('pointercancel', handlePointerUp);
    };

    const handleOpenAppearance = () => {
        // Open side panel (only opens, never closes) and switch to appearance tab
        browser.storage.local.set({ pendingSidePanelTab: 'appearance' });
        browser.runtime.sendMessage({
            sender: 'asbplayerv2',
            message: { command: 'open-side-panel' },
        });
        setIsExpanded(false);
    };

    const handleOpenSettings = () => {
        // Open side panel (only opens, never closes) and switch to settings tab
        browser.storage.local.set({ pendingSidePanelTab: 'settings' });
        browser.runtime.sendMessage({
            sender: 'asbplayerv2',
            message: { command: 'open-side-panel' },
        });
        setIsExpanded(false);
    };

    const readingsLang = readingLanguage(languageCode);

    const renderContent = () => {
        return (
            <>
                <button className={styles.actionButton} onClick={onOpenSidePanel}>
                    <SidePanelIcon className={styles.actionIcon} />
                    {t('smartPill.sidePanel')}
                </button>

                <button className={styles.actionButton} onClick={handleOpenAppearance}>
                    <PaletteIcon className={styles.actionIcon} />
                    {t('smartPill.appearance')}
                </button>

                <button className={styles.actionButton} onClick={handleOpenSettings}>
                    <SettingsIcon className={styles.actionIcon} />
                    {t('smartPill.settings')}
                </button>

                <div className={styles.footer}>
                    <div className={styles.hideButtonGroup}>
                        <button
                            className={styles.hideButton}
                            onClick={(e) => {
                                e.stopPropagation();
                                onHideOverlay?.();
                            }}
                        >
                            {t('smartPill.hide')}
                        </button>
                        <button
                            className={`${styles.hideButton} ${colorsEnabled ? styles.hideButtonOn : ''}`}
                            aria-pressed={!!colorsEnabled}
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleOverlay?.();
                            }}
                        >
                            {t('smartPill.overlay')}
                        </button>
                        <button
                            className={`${styles.hideButton} ${translationEnabled ? styles.hideButtonOn : ''}`}
                            aria-pressed={!!translationEnabled}
                            onClick={(e) => {
                                e.stopPropagation();
                                onToggleTranslation?.();
                            }}
                        >
                            {t('smartPill.hoverTranslation')}
                        </button>
                        {readingsLang && onToggleReadings && (
                            <>
                                <button
                                    className={`${styles.hideButton} ${readingsEnabled ? styles.hideButtonOn : ''}`}
                                    aria-pressed={!!readingsEnabled}
                                    title={t(readingsEnabled ? 'readings.hide' : 'readings.show', {
                                        name: t(`readings.title_${readingsLang}`),
                                    })}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleReadings();
                                    }}
                                >
                                    {t(
                                        readingsLang === 'ko' || readingsLang === 'ru'
                                            ? `readings.short_${readingsLang}`
                                            : `readings.title_${readingsLang}`
                                    )}
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </>
        );
    };

    return (
        <div className={styles.container}>
            <div
                ref={pillRef}
                className={`${styles.pill} ${isExpanded ? styles.expanded : ''} ${isPlaying && !isExpanded ? styles.transparent : ''}`}
            >
                {/* Passive Content */}
                <div
                    ref={passiveRef}
                    className={styles.passiveContent}
                    role="button"
                    tabIndex={0}
                    aria-expanded={isExpanded}
                    aria-label={t('smartPill.toggleMenu')}
                    onKeyDown={handlePassiveKeyDown}
                    onPointerDown={handlePassivePointerDown}
                    style={{
                        width: '100%',
                        justifyContent: 'center',
                        cursor: isDragging ? 'grabbing' : 'grab',
                        pointerEvents: 'auto',
                        userSelect: 'none',
                        touchAction: 'none',
                    }}
                >
                    {languageCode && (
                        <>
                            <div className={styles.streakContainer}>
                                <Flag
                                    code={languageCode}
                                    style={{ width: 28, height: 21, borderRadius: 999, objectFit: 'cover' }}
                                />
                                {knownWordsCount !== undefined && <span>{knownWordsCount}</span>}
                            </div>
                            <div className={styles.separator} />
                        </>
                    )}
                    <div className={styles.streakContainer}>
                        <MetheusLogo className={styles.fireIcon} />
                        <span>{streak}</span>
                    </div>

                    <div className={styles.separator} />

                    <div className={styles.streakContainer}>
                        <MiningZapIcon className={styles.gemIcon} />
                        <span>
                            {dailyGoalCurrent}/{dailyGoalTotal}
                        </span>
                    </div>
                </div>

                {/* Drawer */}
                <div className={`${styles.drawer} ${isExpanded ? styles.drawerOpen : ''}`}>
                    <div className={styles.activeContent}>{renderContent()}</div>
                </div>
            </div>
        </div>
    );
};

export default SmartHudPill;
