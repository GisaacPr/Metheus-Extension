/**
 * Texto de un archivo de subtitulos. `File.text()` siempre decodifica UTF-8, y muchos .srt/.ass sueltos no lo son:
 * los japoneses de kitsunekko suelen venir en Shift_JIS, los en espanol o frances en Windows-1252 (Latin-1), y los
 * hechos en Windows a veces en UTF-16. Decodificados como UTF-8 salian llenos de U+FFFD.
 */
const hiragana = /[ぁ-ゟ]/;

const decode = (encoding: string, bytes: Uint8Array, fatal = false) => {
    try {
        return new TextDecoder(encoding, { fatal }).decode(bytes);
    } catch {
        return undefined;
    }
};

export const decodeSubtitleBytes = (bytes: Uint8Array): string => {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return decode('utf-16le', bytes) ?? '';
    }

    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        return decode('utf-16be', bytes) ?? '';
    }

    // El decodificador UTF-8 ya saca el BOM.
    const utf8 = decode('utf-8', bytes) ?? '';
    let invalid = 0;
    let validNonAscii = 0;

    for (let i = 0; i < utf8.length; i++) {
        const code = utf8.charCodeAt(i);

        if (code === 0xfffd) {
            ++invalid;
        } else if (code > 0x7f) {
            ++validNonAscii;
        }
    }

    // Un UTF-8 con algun byte roto sigue siendo UTF-8: solo se cambia de codificacion cuando casi nada es UTF-8 valido.
    if (invalid === 0 || validNonAscii >= invalid) {
        return utf8;
    }

    // Shift_JIS solo si da hiragana: un Latin-1 o un GBK tambien pueden decodificar sin error como Shift_JIS, pero
    // nunca dan hiragana (en Shift_JIS empieza con 0x82, que no aparece en esos textos).
    const shiftJis = decode('shift_jis', bytes, true);

    if (shiftJis !== undefined && hiragana.test(shiftJis)) {
        return shiftJis;
    }

    return decode('windows-1252', bytes) ?? utf8;
};
