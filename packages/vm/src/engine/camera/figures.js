const {pathNameOf} = require('../../util/folder-tree');

/**
 * 镜头斜着看时每个角色怎么摆：立着、贴着地面，或者换成有体积的立体造型。
 *
 * 数据在角色的引擎存档里（extensionStorage['gandi3.engine'] 的 data.solid），和物理那些一样
 * 逐层覆盖：物体 → 各级文件夹 → 单张造型。所以一个角色的「木箱」「水井」两张造型可以各是各的样子。
 *   {stand: 'stand' | 'lie' | 'solid', shapes: [...]}
 * 造型自己带着立体造型（costume.solid，见渲染器的 stage/solid/data.js）的，没另外设就是 solid，用它的，不看 shapes。
 * shapes 是以前的写法，见渲染器的 stage/shapes.js，只是面上写的是本角色的造型名（costume、glow），不是编号；写 color 的是纯色面。
 */
const STORE_KEY = 'gandi3.engine';
const NS = 'solid';
const SEP = '//';
const STANDS = ['stand', 'lie', 'solid'];
const POSES = [...STANDS, 'fly'];
const DEFAULTS = Object.freeze({stand: 'stand', shapes: Object.freeze([])});

const originalOf = target => (target && target.isOriginal === false ?
    ((target.sprite && target.sprite.clones && target.sprite.clones[0]) || target) : target);

const storeOf = target => {
    const original = originalOf(target);
    return (original && original.extensionStorage && original.extensionStorage[STORE_KEY]) || null;
};

/** 编辑器改过装配数据就会变；播放器里没有编辑器，恒为 0。 */
const versionOf = target => {
    const hook = globalThis.__gandi3Engine;
    if (!hook) return 0;
    if (typeof hook.storeVersion === 'function') return hook.storeVersion(originalOf(target).id);
    return typeof hook.version === 'function' ? hook.version() : 0;
};

/** 这张造型的设置，规则和 fx-core 的 objectDataOf 一致。 */
const figureOf = (target, costume) => {
    const store = storeOf(target);
    const usual = costume && costume.solid ? {...DEFAULTS, stand: 'solid'} : DEFAULTS;
    if (!store || !costume) return usual;
    const name = pathNameOf(costume);
    const at = name.lastIndexOf(SEP);
    const folders = at > 0 ? name.slice(0, at).split(SEP) : [];
    const marks = store.marks || [];
    // 从所属的物体开始往里叠
    let start = 0;
    folders.forEach((_, i) => {
        if (marks.includes(folders.slice(0, i + 1).join(SEP))) start = i + 1;
    });
    const out = {...usual};
    const add = row => row && row.data && row.data[NS] && Object.assign(out, row.data[NS]);
    for (let i = start; i <= folders.length; i++) add(store.objects && store.objects[folders.slice(0, i).join(SEP)]);
    add(store.costumes && store.costumes[name]);
    if (!STANDS.includes(out.stand)) out.stand = usual.stand;
    if (!Array.isArray(out.shapes)) out.shapes = [];
    return out;
};

class Figures {
    constructor (runtime) {
        this.runtime = runtime;
        this.sent = new Map(); // 角色 → 上次告诉渲染器的样子
        this.poses = new Map(); // 积木临时改的摆法
        this.lifts = new Map(); // 离地多高
        runtime.on('targetWasCreated', (target, source) => {
            if (source && this.poses.has(source)) this.poses.set(target, this.poses.get(source));
            if (source && this.lifts.has(source)) this.lift(target, this.lifts.get(source));
        });
        runtime.on('targetWasRemoved', target => {
            this.sent.delete(target);
            this.poses.delete(target);
            this.lifts.delete(target);
        });
    }

    /** 停止时回到存着的样子。 */
    reset () {
        const {renderer} = this.runtime;
        for (const target of this.sent.keys()) {
            if (!target.renderer || target.drawableID === null || !renderer.setDrawableSolid) continue;
            renderer.setDrawableSolid(target.drawableID, null);
            if (!target.tilemapState) renderer.setDrawablePosture(target.drawableID, null);
        }
        for (const target of this.lifts.keys()) if (target.renderer && target.drawableID !== null) renderer.updateDrawableElevation(target.drawableID, 0);
        this.sent.clear();
        this.poses.clear();
        this.lifts.clear();
    }

