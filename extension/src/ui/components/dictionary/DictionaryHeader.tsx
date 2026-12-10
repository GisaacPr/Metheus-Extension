import React from 'react';
import { AudioLines, Volume2, X } from 'lucide-react';
import { isKnownWordStatus, isLearningWordStatus } from '@metheus/common/word-status';
import { cn } from '../../utils';
import { useTranslation } from '../../hooks';

interface DictionaryHeaderProps {
    word: string;
    phonetic?: string;
    status?: number;
    badges: {
        type: 'pos' | 'level' | 'frequency' | 'other';
        label: string;
        color?: string;
    }[];
    onSpeak: () => void;
    isSpeaking: boolean;
    translation?: string | null;
    anchoredTranslation?: string | null;
    translationCandidates?: string[];
    themeType?: 'dark' | 'light';
    density?: 'comfortable' | 'compact';
    surfaceKind?: 'video' | 'text';
    onClose?: () => void;
}

export const DictionaryHeader: React.FC<DictionaryHeaderProps> = ({
    word,
    phonetic,
    status = 0,
    badges,
    onSpeak,
    isSpeaking,
    translation,
    anchoredTranslation,
    translationCandidates = [],
    themeType = 'dark',
    density = 'comfortable',
    surfaceKind = 'video',
    onClose,
}) => {
    const { t } = useTranslation();
    const isCompact = density === 'compact';
    const sanitizeDisplayText = (value: string) =>
        value
            .replace(/\[\[\[|\]\]\]/g, '')
            .replace(/\[\s*\/?\s*ln\s*\]/gi, '')
            .trim();

    const stripDiacritics = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    const renderHighlightedContext = (fullText: string, candidates: string[] = []) => {
        const rawText = String(fullText || '').trim();
        const markerMatch = rawText.match(/\[ln\]\s*(.*?)\s*\[\/ln\]/i);
        if (markerMatch && markerMatch.index !== undefined) {
            const before = rawText.slice(0, markerMatch.index);
            const highlighted = markerMatch[1] || '';
            const after = rawText.slice(markerMatch.index + markerMatch[0].length);

            return (
                <>
                    {before}
                    <span className="font-semibold text-white underline decoration-white/40 decoration-2 underline-offset-4">
                        {highlighted}
                    </span>
                    {after}
                </>
            );
        }

        const text = sanitizeDisplayText(fullText.trim());
        const stopwords = new Set([
            'de',
            'del',
            'la',
            'las',
            'el',
            'los',
            'un',
            'una',
            'y',
            'o',
            'que',
            'con',
            'por',
            'para',
            'the',
            'and',
            'for',
            'with',
            'from',
            'that',
            'this',
            'those',
            'these',
        ]);
        const candidatePool: string[] = [];
        const seenCandidates = new Set<string>();
        for (const rawValue of candidates) {
            const parts = String(rawValue || '')
                .split(/[;,/]/)
                .map((part) => sanitizeDisplayText(part.trim()))
                .filter(Boolean);

            for (const cleaned of parts) {
                const normalizedCleaned = stripDiacritics(cleaned).toLowerCase();
                if (!seenCandidates.has(normalizedCleaned)) {
                    seenCandidates.add(normalizedCleaned);
                    candidatePool.push(cleaned);
                }

                const tokens = cleaned
                    .split(/\s+/)
                    .map((token) => token.replace(/^[^A-Za-zÀ-ÿ0-9]+|[^A-Za-zÀ-ÿ0-9]+$/g, '').trim())
                    .filter((token) => token.length >= 4 && !stopwords.has(token.toLowerCase()))
                    .sort((a, b) => b.length - a.length);

                for (const token of tokens) {
                    const normalizedToken = stripDiacritics(token).toLowerCase();
                    if (seenCandidates.has(normalizedToken)) {
                        continue;
                    }
                    seenCandidates.add(normalizedToken);
                    candidatePool.push(token);
                }
            }
        }

        if (candidatePool.length === 0) {
            return text;
        }

        const normalizedFull = stripDiacritics(text).toLowerCase();
        let matchedTarget: string | null = null;
        let matchStart = -1;
        let matchEnd = -1;

        for (const candidate of candidatePool) {
            const normalizedCandidate = stripDiacritics(candidate).toLowerCase();
            const escaped = normalizedCandidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const pattern = new RegExp(`\\b${escaped}\\b`, 'i');
            const match = pattern.exec(normalizedFull);
            if (match && match.index !== undefined) {
                matchedTarget = candidate;
                matchStart = match.index;
                matchEnd = match.index + match[0].length;
                break;
            }
        }

        if (matchStart === -1 || matchEnd === -1) {
            for (const candidate of candidatePool) {
                const normalizedCandidate = stripDiacritics(candidate).toLowerCase();
                const index = normalizedFull.indexOf(normalizedCandidate);
                if (index !== -1) {
                    matchedTarget = candidate;
                    matchStart = index;
                    matchEnd = index + normalizedCandidate.length;
                    break;
                }
            }
        }

        if (matchStart === -1 || matchEnd === -1) {
            return text;
        }

        const originalTarget = text.slice(matchStart, matchEnd) || matchedTarget || '';
        return (
            <>
                {text.slice(0, matchStart)}
                <span className="font-bold text-[#00f0ff] underline decoration-[#00f0ff]/50 underline-offset-4">
                    {originalTarget}
                </span>
                {text.slice(matchEnd)}
            </>
        );
    };

    const roundBtn =
        'w-9 h-9 shrink-0 rounded-full flex items-center justify-center cursor-pointer transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

    const cleanPhonetic = phonetic ? phonetic.replace(/^\/+|\/+$/g, '').trim() : '';
    const hasTranslation = Boolean(anchoredTranslation || translation);

    return (
        <div className="p-5 pb-2 relative text-(color:--dp-text)">
            {/* Top row: Word + Audio + Close */}
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <h2
                        className={cn(
                            'text-[26px] font-bold tracking-tight truncate',
                            // Color of the word state, as on the web: new / learning / known.
                            isKnownWordStatus(status)
                                ? 'text-[#39ff14]'
                                : isLearningWordStatus(status)
                                  ? 'text-[#fcee0a]'
                                  : 'text-white'
                        )}
                        title={word}
                    >
                        {word}
                    </h2>

                    <button
                        onClick={onSpeak}
                        aria-label={t('dictionaryPopup.speakWord')}
                        title={t('dictionaryPopup.speakWord')}
                        aria-pressed={isSpeaking}
                        className={cn(
                            roundBtn,
                            isSpeaking
                                ? 'bg-white text-black'
                                : 'bg-white/[0.08] text-zinc-200 hover:bg-white/[0.16] hover:text-white'
                        )}
                    >
                        {/* Playing: the waves pulse (the static cue is the filled white button). */}
                        {isSpeaking ? (
                            <AudioLines size={18} strokeWidth={2.25} className="motion-safe:animate-pulse" />
                        ) : (
                            <Volume2 size={18} />
                        )}
                    </button>
                </div>

                {onClose && (
                    <button
                        onClick={onClose}
                        className={cn(roundBtn, 'text-zinc-400 hover:text-white hover:bg-white/[0.10]')}
                        title={t('dictionaryPopup.close')}
                        aria-label={t('dictionaryPopup.close')}
                    >
                        <X size={16} />
                    </button>
                )}
            </div>

            {/* Badges & Phonetic Row */}
            {(cleanPhonetic || badges.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 mt-2 min-w-0">
                    {cleanPhonetic && (
                        <span className="font-mono text-[13px] text-zinc-400 font-medium shrink-0 whitespace-nowrap">
                            /{cleanPhonetic}/
                        </span>
                    )}

                    {/* Tags with their own hue (category sky, level amber, frequency green): easier to scan than all gray. */}
                    {badges.map((badge, i) => (
                        <span
                            key={`${badge.type}-${i}`}
                            className={cn(
                                'text-xs font-semibold uppercase tracking-wide px-2.5 py-0.5 rounded-full shrink-0 whitespace-nowrap',
                                badge.type === 'pos'
                                    ? 'bg-sky-500/15 text-sky-300'
                                    : badge.type === 'level'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : badge.type === 'frequency'
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : 'bg-white/[0.08] text-zinc-300'
                            )}
                            title={badge.label}
                        >
                            {badge.label}
                        </span>
                    ))}
                </div>
            )}

            {/* Frase de contexto: solo el tramo con la palabra, 2 líneas como máximo. */}
            {hasTranslation && (
                <div className="mt-3 p-3.5 rounded-2xl border border-white/[0.06] bg-white/[0.06]">
                    <div className="text-[14.5px] leading-relaxed whitespace-normal break-words text-zinc-200 line-clamp-2">
                        {renderHighlightedContext(anchoredTranslation || translation || '', translationCandidates)}
                    </div>
                </div>
            )}
        </div>
    );
};
