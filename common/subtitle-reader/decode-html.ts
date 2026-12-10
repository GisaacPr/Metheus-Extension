/**
 * Turns a subtitle cue into plain text. DOMParser builds an inert document: unlike innerHTML on a
 * live element, nothing in the cue (img onerror, etc.) can load resources or run script while we
 * read it. Ruby readings (<rt>) are dropped and only the base text is kept.
 */
export const decodeHtml = (text: string): string => {
    const doc = new DOMParser().parseFromString(text, 'text/html');

    for (const rubyTextElement of [...doc.body.getElementsByTagName('rt')]) {
        rubyTextElement.remove();
    }

    // textContent drops <br> without a trace, gluing the words on each side ("Jerry<br>dos" -> "Jerrydos").
    for (const lineBreak of [...doc.body.getElementsByTagName('br')]) {
        lineBreak.replaceWith('\n');
    }

    return doc.body.textContent ?? '';
};
