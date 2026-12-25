import {Bubble} from '../bubble';
import {Skin} from './Skin';

/** 说话、思考的气泡。按屏幕上的大小重画，字总是清楚的。 */
export class BubbleSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.bubble = new Bubble();
        this.image = 0;
        this.scale = 0;
        this.isBubble = true;
    }

    setText (type, text, pointsLeft) {
        this.bubble.set(type, text, pointsLeft);
        this._changed();
    }

    setStyle (style) {
        if (this.bubble.restyle(style)) this._changed();
    }

    _changed () {
        [this.width, this.height] = this.bubble.size;
        this.scale = 0;
        this.changed();
    }

    imageFor (scale) {
        const wanted = Math.max(0.5, Math.min(8, Math.ceil(scale * 4) / 4));
        if (wanted !== this.scale) {
            this.scale = wanted;
            this.image = this.store(this.image, this.bubble.draw(wanted), false);
        }
        return this.image;
    }

    dispose () {
        if (this.image) this.stage.images.destroy(this.image);
    }
}

/** 扩展自己画的画布，铺满舞台，按舞台坐标画。画完调 updateSkin。 */
export class CanvasSkin extends Skin {
    constructor (stage, id, sharp) {
        super(stage, id);
        this.sharp = Boolean(sharp);
        this.canvas = document.createElement('canvas');
        this.image = 0;
        this.scale = 1;
        this.setResolution();
    }

    setResolution (sharp = this.sharp) {
        this.sharp = Boolean(sharp);
        const [width, height] = this.stage.getNativeSize();
        const scale = this.sharp ? Math.max(1, this.stage.canvas.width / width) : 1;
        const {canvas} = this;
        const pixelWidth = Math.round(width * scale);
        const pixelHeight = Math.round(height * scale);
        if (canvas.width === pixelWidth && canvas.height === pixelHeight && this.width === width) return false;
        const old = this.width > 0 && canvas.width > 0 ? canvas.cloneNode() : null;
        if (old) old.getContext('2d').drawImage(canvas, 0, 0);
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        const context = canvas.getContext('2d');
        if (old) context.drawImage(old, 0, 0, pixelWidth, pixelHeight);
        context.scale(scale, scale);
        this.scale = scale;
        this.width = width;
        this.height = height;
        this.centerX = width / 2;
        this.centerY = height / 2;
        this.updateSkin();
        this.changed();
        return true;
    }

    getCanvas () {
        return this.canvas;
    }

    clearCanvas () {
        const context = this.canvas.getContext('2d');
        context.save();
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, this.canvas.width, this.canvas.height);
        context.restore();
    }

    setTransform (a, b, c, d, e, f) {
        this.canvas.getContext('2d').setTransform(a, b, c, d, e, f);
    }

    setTransformV2 (a, b, c, d, e, f) {
        const k = this.scale;
        this.setTransform(a * k, b * k, c * k, d * k, e * k, f * k);
    }

    updateSkin () {
        const {images} = this.stage;
        if (!this.image) {
            this.image = images.createSurface(this.canvas.width, this.canvas.height, {
                width: this.width, height: this.height, centerX: this.centerX, centerY: this.centerY, nearest: false
            });
        }
        images.writeSurface(this.image, this.canvas);
        this.stage.dirty = true;
    }

    imageFor () {
        return this.image;
    }

    dispose () {
        if (this.image) this.stage.images.destroy(this.image);
    }
}
