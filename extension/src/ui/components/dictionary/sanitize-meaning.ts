/** Strip CSS leaks (e.g. `.mw-parser-output .defdate{...}`) and dangerous HTML from dictionary meaning text. */
export const sanitizeMeaningHtml = (html: string): string =>
    html
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/(?:\.[a-zA-Z][\w-]*(?:\s+\.[a-zA-Z][\w-]*)*\s*\{[^}]*\}\s*)+/g, '')
        .replace(/\s*(class|style)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
        .replace(/<(?!\/?(?:b|i|em|strong|br|sup|sub|span)\b)[^>]+>/gi, '')
        // Allowed tags keep no attributes at all (no onclick/onerror/etc.).
        .replace(/<(\/?)(b|i|em|strong|br|sup|sub|span)\b[^>]*>/gi, '<$1$2>')
        .trim();
