import { DisplaySet, parseDisplaySets } from 'pgs-parser';

// OffscreenCanvas not in lib.dom.d.ts
// @ts-ignore
function parse(fileStream: ReadableStream, canvas: OffscreenCanvas) {
    let currentImageDisplaySet: DisplaySet | undefined;
    let imageDataArray: Uint8ClampedArray | undefined;

    fileStream.pipeThrough(parseDisplaySets()).pipeTo(
        new WritableStream<DisplaySet>({
            close() {
                postMessage({
                    command: 'finished',
                });
            },
            abort(error) {
                postMessage({
                    command: 'error',
                    error,
                });
            },
            async write(displaySet, controller) {
                if (displaySet.objectDefinitionSegments.length > 0) {
                    if (currentImageDisplaySet === undefined) {
                        currentImageDisplaySet = displaySet;
                    }
                } else if (currentImageDisplaySet !== undefined) {
                    const screenWidth = currentImageDisplaySet.presentationCompositionSegment.width;
                    const screenHeight = currentImageDisplaySet.presentationCompositionSegment.height;

                    // Tope de tamano declarado en el archivo: el buffer RGBA reservado es ancho*alto*4.
                    if (!(screenWidth > 0 && screenHeight > 0 && screenWidth <= 4096 && screenHeight <= 4096)) {
                        const error = new Error(`Invalid PGS screen size ${screenWidth}x${screenHeight}`);
                        postMessage({ command: 'error', error });
                        controller.error(error);
                        return;
                    }

                    imageDataArray =
                        imageDataArray === undefined || imageDataArray.length < screenHeight * screenWidth * 4
                            ? new Uint8ClampedArray(screenWidth * screenHeight * 4)
                            : imageDataArray;
                    const imageData = currentImageDisplaySet.imageData(imageDataArray);
                    canvas.width = imageData.width;
                    canvas.height = imageData.height;
                    const context = canvas.getContext('2d')!;
                    context.putImageData(imageData, 0, 0);
                    postMessage({
                        command: 'subtitle',
                        imageBlob: await canvas.convertToBlob({ type: 'image/png' }),
                        subtitle: {
                            start: currentImageDisplaySet.objectDefinitionSegments[0].header.presentationTimestamp / 90,
                            end: displaySet.endDefinitionSegment.header.presentationTimestamp / 90,
                            text: '',
                            textImage: {
                                image: {
                                    width: imageData.width,
                                    height: imageData.height,
                                },
                                screen: {
                                    width: currentImageDisplaySet.presentationCompositionSegment.width,
                                    height: currentImageDisplaySet.presentationCompositionSegment.height,
                                },
                            },
                        },
                    });

                    currentImageDisplaySet = undefined;
                }
            },
        })
    );
}

export function onMessage() {
    onmessage = async (e: MessageEvent) => {
        const { fileStream, canvas } = e.data;
        parse(fileStream, canvas);
    };
}

onMessage();
