import {FileError, type FileSource} from './virtualFiles';
import type {Config} from '@/input/model';

interface Input {
    getConfig(): Config;
    setConfig(value: Config): void;
    constructor: {normalizeConfig(value: Config): Config};
}

export const inputFile = (vm: {runtime: {input: Input}}): FileSource => {
    const input = vm.runtime.input;
    return {
        id: 'input:project', path: '/输入.json', kind: 'rig', // @i18n-ignore virtual path
        get: () => JSON.stringify(input.getConfig(), null, 2) + '\n',
        put: (source, commit) => {
            let cfg: Config;
            try { cfg = JSON.parse(String(source)); }
            catch { throw new FileError('E_INPUT', 'Invalid input JSON'); }
            if (cfg?.v !== 2 || !Array.isArray(cfg.actions) || !Array.isArray(cfg.groups) ||
                !Array.isArray(cfg.binds) || !Array.isArray(cfg.touch) || !cfg.groups.length) {
                throw new FileError('E_INPUT', 'Expected v:2, actions, groups, binds and touch arrays, with at least one group');
            }
            const next = input.constructor.normalizeConfig(cfg);
            for (const key of ['actions', 'groups', 'binds', 'touch'] as const) {
                if (next[key].length !== cfg[key].length) throw new FileError('E_INPUT', 'Invalid or duplicate entry in ' + key);
            }
            if (cfg.binds.some((bind, i) => bind.group !== next.binds[i].group)) {
                throw new FileError('E_INPUT', 'A binding references an unknown group');
            }
            if (vm.runtime.input !== input) throw new FileError('E_CONFLICT', 'Project input was replaced');
            commit?.();
            input.setConfig(next);
            commit?.committed();
        }
    };
};
