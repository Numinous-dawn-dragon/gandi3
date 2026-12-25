import {embedSource, hasSource} from '@/bitmap/io/source';
import {engine} from './engine';

/**
 * 作品发出去之前去掉位图造型里的图层：别人看不到隐藏的图层，文件也小一些。画面不变。
 *
 * 只用在给玩家的那一份上（导出成网页或程序、发布到社区）；作者自己存的作品要留着图层接着改。
 * 素材按内容的 md5 命名，内容变了，名字和 project.json 里的引用跟着换。
 */
export const withoutLayers = async (sb3: ArrayBuffer): Promise<ArrayBuffer> => {
    const {default: JSZip} = await import('jszip');
    const zip = await JSZip.loadAsync(sb3);
    const names = new Map<string, string>();
    for (const entry of Object.values(zip.files)) {
        const id = /(?:^|\/)([0-9a-f]{32})\.png$/.exec(entry.name)?.[1];
        const bytes = id ? await entry.async('uint8array') : null;
        if (id && bytes && hasSource(bytes)) {
            const plain = embedSource(bytes, null);
            const {storage} = engine;
            const next: string = storage.createAsset(storage.AssetType.ImageBitmap, 'png', plain, null, true).assetId;
            zip.remove(entry.name);
            zip.file(entry.name.replace(id, next), plain);
            names.set(id, next);
        }
    }
    const json = zip.file('project.json');
    if (!names.size || !json) {
        return sb3;
    }
    const text = (await json.async('string')).replace(/[0-9a-f]{32}/g, id => names.get(id) ?? id);
    zip.file('project.json', text);
    return zip.generateAsync({type: 'arraybuffer', mimeType: 'application/x.scratch.sb3', compression: 'DEFLATE'});
};
