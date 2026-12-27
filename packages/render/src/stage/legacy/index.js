/**
 * 旧渲染器的内部名字。VM、编辑器和社区扩展多年来直接读写它们，这里翻译成新结构。
 * 只增不改：新代码不许用这里的任何东西，调用方逐个改掉之后整份删除。
 */
import {BitmapSkin} from '../skins/BitmapSkin';
import {CanvasSkin, BubbleSkin} from '../skins/CanvasSkin';
import {PenSkin} from '../skins/PenSkin';
import {SceneSkin} from '../skins/SceneSkin';
import {VectorSkin} from '../skins/VectorSkin';
import {SCALE_X, SCALE_Y} from '../../core/World';
import {extensionSkinFor} from '../skins/ExtensionSkin';
import {Skin} from '../skins/Skin';
import {Folders} from '../Folders';
import {COSTUME, Recorder} from './gl';
import {Quake} from './quake';
import {effectLayer} from './spriteEffects';
import {parseSvg} from '../svg';

const ortho = (left, right, bottom, top) => new Float32Array([
    2 / (right - left), 0, 0, 0,
    0, 2 / (top - bottom), 0, 0,
    0, 0, -1, 0,
    (left + right) / (left - right), (bottom + top) / (bottom - top), 0, 1
]);

const alias = (target, names) => {
    for (const [name, get] of Object.entries(names)) {
        Object.defineProperty(target, name, {configurable: true, get});
    }
};

/** 「裁剪与混合」扩展里混合方式的叫法。 */
const BLENDINGS = {additive: 'add', subtract: 'subtract', multiply: 'multiply', invert: 'invert'};

/** 造型的旋转中心，写进去就生效。 */
class Center {
    constructor (skin) {
        this.skin = skin;
    }

    get 0 () {
        return this.skin.centerX;
    }

    set 0 (x) {
        this.skin.recenter(x, this.skin.centerY);
    }

    get 1 () {
        return this.skin.centerY;
    }

    set 1 (y) {
        this.skin.recenter(this.skin.centerX, y);
    }

    get length () {
        return 2;
    }

    * [Symbol.iterator] () {
        yield this[0];
        yield this[1];
    }
}

export const installLegacySkins = () => {
    alias(Skin.prototype, {
        _rotationCenter () {
            return new Center(this);
        }
    });
    Object.assign(Skin.prototype, {
        getTexture () {
            return this.width > 0 ? COSTUME : null;
        },
        getUniforms () {
            return {u_skin: COSTUME, u_skinSize: this.size};
        },
        useNearest () {
            return false;
        }
    });
    // 物理引擎照矢量图里的路径做碰撞体
    alias(VectorSkin.prototype, {
        _svgTag () {
            return this.text ? parseSvg(this.text).svgTag : null;
        }
    });
    // 「裁剪与混合」往画笔层上挂东西。画笔照哪个角色的裁剪框画，由 Stage.penLine 管
    Object.assign(PenSkin.prototype, {_lineOnBufferDrawRegionId: {}, _exitDrawLineOnBuffer () {}, _flushLines () {}});
};

export const installLegacyDrawable = Drawable => {
    alias(Drawable.prototype, {
        _position () {
            return [this.x, this.y, 0];
        },
        _visible () {
            return this.visible;
        },
        _skin () {
            return this.skin;
        },
        /** 百分数。 */
        scale () {
            return [this.world.get(this.row, SCALE_X) * 100, this.world.get(this.row, SCALE_Y) * 100];
        },
        /** 「角色特效」记着的：名字 → 参数。 */
        extraEffectUniforms () {
            return this.extras || (this.extras = {});
        },
        /** 外形第几版：换造型、造型的画变了都会变。 */
        _collisionGen () {
            const image = this.world.imageOf(this.row);
            return image * 1e6 + (this.stage.images.revisions[image] || 0);
        }
    });
    // 相机扩展把角色固定在屏幕上：给它一张不跟镜头走的矩阵
    Object.defineProperty(Drawable.prototype, 'customizedProjection', {
        configurable: true,
        get () {
            // 官方相机里固定在屏幕上的也算，扩展靠它分「屏幕坐标」和「世界坐标」
            const {depth, stage} = this;
            const still = depth && depth.moveX === 0 && depth.moveY === 0 && depth.lens === 0 && stage.frames.active;
            return this.ownProjection || (still ? stage._projection && ortho(stage.edges.left, stage.edges.right, stage.edges.bottom, stage.edges.top) : null);
        },
        set (matrix) {
            this.ownProjection = matrix;
            this.world.pin(this.row, Boolean(matrix));
            this.stage.dirty = true;
        }
    });
    // 「裁剪与混合」把这两个直接写在可画对象上
    Object.defineProperty(Drawable.prototype, 'clipbox', {
        configurable: true,
        get () {
            const {clip} = this;
            return clip && {x_min: clip[0], y_min: clip[1], x_max: clip[2], y_max: clip[3]};
        },
        set (box) {
            this.clip = box ? [box.x_min, box.y_min, box.x_max, box.y_max] : null;
            this.mix();
        }
    });
    Object.defineProperty(Drawable.prototype, 'blendMode', {
        configurable: true,
        get () {
            return Object.keys(BLENDINGS).find(name => BLENDINGS[name] === this.blend) || null;
        },
        set (name) {
            this.blend = BLENDINGS[name] || null;
            this.mix();
        }
    });
    Object.assign(Drawable.prototype, {
        _convexHullPoints: null,
        enabledEffects: 0,
        enabledExtraEffect: 0,
        needsConvexHullPoints () {
            return true;
        },
        setConvexHullPoints (points) {
            this._convexHullPoints = points;
        },
        updateScale ([x, y]) {
            this.resize(x, y);
        },
        /** 世界坐标的一点碰不碰得到，隐藏的也算。 */
        isTouching ([x, y]) {
            return this.world.query.hits(this.row, x, y);
        },
        getUniforms () {
            return {};
        },
        injectExtraEffectUniforms () {},
        /** @param {?object} uniforms 不给就是去掉这一种。 */
        updateExtraEffect (name, uniforms) {
            if (uniforms) this.extraEffectUniforms[name] = uniforms;
            else delete this.extraEffectUniforms[name];
            this.stage.materials.wear(this, 'effects', effectLayer(this.extraEffectUniforms));
        },
        clearExtraEffects () {
            this.extras = null;
            this.stage.materials.wear(this, 'effects', null);
        },
        hasExtraEffect (name) {
            return name in this.extraEffectUniforms;
        },
        _skinWasAltered () {
            if (this.skin) this.skin.changed();
        },
        getVisible () {
            return this.visible;
        },
        getAABB () {
            return this.stage.getBounds(this.id);
        },
        getFastBounds () {
            return this.stage.getBounds(this.id);
        },
        _getTransformedHullPoints () {
            return this.world.query.outline(this.row);
        },
        updateCPURenderAttributes () {}
    });
};

