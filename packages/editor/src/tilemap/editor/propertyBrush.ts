import type {TileInfo} from '../api';

/** Match the inspector's value conversion, including empty strings. */
export const parseValue = (text: string): string | number => {
    const trimmed = text.trim();
    return trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : text;
};

export const propertyBrush = (name: string, text: string, erase: boolean) => {
    const key = name.trim();
    const value = parseValue(text);
    const has = (props: TileInfo['props']) => !!key && !!props && Object.prototype.hasOwnProperty.call(props, key);
    const matches = (props: TileInfo['props']) => has(props) && (erase || props?.[key] === value);
    const patch = (props: TileInfo['props']) => {
        if (!key || (erase ? !has(props) : matches(props))) return null;
        const next = {...props, [key]: value};
        if (erase) delete next[key];
        return {props: Object.keys(next).length ? next : null};
    };
    return {key, matches, patch};
};
