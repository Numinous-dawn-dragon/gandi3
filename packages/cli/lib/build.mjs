import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {validateToolArgs} from './tool-contract.mjs';
import {push} from './sync.mjs';
import {writeProjectOutput} from './project-output.mjs';
import {decodeImageOutput, formatForOutput} from './image-output.mjs';
import {withBuildRuntime} from './build-runtime.mjs';
import {recordingOptions, saveRecording} from './recording.mjs';

const fail = (message, details, code = 'E_BUILD') => { throw Object.assign(new Error(message), {code, details}); };
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

export const initProject = dir => {
    const root = path.resolve(dir);
    if (fs.existsSync(root) && (!fs.lstatSync(root).isDirectory() || fs.readdirSync(root).length)) {
        fail('Choose an empty directory for gandi init. To compile existing sources use gandi build.', undefined, 'EEXIST');
    }
    const files = {
        'gandi.json': JSON.stringify({settings: {stageWidth: 768, stageHeight: 432, framerate: 60}, extensions: []}, null, 2),
        '主场景/stage/造型/背景.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="432"><rect width="768" height="432" fill="#181833"/></svg>',
        '主场景/Hero/sprite.json': '{"name":"Hero","x":0,"y":0,"visible":true}',
        '主场景/Hero/造型/Spark.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><path fill="#7fffea" d="M24 0L30 18L48 24L30 30L24 48L18 30L0 24L18 18Z"/></svg>',
        '主场景/Hero/main.js': 'when.flagclicked(()=>{\n    motion.gotoxy(0,0);\n});'
    };
    for (const [key, text] of Object.entries(files)) {
        const file = path.join(root, key);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, text + '\n', {flag: 'wx'});
    }
    return {dir: root, files: Object.keys(files), next: 'gandi build ' + JSON.stringify(dir) + ' --output demo.sb3 --preview demo.png'};
};

export const buildConfig = root => {
    const file = path.join(root, 'gandi.json');
    if (!fs.existsSync(path.join(root, '主场景')) || !fs.lstatSync(path.join(root, '主场景')).isDirectory()) {
        fail('Expected DIR/主场景. Use a source folder, not its parent. See gandi guide build.');
    }
    let config = {};
    if (fs.existsSync(file)) {
        if (!fs.lstatSync(file).isFile()) fail('gandi.json must be a regular file.');
        try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
        catch (e) { fail('Invalid gandi.json: ' + e.message); }
    }
    if (!isObject(config) || Object.keys(config).some(k => !['settings', 'extensions'].includes(k))) {
        fail('gandi.json accepts only settings and extensions. See gandi guide build.');
    }
    const {settings = {}, extensions = []} = config;
    if (!Array.isArray(extensions) || extensions.some(id => typeof id !== 'string' || !/^[a-zA-Z][\w.-]{0,127}$/.test(id))) {
        fail('gandi.json extensions must be an array of bundled extension IDs.');
    }
    validateToolArgs('set_project_settings', settings);
    return {settings, extensions: [...new Set(extensions)]};
};

const save = (file, force, write) => {
    if (!force || !fs.existsSync(file)) return write(file);
    const tmp = file + '.' + randomUUID() + path.extname(file);
    const result = write(tmp);
    try { fs.renameSync(tmp, file); }
    catch (e) { fs.unlinkSync(tmp); throw e; }
    return {...result, path: path.resolve(file), replaced: true};
};

export const buildProject = async (dir, options, host = withBuildRuntime) => {
    const {destination, preview, frames, run = {}, force} = options;
    if (!destination || !/\.sb3$/i.test(destination)) fail('build requires --output FILE.sb3');
    if (preview) formatForOutput(preview);
    for (const file of [destination, preview].filter(Boolean)) {
        if (!fs.existsSync(path.dirname(file))) fail('Output directory does not exist: ' + path.dirname(file));
        if (fs.existsSync(file) && (!force || !fs.lstatSync(file).isFile())) {
            fail(file + ' exists. Use --force to replace a regular file.', undefined, 'EEXIST');
        }
    }
    const root = path.resolve(dir);
    const {settings, extensions} = buildConfig(root);
    if (frames !== undefined && run.frames !== undefined) fail('Specify frames once, in --frames or --json.');
    const simulate = preview || options.record || frames !== undefined || Object.keys(run).length;
    if (run.runner || run.confirmHostStage !== undefined) fail('Local builds always use the background runner.');
    const args = recordingOptions({...run, frames: frames === undefined ? (run.frames ?? 60) : Number(frames)}, options);
    if (simulate) validateToolArgs('run', args);
    const result = await host(options, async request => {
        if (Object.keys(settings).length) await request('set_project_settings', settings);
        for (const extensionId of extensions) await request('add_extension', {extensionId});
        const sync = await push(request, root, {transient: true});
        if (!sync.pushed) fail(sync.error?.message || 'Build failed', sync.problems || sync.error, sync.error?.code);
        if (!sync.created.length && !sync.updated.length && !sync.unchanged) fail('No project files to build.');
        const archive = await request('export_project', {format: 'sb3'});
        const simulation = simulate ? saveRecording(await request('run', args), options.record) : undefined;
        const picture = preview ? decodeImageOutput(await request('view', {format: formatForOutput(preview)}), preview) : null;
        return {archive, simulation, picture, sync};
    });
    const {archive, simulation, picture, sync} = result;
    const saved = save(destination, force, file => writeProjectOutput(archive, file));
    if (preview) save(preview, force, file => fs.writeFileSync(file, picture.bytes, {flag: 'wx', mode: 0o600}));
    const summary = {path: saved.path, bytes: saved.bytes, sha256: saved.sha256, replaced: saved.replaced,
        sprites: saved.manifest?.spriteCount, blocks: saved.manifest?.storedBlockCount,
        missingAssets: saved.manifest?.missingAssetCount, settings: saved.manifest?.settings};
    const report = options.verbose || !simulation ? simulation : {
        frames: simulation.frames, recording: simulation.recording, compileErrors: simulation.compileErrors, runtimeErrors: simulation.runtimeErrors,
        extensionWarnings: simulation.extensionWarnings, extensionErrors: simulation.extensionErrors,
        compileFailures: simulation.compileFailures, warnings: simulation.warnings, skinsReady: simulation.skinsReady,
        conditionMet: simulation.conditionMet, stopReason: simulation.stopReason, state: args.read ? simulation.state : undefined};
    const passed = !saved.manifest?.missingAssetCount && !simulation?.compileErrors &&
        !simulation?.runtimeErrors?.length && !simulation?.extensionErrors?.length &&
        !simulation?.extensionWarnings?.some(w => w.kind === 'shader') && simulation?.conditionMet !== false &&
        !simulation?.recording?.shaderErrors.length && !simulation?.recording?.incomplete.length && simulation?.skinsReady !== false;
    return {...(options.verbose ? saved : summary), passed, build: {created: sync.created.length, updated: sync.updated.length,
        extensions: [...new Set([...extensions, ...(sync.installedExtensions ?? [])])],
        notes: sync.notes, warnings: sync.warnings}, simulation: report, preview: preview && path.resolve(preview)};
};
