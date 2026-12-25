import {engine} from '../vm/engine';
import {BUILTIN, ENGINE_EXTENSIONS} from '../extensions/catalogue';
import {install} from '../extensions/library';
import {callTool} from './tools';

// This entry only runs in a fresh, ephemeral browser owned by the offline builder.
// Nothing from the source folder may select an editor, a URL or a host tool.
const allowed = new Set(['list_files', 'read_file', 'write_files', 'set_project_settings', 'export_project', 'run', 'view']);
const extension = async (id: string) => {
    const entry = BUILTIN.find(e => e.id === id);
    // install checks the URL used to register the bundle, which must match the catalogue's absolute URL.
    const url = entry?.extensionURL ? new URL(entry.extensionURL, location.origin) : null;
    if (!entry || (url && (!ENGINE_EXTENSIONS.includes(entry) || url.origin !== location.origin ||
        !/^\/engine\/gandi-(?:lighting|particles|physics)\.js$/.test(url.pathname)))) {
        throw Object.assign(new Error(`Local builds require bundled extensions. Check extensions in gandi.json: ${id}`),
            {code: 'E_BUILD_EXTENSION'});
    }
    if (!engine.vm.extensionManager.isExtensionLoaded(id)) await install(entry);
    return {installed: true};
};

const blank = async () => {
    const vm = engine.vm;
    const storage = vm.runtime.storage;
    const type = storage.AssetType.ImageVector;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="white"/></svg>';
    const asset = storage.createAsset(type, 'svg', new TextEncoder().encode(svg), null, true);
    storage.builtinHelper._store(type, 'svg', asset.data, asset.assetId);
    const stage = {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
        currentCostume: 0, sounds: [], layerOrder: 0, volume: 100, costumes: [{name: '背景', assetId: asset.assetId, // @i18n-ignore stable CLI project path
            md5ext: asset.assetId + '.svg', dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180, bitmapResolution: 1}]};
    await vm.loadProject(JSON.stringify({targets: [stage], monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0'}}));
};

export const startBuild = () => {
    let initialized = false;
    const request = async (name: string, args: Record<string, unknown>) => {
        if (name === 'initialize' && !initialized) {
            await blank();
            initialized = true;
            return true;
        }
        if (!initialized) throw new Error('Initialize a blank build first');
        if (name === 'add_extension') return extension(String(args.extensionId));
        if (!allowed.has(name)) throw new Error('Unknown local build operation');
        return callTool(name, args);
    };
    Object.assign(window, {gandiBuildRequest: request});
};
