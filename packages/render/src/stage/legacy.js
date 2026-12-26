/**
 * 旧渲染器的内部名字。VM、编辑器和社区扩展多年来直接读写它们，这里翻译成新结构。
 * 只增不改：新代码不许用这里的任何东西，调用方逐个改掉之后整份删除。
 */
import {BitmapSkin} from './skins/BitmapSkin';
import {CanvasSkin, BubbleSkin} from './skins/CanvasSkin';
import {PenSkin} from './skins/PenSkin';
import {SceneSkin} from './skins/SceneSkin';
import {VectorSkin} from './skins/VectorSkin';
import {extensionSkinFor, inertGL} from './skins/ExtensionSkin';
import {Folders} from './Folders';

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

export const installLegacyDrawable = Drawable => {
    alias(Drawable.prototype, {
        _position () {
            return [this.x, this.y, 0];
        },
        _visible () {
            return this.visible;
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
    Object.assign(Drawable.prototype, {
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
        /** 扩展拿它查画布尺寸、顺手建纹理。真正的上下文不外借：两种后端里有一种根本没有 gl。 */
        gl () {
            if (!this.fakeGL) this.fakeGL = inertGL(this.canvas);
            return this.fakeGL;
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
