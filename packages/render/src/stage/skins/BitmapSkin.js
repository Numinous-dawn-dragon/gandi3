import {Skin, makeCanvas} from './Skin';

const sizeOf = source => [
    source.naturalWidth || source.videoWidth || source.width,
    source.naturalHeight || source.videoHeight || source.height
];

export class BitmapSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.image = 0;
    }

    /**
     * @param {ImageData|CanvasImageSource} source 像素。
     * @param {number} resolution 几个像素算一个舞台单位。
     * @param {?Array<number>} center 旋转中心，不给就是正中。
     */
    setBitmap (source, resolution = 2, center = null) {
        const [pixelWidth, pixelHeight] = sizeOf(source);
        this.width = pixelWidth / resolution;
        this.height = pixelHeight / resolution;
        [this.centerX, this.centerY] = center || [this.width / 2, this.height / 2];
        if (pixelWidth > 0 && pixelHeight > 0) {
            // 留一份自己的拷贝：调用方常常重复用同一块画布
            const [canvas, context] = makeCanvas(pixelWidth, pixelHeight);
            if (source instanceof ImageData) context.putImageData(source, 0, 0);
            else context.drawImage(source, 0, 0);
            this.image = this.store(this.image, canvas, true);
        } else if (this.image) {
            this.stage.images.destroy(this.image);
            this.image = 0;
        }
        this.changed();
    }

    imageFor () {
        return this.image;
    }

    dispose () {
        if (this.image) this.stage.images.destroy(this.image);
    }
}
