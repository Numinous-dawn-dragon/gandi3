import {useMemo, useState} from 'react';
import {childrenOf, folderParent} from './folders';
import {expandPath, setFolder} from './session';

interface History {
    past: string[];
    path: string;
    future: string[];
}

/** Track navigation from both the tree and the grid. Retired folder paths are skipped. */
export const useExplorer = (enabled: boolean, path: string, folders: readonly string[]) => {
    const [history, setHistory] = useState<History>({past: [], path, future: []});
    const valid = useMemo(() => new Set(['all', '', ...folders]), [folders]);
    const children = useMemo(() => enabled && path !== '' ? childrenOf(folders, path === 'all' ? '' : path) : [],
        [enabled, folders, path]);
    if (history.path !== path) {
        setHistory({past: enabled ? [...history.past.slice(-99), history.path] : [], path, future: []});
    }
    const open = (next: string): void => {
        if (next && next !== 'all') expandPath(next);
        setFolder(next);
    };
    const past = history.past.filter(p => valid.has(p));
    const future = history.future.filter(p => valid.has(p));
    while (past.length && past[past.length - 1] === path) past.pop();
    while (future.length && future[0] === path) future.shift();
    const back = past.length ? () => {
        const next = past[past.length - 1];
        setHistory({past: past.slice(0, -1), path: next, future: [path, ...future]});
        open(next);
    } : undefined;
    const forward = future.length ? () => {
        const next = future[0];
        setHistory({past: [...past, path], path: next, future: future.slice(1)});
        open(next);
    } : undefined;
    const up = path === 'all' ? undefined : () => open(folderParent(path) || 'all');
    return enabled ? {path, children, open, back, forward, up} : undefined;
};

export type Explorer = NonNullable<ReturnType<typeof useExplorer>>;
