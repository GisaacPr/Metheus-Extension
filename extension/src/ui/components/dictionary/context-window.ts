// Tramo de la frase alrededor de la palabra: se traduce y se muestra solo esto (2 líneas como máximo).
// Un texto gigante no se manda a traducir entero y la palabra queda siempre dentro.
const CONTEXT_WINDOW = 90;
export const contextWindow = (text: string, lookupWord: string, max = CONTEXT_WINDOW): string => {
    if (text.length <= max) return text;
    const lookup = lookupWord.trim().toLowerCase();
    const at = lookup ? text.toLowerCase().indexOf(lookup) : -1;
    const center = at === -1 ? 0 : at + lookup.length / 2;
    let start = Math.max(0, Math.min(Math.round(center - max / 2), text.length - max));
    let end = start + max;
    // Cortar en un espacio cercano (en chino o japonés no hay: se corta donde cae).
    if (start > 0) {
        const space = text.indexOf(' ', start);
        if (space !== -1 && space - start < 15 && (at === -1 || space < at)) start = space + 1;
    }
    if (end < text.length) {
        const space = text.lastIndexOf(' ', end);
        if (space !== -1 && end - space < 15 && (at === -1 || space >= at + lookup.length)) end = space;
    }
    return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
};

// El traductor del navegador deja la palabra marcada sin traducir ("subieron a [ln]board[/ln] el barco").
// Comparando con la traducción simple ("subieron a bordo del barco") lo que cambia es la palabra traducida:
// se marca ahí. Si no se puede ubicar con seguridad, null (la frase se muestra sin marca).
const isLetter = (c: string) => /[\p{L}\p{N}]/u.test(c);

export const anchorFromPlain = (plain: string, anchored: string): string | null => {
    // El traductor a veces cambia "…" por "..." en una sola de las dos versiones.
    plain = plain.replace(/\.\.\./g, '…');
    const m = anchored.replace(/\.\.\./g, '…').match(/^(.*?)\[ln][^[]*\[\/ln](.*)$/is);
    if (!m) return null;
    const [, before, after] = m;
    let p = 0;
    while (p < before.length && p < plain.length && before[p] === plain[p]) p++;
    let s = 0;
    while (s < after.length && s < plain.length - p && after[after.length - 1 - s] === plain[plain.length - 1 - s]) s++;
    // Solo palabras enteras dentro del tramo que cambió.
    let start = p;
    let end = plain.length - s;
    if (start > 0 && isLetter(plain[start - 1]) && isLetter(plain[start] || '')) {
        while (start < end && isLetter(plain[start])) start++;
    }
    if (end < plain.length && isLetter(plain[end]) && isLetter(plain[end - 1] || '')) {
        while (end > start && isLetter(plain[end - 1])) end--;
    }
    const middle = plain.slice(start, end).trim();
    if (!middle || middle.length > 40 || middle.split(/\s+/).length > 4) return null;
    const at = plain.indexOf(middle, start);
    return `${plain.slice(0, at)}[ln]${middle}[/ln]${plain.slice(at + middle.length)}`;
};
