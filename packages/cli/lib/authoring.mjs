import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {compileUI, importUI} from './ui-source.mjs';
import {analyzeProject} from './dependencies.mjs';

const fail = message => { throw Object.assign(new Error(message), {code: 'E_ARGS'}); };
const write = (file, contents, force) => {
    const target = path.resolve(file);
    if (!fs.existsSync(target) || !force) fs.writeFileSync(target, contents, {flag: 'wx'});
    else {
        if (!fs.lstatSync(target).isFile()) fail('Only regular files can be replaced');
        const tmp = target + '.' + randomUUID();
        fs.writeFileSync(tmp, contents, {flag: 'wx'});
        try { fs.renameSync(tmp, target); }
        catch (err) { fs.unlinkSync(tmp); throw err; }
    }
    return target;
};

export const uiCommand = (mode, file, output, force) => {
    if (!['compile', 'import', 'check'].includes(mode)) fail('Use gandi ui compile, import or check');
    if (mode === 'check' && (output || force)) fail('ui check takes no output options');
    const importing = mode === 'import';
    const suffix = importing ? '.ui.json' : '.svg';
    if (mode !== 'check' && !output?.toLowerCase().endsWith(suffix)) fail('Specify --output FILE' + suffix);
    if (output && path.resolve(file).toLowerCase() === path.resolve(output).toLowerCase()) fail('Choose an output separate from the source');
    const source = fs.readFileSync(file, 'utf8');
    const content = importing ? JSON.stringify(importUI(source, file), null, 2) + '\n' : compileUI(source, file);
    return {ok: true, source: file, bytes: Buffer.byteLength(content),
        ...(output && {path: write(output, content, force), note: 'Keep only one source per costume in the project.'})};
};

export const refsCommand = (dir, query, check, output) => {
    const report = analyzeProject(dir, {query, check});
    const {ok, summary, errors, unresolved, dynamic, cycles, matches, incoming, outgoing, impact} = report;
    if (output) {
        if (!output.toLowerCase().endsWith('.json')) fail('Specify --output FILE.json');
        return {ok, summary, errors, unresolved, path: write(output, JSON.stringify(report, null, 2) + '\n')};
    }
    return {ok, summary, errors, unresolved, dynamic, cycles, query, matches, incoming, outgoing, impact};
};