export const installLegacyStage = Stage => {
    alias(Stage.prototype, {
        _allDrawables () {
            return this.drawables;
        },
        _allSkins () {
            return this.skins;
        },
        _nativeSize () {
            return this.getNativeSize();
        },
        _drawList () {
            return this.world.inOrder().map(row => this.world.owners[row].id);
        },
        _xLeft () {
            return this.edges.left;
        },
        _xRight () {
            return this.edges.right;
        },
        _yBottom () {
            return this.edges.bottom;
        },
        _yTop () {
            return this.edges.top;
        },
        /** 正在震屏。 */
        _worldShake () {
            return this.jolt[0] !== 0 || this.jolt[1] !== 0;
        },
        /** 见 legacy/gl。 */
        gl () {
            if (!this.recorder) this.recorder = new Recorder(this);
            return this.recorder.gl;
        },
        _gl () {
            return this.gl;
        },
        /** 「雷神」扩展：第一次有人要才建。 */
        _gandiShaderManager () {
            if (!this.quake) this.quake = new Quake(this);
            return this.quake;
        },
        /** 「图层管理」扩展：第一次有人要才建。 */
        layerManager () {
            if (!this.folders) this.folders = new Folders(this);
            return this.folders;
        },
        exports () {
            return {Skin: this.getSkinClass(), Drawable: this.constructor.Drawable, BitmapSkin, SVGSkin: VectorSkin, CanvasSkin, TextBubbleSkin: BubbleSkin, PenSkin, SceneSkin};
        }
    });
    // 扩展自己给造型编号：skins[_nextSkinId++] = 新造型
    Object.defineProperty(Stage.prototype, '_nextSkinId', {
        configurable: true,
        get () {
            return this.skins.length;
        },
        set () {}
    });
    // 相机扩展换的就是这张矩阵，有的整张换、有的原地改，所以每帧画之前读一次
    Object.defineProperty(Stage.prototype, '_projection', {
        configurable: true,
        get () {
            if (this.heldCamera) return this.heldCamera;
            if (this.frames.active) {
                const [a, b, c, d, tx, ty] = this.camera.transform(false);
                return new Float32Array([a, b, 0, 0, c, d, 0, 0, 0, 0, -1, 0, tx, ty, 0, 1]);
            }
            if (!this.projection) {
                const {left, right, bottom, top} = this.edges;
                this.projection = ortho(left, right, bottom, top);
            }
            return this.projection;
        },
        set (matrix) {
            this.projection = matrix;
            this.dirty = true;
        }
    });
    Object.assign(Stage.prototype, {
        /** 扩展写自己的造型时继承的那个类。 */
        getSkinClass () {
            if (!this.extensionSkin) this.extensionSkin = extensionSkinFor(this);
            return this.extensionSkin;
        },
        getSkin (id) {
            return this.skins[id];
        },
        getDrawableLayerFolder (id) {
            return this.layerManager.folderOf(id);
        },
        getDrawableLayerIndex (id) {
            return this.layerManager.indexOf(id);
        },
        setDrawableLayerIndex (id, index) {
            this.layerManager.setIndex(id, index);
        },
        _penSkinId: null,
        /** 有的扩展换掉它，自己画角色，见 legacy/gl 的 replay。 */
        _drawThese () {},
        _doExitDrawRegion () {},
        _regionId: null,
        _bufferInfo: {numElements: 6},
        _shaderManager: {getShader: () => ({program: null, uniformSetters: {}, attribSetters: {}})},
        /** 换作品时全部还原。 */
        resetBuiltinManager () {
            if (this.quake) this.quake.reset();
            this.folders = null;
        },
        _getConvexHullPointsForDrawable (id) {
            const drawable = this.drawables[id];
            return drawable && drawable.skin ? drawable.world.query.hull(drawable.row, drawable.skin.size) : [];
        },
        dispose () {
            this.destroy();
        },
        setPrivateSkinAccess () {},
        markSkinAsPrivate () {},
        /** 投影矩阵和镜头不一样时按矩阵画。 */
        _adoptProjection () {
            if (this.frames.active) return; // 官方相机说了算
            const m = this.heldCamera || this.projection;
            this.camera.matrix = m ? [m[0], m[1], m[4], m[5], m[12], m[13]] : null;
        }
    });
};
