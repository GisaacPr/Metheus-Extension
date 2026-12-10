const DIALOGUE_DASH = /^[ \t]*[-‐‑–—]/;

/**
 * The platforms cut each cue into short lines for their own small box ("what does this mean / for the
 * procrastinator?"). Our box is wider: the lines are joined and wrap only where they have to.
 *
 * A line that starts with a dash is another speaker ("-Where were you? / -At home."): that break stays, so the two
 * voices are not read as one sentence.
 *
 * One character for another, so word offsets in the line stay valid.
 */
export function joinPlatformLines(text: string): string {
    if (!/[\r\n]/.test(text)) {
        return text;
    }

    let joined = '';
    for (let i = 0; i < text.length; ++i) {
        const char = text[i];
        if (char !== '\r' && char !== '\n') {
            joined += char;
            continue;
        }

        // In "\r\n" (or blank lines) only the last break can stay one.
        const next = text[i + 1];
        const lastBreak = next !== '\r' && next !== '\n';
        const keep = lastBreak && DIALOGUE_DASH.test(text.slice(i + 1)) && /\S/.test(text.slice(0, i));
        joined += keep ? '\n' : ' ';
    }

    return joined;
}