    /** 离地多高。坐标和碰撞不变，只是画得高；斜着看时影子留在地上。 */
    lift (target, height) {
        const {renderer} = this.runtime;
        if (target.isStage || !renderer || !renderer.updateDrawableElevation || target.drawableID === null) return;
        this.lifts.set(target, height);
        renderer.updateDrawableElevation(target.drawableID, height);
    }

    pose (target, how) {
        if (POSES.includes(how)) this.poses.set(target, how);
    }

    /** 画之前：换过造型、改过设置的才重新交。 */
    sync () {
        const {renderer, targets} = this.runtime;
        if (!renderer.setDrawableSolid) return;
        for (const target of targets) {
            if (target.isStage || !target.renderer || target.drawableID === null || target.tilemapState) continue;
            const costumes = target.sprite.costumes;
            const costume = costumes[target.currentCostume];
            const pose = this.poses.get(target);
            const old = this.sent.get(target);
            const version = versionOf(target);
            // 立体造型改一次换一份新的，比引用就知道变没变
            const solid = (costume && costume.solid) || null;
            if (old && old.costume === costume && old.solid === solid && old.version === version && old.pose === pose && old.drawable === target.drawableID && old.ready) continue;
            const figure = figureOf(target, costume);
            const stand = pose || figure.stand;
            const model = stand === 'solid' && solid ? this._model(costumes, solid) : null;
            const shapes = model ? model.shapes : stand === 'solid' ? figure.shapes.map(shape => this._shape(costumes, shape)) : null;
            renderer.setDrawableSolid(target.drawableID, shapes);
            renderer.setDrawablePosture(target.drawableID, stand === 'lie' ? {lie: true} : stand === 'fly' ? {fly: true} : null);
            // 贴图的造型还没装好就过一会儿再来
            const ready = model ? model.ready : !shapes || shapes.every(({faces}) => Object.values(faces).every(face => face.color || typeof face.skin === 'number'));
            this.sent.set(target, {costume, solid, version, pose, drawable: target.drawableID, ready});
        }
    }

    /** 贴图从造型 id 换成皮肤编号。找不到的贴图不要，还没装好的先不要、过会儿再来。 */
    _model (costumes, solid) {
        let ready = true;
        const skinOf = id => {
            const costume = costumes.find(item => item.id === id);
            if (costume && typeof costume.skinId !== 'number') ready = false;
            return costume && typeof costume.skinId === 'number' ? String(costume.skinId) : undefined;
        };
        const layerOf = layer => ({
            ...layer, costume: skinOf(layer.costume), map: layer.map && skinOf(layer.map), glow: layer.glow === 'self' ? 'self' : layer.glow && skinOf(layer.glow)
        });
        const faceOf = face => (face && Array.isArray(face.layers) ? {...face, layers: face.layers.map(layerOf).filter(layer => layer.costume)} : face);
        const parts = solid.parts.map(part => ({...part, faces: Object.fromEntries(Object.entries(part.faces || {}).map(([name, face]) => [name, faceOf(face)]))}));
        return {shapes: {parts}, ready};
    }

    _shape (costumes, shape) {
        const skinOf = name => {
            const costume = name && (costumes.find(item => pathNameOf(item) === name) || costumes.find(item => item.name === name));
            return costume ? costume.skinId : null;
        };
        const faces = {};
        for (const [key, face] of Object.entries(shape.faces || {})) {
            const {costume, glow, ...rest} = typeof face === 'string' ? {costume: face} : face || {};
            if (rest.color) {
                faces[key] = {color: rest.color};
                continue;
            }
            const skin = skinOf(costume);
            if (skin !== null) faces[key] = {...rest, skin, ...(glow ? {glow: skinOf(glow)} : {})};
        }
        return {...shape, faces};
    }
}

module.exports = {Figures, figureOf, DEFAULTS, NS};
