/**
 * Cascarón vacío. El diccionario por atajo vive ahora en `services/dictionary-hover.ts` y lo arranca
 * `page-colorizer.content.tsx`. Este archivo se conserva porque los sitios que el usuario activó a mano
 * quedaron registrados (registerContentScripts, persistAcrossSessions) con
 * `content-scripts/dictionary-hover.js`: si el archivo desapareciera del paquete, Chrome dejaría de
 * inyectar ese registro entero.
 */
import { ALL_PLATFORMS } from '@/common/platform-patterns';

export default defineContentScript({
    matches: ALL_PLATFORMS,
    excludeGlobs: ['http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*'],
    allFrames: false,
    runAt: 'document_idle',

    main() {},
});
