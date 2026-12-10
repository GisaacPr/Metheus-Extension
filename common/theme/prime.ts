/**
 * PRIME: unica fuente de valores de diseno (colores, radios, sombras, tiempos).
 * Lo leen el tema de Material UI (theme.ts) y, via common/styles/metheus-prime.css
 * (que debe coincidir con este archivo; lo verifica prime.test.ts), los estilos del shadow DOM.
 * No incluye la paleta de subtitulos (contrato en metheus-subtitle.css).
 */
export const PRIME = {
    color: {
        accent: '#00F0FF',
        accentHover: '#33F3FF',
        accentActive: '#00C0CC',
        accentRgb: '0, 240, 255',
        accentSoft: 'rgba(0, 240, 255, 0.12)',
        accentBorder: 'rgba(0, 240, 255, 0.35)',
        /** Tinta cyan legible sobre fondo claro (>= 4,5:1 sobre blanco). */
        inkLight: '#007A8A',
        /** Verde y amarillo legibles sobre fondo claro. */
        successInkLight: '#15803D',
        warningInkLight: '#854D0E',
        /** L+1 (palabra comprensible): violeta; coincide con el contrato de subtitulos (#a855f7). */
        violet: '#A855F7',
        violetInkLight: '#7E22CE',
        success: '#39FF14',
        learning: '#FCEE0A',
        danger: '#FE1038',
        onAccent: '#000000',
        bg: '#000000',
        paper: '#111111',
        paperLight: '#FFFFFF',
        /** Superficie de modales y cartel de diccionario (modo oscuro). */
        surface: '#0A0A0A',
        divider: '#161618',
        text: '#FFFFFF',
        textSecondary: '#CBCBCB',
        textMuted: '#8A8A8A',
        glass: 'rgba(0, 0, 0, 0.75)',
        glassBorder: 'rgba(255, 255, 255, 0.15)',
    },
    radius: { sm: 8, md: 12, lg: 16, xl: 24, full: 9999 },
    shadow: {
        e1: '0 1px 2px rgba(0, 0, 0, 0.5)',
        e2: '0 4px 12px rgba(0, 0, 0, 0.5)',
        e3: '0 16px 40px rgba(0, 0, 0, 0.6)',
        glow: '0 0 0 1px rgba(0, 240, 255, 0.35), 0 0 24px rgba(0, 240, 255, 0.18)',
    },
    time: { fast: '100ms', base: '200ms', slow: '300ms' },
    ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
} as const;

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Variables CSS `--prime-*` equivalentes (para tests y para inyectar si hiciera falta). */
export const primeCssVariables = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(PRIME.color)) out[`--prime-${kebab(k)}`] = v;
    for (const [k, v] of Object.entries(PRIME.radius)) out[`--prime-r-${k}`] = `${v}px`;
    for (const [k, v] of Object.entries(PRIME.shadow)) out[`--prime-${k === 'glow' ? 'glow' : `shadow-${k}`}`] = v;
    for (const [k, v] of Object.entries(PRIME.time)) out[`--prime-t-${k}`] = v;
    out['--prime-ease'] = PRIME.ease;
    return out;
};
