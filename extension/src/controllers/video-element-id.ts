import type Binding from '../services/binding';

/**
 * The binding a confirmed VideoElement.id stands for: its position among the bindings listed in the dialog, as long
 * as that binding is still bound to the page.
 */
export const bindingForVideoElementId = (
    listedBindings: readonly Binding[],
    currentBindings: readonly Binding[],
    id: string
): Binding | undefined => {
    const binding = /^\d+$/.test(id) ? listedBindings[Number(id)] : undefined;
    return binding !== undefined && currentBindings.includes(binding) ? binding : undefined;
};
