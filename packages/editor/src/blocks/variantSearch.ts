/** Search each menu choice as its own opcode. Never copy other choices' terms
 * onto a sibling, or e.g. searching for resume would return a pause block. */
export interface VariantText {
    label: string;
    text: string;
}

export const variantText = (opcode: string, group: unknown, template?: unknown): VariantText | undefined => {
    if (!Array.isArray(group)) return undefined;
    const choice = group.find(item => item?.opcode === opcode);
    if (!choice || typeof choice.label !== 'string') return undefined;
    const text = typeof template === 'string' ? template : choice.text;
    return {label: choice.label, text: typeof text === 'string' ?
        text.replace(/\[VARIANT\]/g, () => choice.label) : choice.label};
};

/** Both "continue [clip]" and the words left after removing argument slots. */
export const visibleWords = (value: unknown): string => typeof value === 'string' ?
    value.replace(/\[[^\]]+\]/g, ' ').replace(/\s+/g, ' ').trim() : '';

export const variantIndex = (categories: readonly {
    id: string;
    blocks?: readonly {info?: {opcode?: string; text?: unknown; variantGroup?: unknown; variantText?: unknown}}[];
}[]) => {
    const entries = new Map<string, VariantText & {original: string}>();
    for (const category of categories) {
        for (const {info} of category.blocks ?? []) {
            if (!info?.opcode || !info.variantGroup) continue;
            const variant = variantText(info.opcode, info.variantGroup, info.variantText);
            if (variant) entries.set(category.id + '_' + info.opcode, {...variant, original: visibleWords(info.text)});
        }
    }
    return entries;
};
