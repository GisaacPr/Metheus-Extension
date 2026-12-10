import React, { useState, useEffect } from 'react';
import { Check } from 'lucide-react';
import { UnifiedEntry } from '../../dictionary-adapter';
import { cn } from '../../utils';
import { useTranslation, useGoogleTranslation } from '../../hooks';
import { sanitizeMeaningHtml } from './sanitize-meaning';
import { isEchoOfWord } from '../../../services/word-translation';

interface DictionaryMeaningProps {
    definitions: UnifiedEntry['definitions'];
    /** The word itself: a "translation" equal to it (a name left as it is) is not shown as one. */
    word?: string;
    /** Language of the definitions (the dictionary's). Chrome's on-device translator needs it; 'auto' skips it. */
    language?: string;
    selectedIndex?: number;
    onSelectDefinition?: (index: number) => void;
    onHoverDefinition?: (index?: number) => void;
    onDefinitionTranslation?: (index: number, text: string) => void;
    themeType?: 'dark' | 'light';
    density?: 'comfortable' | 'compact';
    /** Show the original definition instead of its translation (setting metheusOriginalDefinitions). */
    originalDefinitions?: boolean;
}

interface MeaningItemProps {
    def: UnifiedEntry['definitions'][0];
    word?: string;
    language?: string;
    index: number;
    isSelected: boolean;
    onSelect: () => void;
    onHoverChange?: (hovered: boolean) => void;
    onTranslationLoaded?: (index: number, text: string) => void;
    themeType?: 'dark' | 'light';
    density?: 'comfortable' | 'compact';
    originalDefinitions?: boolean;
}

const MeaningItem: React.FC<MeaningItemProps> = ({
    def,
    word,
    language,
    index,
    isSelected,
    onSelect,
    onHoverChange,
    onTranslationLoaded,
    themeType = 'dark',
    density = 'comfortable',
    originalDefinitions = false,
}) => {
    const { locale } = useTranslation();
    const { translateText } = useGoogleTranslation();
    const [translatedMeaning, setTranslatedMeaning] = useState<string | null>(null);
    // Dictionary v2: the word translated in THIS sense, and its category / register.
    const senseTranslation = locale ? def.translations?.[locale.toLowerCase().split('-')[0]] : undefined;
    const wordTranslation = isEchoOfWord(senseTranslation, word) ? undefined : senseTranslation;
    const senseTags = [def.partOfSpeech, def.register, def.domain].filter(Boolean).join(' · ');

    useEffect(() => {
        const source = language?.toLowerCase().split('-')[0] || 'auto';
        if (locale && locale !== (source === 'auto' ? 'en' : source) && !translatedMeaning) {
            const cleanText = def.meaning.replace(/<[^>]*>/g, '');
            let cancelled = false;
            translateText(cleanText, locale, source, {
                cacheKind: 'phrase',
                sourceFingerprint: 'definition-meaning',
                sourceScope: 'private-local',
                word,
            })
                .then((res) => {
                    if (!cancelled && res) {
                        setTranslatedMeaning(res);
                        onTranslationLoaded?.(index, res);
                    }
                })
                .catch((e) => console.warn('[Metheus] Meaning translation failed', e));
            return () => {
                cancelled = true;
            };
        }
    }, [locale, language, def.meaning, translateText, index, onTranslationLoaded, translatedMeaning]);

    return (
        <div
            className={cn(
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
                'group cursor-pointer rounded-2xl border p-3.5 text-left transition-colors duration-75',
                isSelected ? 'border-white/[0.14] bg-white/[0.07]' : 'border-transparent hover:bg-white/[0.04]'
            )}
            onClick={onSelect}
            role="button"
            tabIndex={0}
            aria-pressed={isSelected}
            onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onSelect?.();
                }
            }}
            onMouseEnter={() => onHoverChange?.(true)}
            onMouseLeave={() => onHoverChange?.(false)}
        >
            <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0 space-y-1.5">
                    {(wordTranslation || senseTags) && (
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            {wordTranslation && (
                                <span className="text-[15px] sm:text-[15.5px] font-bold text-white">
                                    {wordTranslation}
                                </span>
                            )}
                            {senseTags && <span className="text-xs font-medium text-sky-300/80">{senseTags}</span>}
                        </div>
                    )}

                    {/* One definition only: the translation, or the original while it loads, if it fails or if
                        the original was chosen (metheusOriginalDefinitions). Both said the same thing twice and
                        the popup fit one sense and a half. The translation is still requested: cards use it. */}
                    {translatedMeaning && !originalDefinitions ? (
                        <div className="text-[15px] sm:text-[15.5px] leading-relaxed font-normal text-zinc-100">
                            {translatedMeaning}
                        </div>
                    ) : (
                        <div
                            className="text-[15px] sm:text-[15.5px] leading-relaxed font-normal text-zinc-100 [&>i]:italic [&>b]:font-bold"
                            dangerouslySetInnerHTML={{ __html: sanitizeMeaningHtml(def.meaning) }}
                        />
                    )}

                    {/* Context note */}
                    {def.context && <p className="text-[13px] italic text-zinc-400 pt-0.5">{def.context}</p>}

                    {/* Synonyms: Larger comfortable pills */}
                    {def.synonyms && def.synonyms.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
                            <span className="text-[13px] font-medium text-zinc-500 mr-0.5">Similar</span>
                            {def.synonyms.slice(0, 5).map((syn, i) => (
                                <span
                                    key={i}
                                    className="text-xs sm:text-[13px] px-2.5 py-0.5 rounded-full bg-sky-500/10 text-sky-200 font-medium"
                                >
                                    {syn}
                                </span>
                            ))}
                        </div>
                    )}
                </div>

                {/* Number / check on the right: the text gets the full width and wraps less. */}
                <div
                    className={cn(
                        'flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums transition-colors duration-75',
                        isSelected ? 'bg-white text-black' : 'text-zinc-500 group-hover:text-zinc-300'
                    )}
                    aria-hidden="true"
                >
                    {isSelected ? <Check size={14} strokeWidth={3} /> : index + 1}
                </div>
            </div>
        </div>
    );
};

export const DictionaryMeaning: React.FC<DictionaryMeaningProps> = ({
    definitions,
    word,
    language,
    selectedIndex,
    onSelectDefinition,
    onHoverDefinition,
    onDefinitionTranslation,
    themeType = 'dark',
    density = 'comfortable',
    originalDefinitions = false,
}) => {
    const { t } = useTranslation();
    if (!definitions || definitions.length === 0) {
        return <div className="text-center py-10 text-sm text-zinc-400">{t('dictionary.popup.no_definitions')}</div>;
    }

    return (
        <div className="space-y-1.5">
            {definitions.map((def, index) => (
                <MeaningItem
                    key={`${index}:${def.meaning}`}
                    def={def}
                    word={word}
                    language={language}
                    index={index}
                    isSelected={selectedIndex === index}
                    onSelect={() => onSelectDefinition?.(index)}
                    onHoverChange={(hovered) => onHoverDefinition?.(hovered ? index : undefined)}
                    onTranslationLoaded={onDefinitionTranslation}
                    themeType={themeType}
                    density={density}
                    originalDefinitions={originalDefinitions}
                />
            ))}
        </div>
    );
};
