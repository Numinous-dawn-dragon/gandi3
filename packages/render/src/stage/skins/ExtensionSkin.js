import EventEmitter from 'events';
import {Skin, makeCanvas} from './Skin';

/**
 * 扩展自己写的造型（文字、艺术字这类）：它们继承旧渲染器的 Skin，自己往画布上画，再用
 * getTexture 交出来。这里给它们一个长得一样的基类，像素转交给引擎。
 *
 * 扩展里的纹理对象只是个记号：gl 上的调用落在一个什么都不做的替身上（见 inertGL）。
 */

/** 旧代码里顺手调的那些 gl 方法：取常量返回 0，调方法返回一个空对象。 */
export const inertGL = canvas => new Proxy({canvas}, {
    get (target, key) {
        if (key in target) return target[key];
        if (key === 'isContextLost') return () => false;
        if (key === 'getParameter') return () => 4096;
        if (key === 'getExtension') return () => null;
        return typeof key === 'string' && /^[A-Z0-9_]+$/.test(key) ? 0 : () => ({});
    }
});

/** 每个舞台一份，因为扩展的构造函数不总把舞台传进来。 */
export const extensionSkinFor = stage => {
    class ExtensionSkin extends EventEmitter {
        constructor (id) {
            super();
            this.setMaxListeners(0);
            this._id = id;
            this._rotationCenter = [0, 0];
            this._texture = null;
            this._uniforms = {u_skinSize: [0, 0], u_skin: null};
            this._renderer = stage;
            this.inner = new Bridge(stage, id, this);
        }

        get id () {
            return this._id;
        }

        get rotationCenter () {
            return this._rotationCenter;
        }

        get size () {
            return [0, 0];
        }

        calculateRotationCenter () {
            return [this.size[0] / 2, this.size[1] / 2];
        }

        prepare () {}

        updateSilhouette () {}

        getTexture () {
            return null;
        }

        getUniforms (scale) {
            this._uniforms.u_skin = this.getTexture(scale);
            this._uniforms.u_skinSize = this.size;
            return this._uniforms;
        }

        _setTexture (pixels) {
            this.inner.receive(pixels);
        }

        setEmptyImageData () {
            this._texture = null;
            this._rotationCenter = [0, 0];
            this.inner.receive(null);
            this.emit(ExtensionSkin.Events.WasAltered);
        }

        emit (event, ...args) {
            const heard = super.emit(event, ...args);
            if (event === ExtensionSkin.Events.WasAltered) this.inner.altered();
            return heard;
        }

        dispose () {
            this.inner.dispose();
            this._id = -1;
        }
    }
    ExtensionSkin.Events = {WasAltered: 'WasAltered'};
    return ExtensionSkin;
};

/** 引擎这一侧的造型。角色问它要图片时，它按此刻的大小去问扩展。 */
class Bridge extends Skin {
    constructor (stage, id, owner) {
        super(stage, id);
        this.owner = owner;
        this.image = 0;
        this.asking = false;
        this.canvas = null;
    }

    receive (pixels) {
        const {images} = this.stage;
        const width = pixels ? pixels.width : 0;
        const height = pixels ? pixels.height : 0;
        if (!width || !height) {
            if (this.image) images.destroy(this.image);
            this.image = 0;
            return;
        }
        // 扩展会反复重画同一块画布，留一份自己的
        const [canvas, context] = makeCanvas(width, height);
        if (pixels instanceof ImageData) context.putImageData(pixels, 0, 0);
        else context.drawImage(pixels, 0, 0);
        this._measure();
        this.image = this.store(this.image, canvas, false);
        this.stage.dirty = true;
    }

    altered () {
        if (!this.asking) this.changed();
    }

    /** 扩展画的时候才算出尺寸和锚点，所以先让它画，再量。 */
    imageFor (scale) {
        const percent = Math.max(1, scale * 100);
        this.asking = true;
        try {
            this.owner.getTexture([percent, percent]);
        } finally {
            this.asking = false;
        }
        const before = [this.width, this.height, this.centerX, this.centerY].join();
        this._measure();
        if (this.image && before !== [this.width, this.height, this.centerX, this.centerY].join()) {
            const source = this.stage.images.sources[this.image];
            if (source) this.image = this.store(this.image, source, false);
        }
        return this.image;
    }

    _measure () {
        [this.width, this.height] = this.owner.size;
        [this.centerX, this.centerY] = this.owner.rotationCenter;
    }

    get size () {
        this._measure();
        return [this.width, this.height];
    }

    dispose () {
        if (this.image) this.stage.images.destroy(this.image);
        this.image = 0;
    }
}

/** 造型表里放的是扩展自己的对象，引擎要用的是它里面的那个。 */
export const engineSkin = skin => (skin && skin.inner instanceof Bridge ? skin.inner : skin);
