interface Cue {
    start: number;
    end: number;
    text: string;
}

// Los subtitulos automaticos de YouTube cortan por tiempo, no por frase ("...let's go inside and have" /
// "dinner."), y la traduccion por linea heredaba el corte. Se unen hasta cerrar la oracion.
const maxMergedMs = 7000;
const maxMergedChars = 120;
const maxGapMs = 1500;

// Fin de oracion (latina y CJK), tolerando comillas o parentesis de cierre despues.
const sentenceEndRegex = /[.!?…。！？]["'”’)\]]*$/;
// "[Music]", "[Applause]": anotacion de sonido, no habla; no se mezcla con la frase de al lado.
const soundNoteRegex = /^\[[^\]]*\]$/;

export const mergeAsrCues = <T extends Cue>(cues: T[]): T[] => {
    const merged: T[] = [];
    let group: T | undefined;

    for (const cue of cues) {
        if (group !== undefined) {
            const closed = sentenceEndRegex.test(group.text);
            const isolated = soundNoteRegex.test(group.text) || soundNoteRegex.test(cue.text);
            const gap = cue.start - group.end;
            const tooLong =
                Math.max(cue.end, group.end) - group.start > maxMergedMs ||
                group.text.length + 1 + cue.text.length > maxMergedChars;

            if (closed || isolated || gap > maxGapMs || tooLong) {
                merged.push(group);
                group = undefined;
            }
        }

        group =
            group === undefined
                ? { ...cue }
                : { ...group, end: Math.max(group.end, cue.end), text: `${group.text} ${cue.text}` };
    }

    if (group !== undefined) {
        merged.push(group);
    }

    return merged;
};
