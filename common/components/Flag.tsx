import React from 'react';
// Solo las banderas que la app usa (nada de `import * as`: arrastraba ~240 KB con las de todos los paises).
import {
    BG,
    CN,
    CZ,
    DE,
    DK,
    EE,
    ES,
    FI,
    FR,
    GB,
    GR,
    HR,
    HU,
    ID,
    IL,
    IN,
    IR,
    IT,
    JP,
    KR,
    LT,
    LV,
    MY,
    NL,
    NO,
    PL,
    PT,
    RO,
    RU,
    SA,
    SE,
    SI,
    SK,
    TH,
    TR,
    UA,
    US,
    VA,
    VN,
} from 'country-flag-icons/react/3x2';
import Box from '@mui/material/Box';

interface FlagProps {
    code: string;
    className?: string;
    style?: React.CSSProperties;
}

// Map language codes to the flag of their country (ISO 3166-1 alpha-2)
const LANG_TO_FLAG: Record<string, typeof US> = {
    en: US,
    es: ES,
    fr: FR,
    de: DE,
    it: IT,
    pt: PT,
    ru: RU,
    zh: CN,
    ja: JP,
    ko: KR,
    ar: SA,
    hi: IN,
    tr: TR,
    pl: PL,
    nl: NL,
    sv: SE,
    no: NO,
    da: DK,
    fi: FI,
    el: GR,
    vi: VN, // Vietnamese
    id: ID, // Indonesian
    hu: HU, // Hungarian
    la: VA, // Latin (Vatican)
    he: IL, // Hebrew
    th: TH, // Thai
    cs: CZ, // Czech
    ro: RO, // Romanian
    bg: BG, // Bulgarian
    uk: UA, // Ukrainian
    ms: MY, // Malay
    hr: HR, // Croatian
    sk: SK, // Slovak
    sl: SI, // Slovenian
    et: EE, // Estonian
    lv: LV, // Latvian
    lt: LT, // Lithuanian
    fa: IR, // Persian
};

export function Flag({ code, className, style }: FlagProps) {
    const FlagComponent = LANG_TO_FLAG[code.toLowerCase()] || GB;

    return (
        <Box
            component="div"
            sx={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '4px', // rounded-md
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)', // shadow-md
                border: '1px solid rgba(255, 255, 255, 0.1)', // ring-1 ring-white/10 (sort of)
                width: '100%',
                height: '100%',
                aspectRatio: '3/2',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                ...style,
            }}
            className={className}
        >
            <FlagComponent style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            {/* Glass shine effect */}
            <Box
                sx={{
                    position: 'absolute',
                    inset: 0,
                    background: 'linear-gradient(to top right, rgba(255,255,255,0.2), transparent)',
                    pointerEvents: 'none',
                }}
            />
        </Box>
    );
}
