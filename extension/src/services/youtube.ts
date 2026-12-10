import { base64ToBuffer, uint8ArrayToBase64 } from '@metheus/common/base64';

// Much of the POT decoding code was provided by @kekulta on https://github.com/killergerbah/asbplayer/pull/733
const computeHash = (input: string, start: number = 0, end: number = input.length) => {
    let hash = 0;

    for (let i = start; i < end; i++) {
        const code = input.charCodeAt(i);
        hash = (Math.imul(31, hash) + code) | 0;
    }

    return hash;
};

const transformData = (data: Uint8Array, videoId: string) => {
    const mid = videoId.length >> 1;
    const [key1, key2] = [computeHash(videoId, 0, mid), computeHash(videoId, mid)];
    const data32 = new Uint32Array(data.buffer);
    const firstWord = data32[0];

    for (let i = 1; i < data32.length; i += 2) {
        let a = firstWord;
        let b = i;
        let c = key1;
        let d = key2;

        for (let round = 0; round < 22; round++) {
            b = ((b >>> 8) | (b << 24)) + a;
            b ^= c + 38293;
            a = ((a << 3) | (a >>> 29)) ^ b;

            d = ((d >>> 8) | (d << 24)) + c;
            d ^= round + 38293;
            c = ((c << 3) | (c >>> 29)) ^ d;
        }

        data32[i] ^= a;
        if (i + 1 < data32.length) {
            data32[i + 1] ^= b;
        }
    }
};

const decodeCachedPoToken = (videoId: string, encodedPoToken: string) => {
    const data = base64ToBuffer(encodedPoToken);
    transformData(data, videoId);

    let index = 4;

    while (index < 7 && data[index] === 0) {
        index++;
    }

    // Not sure if these ever change, they're hardcoded in the original code. It's obviously for some kind of validation.
    const VALIDATION_BYTES = [196, 200, 224, 18];

    for (let i = 0; i < VALIDATION_BYTES.length; i++) {
        if (data[index++] !== VALIDATION_BYTES[i]) {
            return undefined;
        }
    }

    const timestamp = new DataView(data.buffer).getUint32(index);
    index += 4;

    // URL-safe base64 encoding
    const poToken = uint8ArrayToBase64(new Uint8Array(data.buffer, index))
        .replace(/\//g, '_')
        .replace(/\+/g, '-')
        .replace(/=+$/g, '');

    return {
        expires: new Date(timestamp * 1000),
        poToken,
    };
};

type Pot = {
    poToken: string;
    expires: Date;
};

export const decodePoToken = (videoId: string) => {
    // This is somehow hardcoded into base.js, maybe grep for it using regex if unstable.
    const potKeyString = window.sessionStorage.getItem('iU5q-!O9@$');

    if (!potKeyString) {
        return undefined;
    }

    const potKeys = potKeyString.split(',');
    let sessionPoToken: Pot | undefined = undefined;

    for (const key of potKeys) {
        const encodedToken = window.sessionStorage.getItem(key);

        if (!encodedToken) {
            continue;
        }

        const decodedToken = decodeCachedPoToken(videoId, encodedToken);

        if (decodedToken !== undefined) {
            sessionPoToken = decodedToken;
        }
    }

    return sessionPoToken;
};

function extractBracedJSON(text: string, key: string): string | null {
    const keyIdx = text.search(new RegExp(`${key}\\s*=\\s*`));
    if (keyIdx === -1) return null;

    const braceStart = text.indexOf('{', keyIdx);
    if (braceStart === -1) return null;

    let depth = 0;
    let inString = false;
    let escape = false;

    for (let i = braceStart; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escape) {
                escape = false;
            } else if (ch === '\\') {
                escape = true;
            } else if (ch === '"') {
                inString = false;
            }
        } else {
            if (ch === '"') {
                inString = true;
            } else if (ch === '{') {
                depth++;
            } else if (ch === '}') {
                depth--;
                if (depth === 0) {
                    return text.slice(braceStart, i + 1);
                }
            }
        }
    }
    return null;
}

/**
 * Pulls `ytInitialPlayerResponse` out of the page HTML as text. It deliberately does not build a DOM from it:
 * DOMParser is a Trusted Types sink, and feeding it needed a permissive `default` policy that would
 * switch off the page's own protection for everything that runs after us.
 */
export const extractPlayerContext = (pageString: string): any | undefined => {
    const marker = new RegExp('ytInitialPlayerResponse\\s*=\\s*', 'g');
    let match: RegExpExecArray | null;

    while ((match = marker.exec(pageString)) !== null) {
        const jsonStr = extractBracedJSON(pageString.slice(match.index), 'ytInitialPlayerResponse');
        if (!jsonStr) continue;

        try {
            const context = JSON.parse(jsonStr);
            if (context) return context;
        } catch {
            // malformed JSON, try the next occurrence
        }
    }

    return undefined;
};

export const fetchPlayerContextForPage = async () => {
    const pageString = await fetch(window.location.href).then((webResponse) => {
        if (!webResponse.ok) {
            throw new Error(
                `YT Context Retrieval failed with Status ${webResponse.status}/${webResponse.statusText}...`
            );
        }
        return webResponse.text();
    });

    return extractPlayerContext(pageString);
};
