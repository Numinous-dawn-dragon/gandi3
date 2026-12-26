import {Bubble} from '../bubble';
import {Skin, makeCanvas} from './Skin';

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
        if (this.bubble.set(type, text, pointsLeft)) this._changed();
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

const MOST = 2560 * 1440; // 画布最多这么多像素，再大每次上传都很贵
/** 改画布的宽高会把这些全清掉，扩展设过一次就不会再设，要替它带过去。 */
const STATE = [
    'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset', 'font', 'textAlign',
    'textBaseline', 'direction', 'globalAlpha', 'globalCompositeOperation', 'imageSmoothingEnabled', 'imageSmoothingQuality',
    'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'filter'
];

/**
 * 扩展自己画的画布，和舞台一样大，按舞台坐标画。画完调 updateSkin。
 * 锚点在左上角：扩展都把它摆在舞台的左上角，「高级画笔」这类是这么约定的。
 */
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
        const device = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const wanted = this.sharp ? Math.max(device, this.stage.canvas.width / width) : device;
        const scale = Math.min(wanted, Math.sqrt(MOST / (width * height)));
        const {canvas} = this;
        const pixelWidth = Math.round(width * scale);
        const pixelHeight = Math.round(height * scale);
        if (canvas.width === pixelWidth && canvas.height === pixelHeight && this.width === width && this.height === height) return false;
        const context = canvas.getContext('2d');
        if (this.width > 0) this._stretch(context, pixelWidth, pixelHeight, scale / this.scale);
        else {
            canvas.width = pixelWidth;
            canvas.height = pixelHeight;
            context.scale(scale, scale);
        }
        if (this.image && (this.width !== width || this.height !== height)) {
            this.stage.images.destroy(this.image);
            this.image = 0;
        }
        this.scale = scale;
        this.width = width;
        this.height = height;
        this.updateSkin();
        this.changed();
        return true;
    }

    /** 换大小，画过的缩放过去，颜色、线宽、字体、变换都留着。 */
    _stretch (context, width, height, k) {
        const {canvas} = this;
        const [old, copy] = makeCanvas(canvas.width, canvas.height);
        copy.drawImage(canvas, 0, 0);
        const state = STATE.map(name => context[name]);
        const dash = context.getLineDash();
        const {a, b, c, d, e, f} = context.getTransform();
        canvas.width = width;
        canvas.height = height;
        context.drawImage(old, 0, 0, old.width * k, old.height * k);
        STATE.forEach((name, i) => {
            if (state[i] !== undefined) context[name] = state[i];
        });
        context.setLineDash(dash);
        context.setTransform(a * k, b * k, c * k, d * k, e * k, f * k);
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
        context.globalAlpha = 1;
        context.strokeStyle = context.fillStyle = 'black';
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
