import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface HoverDefinitionStackProps {
    isOpen: boolean;
    anchorRect: DOMRect;
    bestTranslation: string;
    alternatives: string[];
    isLoading: boolean;
}

export const HoverDefinitionStack: React.FC<HoverDefinitionStackProps> = ({
    isOpen,
    anchorRect,
    bestTranslation,
    alternatives,
    isLoading,
}) => {
    const { t } = useTranslation();
    const towerRef = useRef<HTMLDivElement>(null);
    const [dismissed, setDismissed] = useState(false);
    const [coords, setCoords] = useState({ left: 0, top: 0 });

    const visibleAlternatives = useMemo(() => alternatives.filter(Boolean).slice(0, 3), [alternatives]);
    const stackedTranslations = useMemo(
        () => [...visibleAlternatives, bestTranslation].filter(Boolean),
        [visibleAlternatives, bestTranslation]
    );

    // Re-arm whenever the stack is shown for a new anchor/word
    useEffect(() => {
        setDismissed(false);
    }, [isOpen, anchorRect, bestTranslation]);

    // Escape dismisses the hover stack without moving focus
    useEffect(() => {
        if (!isOpen || dismissed) {
            return;
        }

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setDismissed(true);
            }
        };

        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [isOpen, dismissed]);

    useLayoutEffect(() => {
        if (!isOpen) {
            return;
        }

        const node = towerRef.current;
        const width = node?.offsetWidth || 320;
        const height = node?.offsetHeight || 220;
        const horizontalPadding = 12;
        const topPadding = 10;

        const centerX = anchorRect.left + anchorRect.width / 2;
        const left = Math.min(
            Math.max(centerX, horizontalPadding + width / 2),
            window.innerWidth - horizontalPadding - width / 2
        );

        let top = anchorRect.top - 8;
        if (top - height < topPadding) {
            top = height + topPadding;
        }

        setCoords({ left, top });
    }, [isOpen, anchorRect, stackedTranslations.length, isLoading]);

    // Nothing to show once loading ends (no translation found): an empty black box is worse than no box.
    if (!isOpen || dismissed || (!isLoading && stackedTranslations.length === 0)) {
        return null;
    }

    return (
        <div
            role="status"
            aria-live="polite"
            aria-busy={isLoading}
            aria-label={t('smartPill.hoverTranslation')}
            className="pointer-events-none fixed z-[2147483646]"
            style={{
                left: coords.left,
                top: coords.top,
                transform: 'translate(-50%, -100%)',
                width: 'max-content',
                maxWidth: 'min(340px, calc(100vw - 20px))',
            }}
        >
            <div
                ref={towerRef}
                className="overflow-hidden rounded-2xl border border-white/10 bg-[#0c0c0e]/95 backdrop-blur-2xl shadow-[0_20px_50px_rgba(0,0,0,0.75)]"
            >
                {isLoading ? (
                    <div className="px-4 py-3">
                        <div className="flex items-center gap-1.5" aria-hidden="true">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#00f0ff] motion-safe:animate-pulse" />
                            <span
                                className="h-1.5 w-1.5 rounded-full bg-[#00f0ff]/70 motion-safe:animate-pulse"
                                style={{ animationDelay: '0.12s' }}
                            />
                            <span
                                className="h-1.5 w-1.5 rounded-full bg-[#00f0ff]/40 motion-safe:animate-pulse"
                                style={{ animationDelay: '0.24s' }}
                            />
                        </div>
                    </div>
                ) : (
                    <div className="divide-y divide-white/[0.08]">
                        {stackedTranslations.map((translation, index) => {
                            const isBottomMatch = index === stackedTranslations.length - 1;
                            return (
                                <div
                                    key={`${translation}-${index}`}
                                    className={
                                        isBottomMatch
                                            ? 'bg-[#00f0ff]/10 px-4 py-2.5'
                                            : 'bg-transparent px-3.5 py-2 hover:bg-white/[0.04]'
                                    }
                                >
                                    <p
                                        className={
                                            isBottomMatch
                                                ? 'text-center text-[16px] font-bold leading-snug text-[#00f0ff]'
                                                : 'text-center text-[13.5px] font-medium leading-snug text-zinc-300'
                                        }
                                    >
                                        {translation}
                                    </p>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
};
