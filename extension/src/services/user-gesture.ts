/**
 * S-019: los content scripts corren dentro de paginas ajenas (Netflix, YouTube, cualquier sitio
 * activado). Un script de la pagina puede crear `<span class="ln-word">` y llamar `.click()`, o
 * despachar un `keydown`: esos eventos llegan a nuestros oyentes igual que los del usuario. Solo
 * los que genera el navegador por una accion real del usuario traen `isTrusted === true`.
 */
export function isUserGesture(event: Event): boolean {
    return event.isTrusted === true;
}
