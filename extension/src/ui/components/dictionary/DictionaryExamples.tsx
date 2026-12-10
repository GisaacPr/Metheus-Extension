import React, { useState, useEffect } from 'react';
import { AudioLines, Volume2 } from 'lucide-react';
import { UnifiedEntry } from '../../dictionary-adapter';
import { cn } from '../../utils';
import { useTranslation, useGoogleTranslation } from '../../hooks';

interface DictionaryExamplesProps {
    definitions: UnifiedEntry['definitions'];
    /** Dictionary word: its examples come from the translation package when it has them. */
    word?: string;
    onSpeakExample?: (text: string) => void;
    sourceLanguage?: string;
    translationTargetLanguage?: string;
    themeType?: 'dark' | 'light';
    density?: 'comfortable' | 'compact';
    surfaceKind?: 'video' | 'text';
}

export const DictionaryExamples: React.FC<DictionaryExamplesProps> = ({
    definitions,
    word,
    onSpeakExample,
    sourceLanguage = 'en',
    translationTargetLanguage,
    themeType = 'dark',
    density = 'comfortable',
    surfaceKind = 'video',
}) => {
    const { t } = useTranslation();
    const { translateText } = useGoogleTranslation();
    const [speakingExample, setSpeakingExample] = useState<string | null>(null);
    const [translatedExamples, setTranslatedExamples] = useState<Record<string, string>>({});

    const allExamples = React.useMemo(() => {
        if (!definitions) return [];
        return definitions.flatMap((def, defIndex) =>
            (def.examples || []).map((example) => ({
                defIndex,
                example,
            }))
        );
    }, [definitions]);

    useEffect(() => {
        if (!translationTargetLanguage || translationTargetLanguage === sourceLanguage) {
            return;
        }

        const examplesToTranslate = allExamples
            .map(({ example }) => example.sentence)
            .filter((sentence) => sentence && !translatedExamples[sentence]);

        if (examplesToTranslate.length === 0) {
            return;
        }

        let cancelled = false;

        // In parallel: one slow example must not hold back the ones the translation package already has.
        const translateNext = () =>
            examplesToTranslate.slice(0, 5).map(async (sentence) => {
                try {
                    const translation = await translateText(sentence, translationTargetLanguage, sourceLanguage, {
                        cacheKind: 'phrase',
                        sourceFingerprint: 'example-sentence',
                        sourceScope: 'private-local',
                        word,
                    });
                    if (!cancelled && translation) {
                        setTranslatedExamples((prev) => ({
                            ...prev,
                            [sentence]: translation,
                        }));
                    }
                } catch {
                    // Ignore translation errors
                }
            });

        void translateNext();

        return () => {
            cancelled = true;
        };
    }, [allExamples, sourceLanguage, translationTargetLanguage, translateText, word]);

    if (!definitions || definitions.length === 0 || allExamples.length === 0) {
        return <div className="text-center py-10 text-sm text-zinc-400">{t('dictionary.popup.no_examples')}</div>;
    }

    return (
        <div className="space-y-2">
            {allExamples.map(({ defIndex, example }, idx) => {
                const exampleText = example.sentence;
                const isSpeaking = speakingExample === exampleText;
                const grammar = example.grammarNote;
                const exampleTranslation = example.translation || translatedExamples[exampleText];

                return (
                    <div
                        key={`${defIndex}-${idx}`}
                        className="p-3.5 rounded-2xl border border-white/[0.06] bg-white/[0.04] space-y-1.5 text-left"
                    >
                        <div className="flex items-start justify-between gap-3">
                            <p className="text-[15px] leading-relaxed text-zinc-100 flex-1">
                                &ldquo;{exampleText}&rdquo;
                            </p>

                            {onSpeakExample && (
                                <button
                                    onClick={() => onSpeakExample(exampleText)}
                                    className={cn(
                                        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
                                        'w-8 h-8 shrink-0 rounded-full flex items-center justify-center cursor-pointer transition-[color,background-color,scale] duration-150 ease-out active:scale-[0.96]',
                                        isSpeaking
                                            ? 'bg-white text-black'
                                            : 'bg-white/[0.06] text-zinc-400 hover:text-white hover:bg-white/[0.14]'
                                    )}
                                    title={t('dictionaryPopup.listenToExample')}
                                    aria-label={t('dictionaryPopup.listenToExample')}
                                >
                                    {isSpeaking ? (
                                        <AudioLines size={16} className="motion-safe:animate-pulse" />
                                    ) : (
                                        <Volume2 size={16} />
                                    )}
                                </button>
                            )}
                        </div>

                        {exampleTranslation && (
                            <p className="text-[14px] text-zinc-300 leading-snug">{exampleTranslation}</p>
                        )}

                        {grammar && <p className="text-xs text-zinc-400 italic">{grammar}</p>}
                    </div>
                );
            })}
        </div>
    );
};
