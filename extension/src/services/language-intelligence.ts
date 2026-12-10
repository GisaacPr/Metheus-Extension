export type LanguageConfidence = 'high' | 'medium' | 'low';

export type ConfidenceReason =
    | 'surface-match'
    | 'lemma-match'
    | 'pos-match'
    | 'definition-context-overlap'
    | 'semantic-context-match'
    | 'translated-context-match'
    | 'online-variant'
    | 'local-translation'
    | 'ai-fallback';

export interface LexicalAnalysisResult {
    sourceLanguage: string;
    surface: string;
    normalizedSurface: string;
    lemma: string | null;
    lookupVariants: string[];
    languageConfidence: LanguageConfidence;
    usedRuleBasedFallback: boolean;
}

export interface HoverSenseCandidate {
    senseKey: string;
    translation: string;
    meaning: string;
    shortDefinition?: string;
    translations: string[];
    examples: string[];
    source: 'local-translation' | 'online-translation' | 'translated-synonym' | 'cached-lexeme' | 'ai-fallback';
    lemma: string | null;
    matchedVariant: string | null;
    pos: string | null;
    score?: number;
    confidenceReasons?: ConfidenceReason[];
}

export interface HoverResolutionResult {
    bestCandidate: HoverSenseCandidate;
    orderedCandidates: HoverSenseCandidate[];
    confidence: 'high' | 'medium' | 'low';
    confidenceReasons: ConfidenceReason[];
    usedLemma: boolean;
}
