import {World, OPACITY} from '../../core/World';
import {Camera, View} from '../../core/Camera';
import {placement} from '../../core/Query';
import {Skin, makeCanvas} from './Skin';

const JOURNAL = 50000;

/**
 * 画笔层：一张只往上添的图。落下的笔迹和图章先攒在一个小世界里，画舞台之前一次画进图里再清空，
 * 所以一帧画几万笔也只是一次绘制。
 */
export class PenSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.ink = new World(['ink']);
        this.camera = new Camera(1, 1);
        this.image = 0;
        // 同一份笔迹在 CPU 上的账：没人问「碰到颜色」就只是记着，问了才画到 paper 上
        this.journal = [];
        [this.paper, this.pencil] = makeCanvas(1, 1);
        this.version = 0;
        this.resize();
    }

    /** 舞台尺寸或清晰度变了：换一张新的，旧画面缩放过去。 */
    resize () {
        const {stage} = this;
        const [width, height] = stage.getNativeSize();
        const quality = stage.getRenderQuality();
        const pixelWidth = Math.round(width * quality);
        const pixelHeight = Math.round(height * quality);
        const old = this.image && stage.images.surfaces.get(this.image);
        if (old && old.width === pixelWidth && old.height === pixelHeight && this.width === width) return;
        const before = this.image && {image: this.image, width: this.width, height: this.height};
        this.width = this.camera.width = width;
        this.height = this.camera.height = height;
        this.centerX = width / 2;
        this.centerY = height / 2;
        this.image = stage.images.createSurface(pixelWidth, pixelHeight, {
            width, height, centerX: this.centerX, centerY: this.centerY, nearest: false,
            views: [new View(this.ink, this.camera)], keep: true
        });
        const surface = stage.images.surfaces.get(this.image);
        surface.read = () => this._read();
        surface.readVersion = this.version;
        surface.onDrawn = () => {
            this.ink.clear();
            if (this.retired) stage.images.destroy(this.retired);
            this.retired = 0;
        };
        if (this.paper.width !== width || this.paper.height !== height) {
            const old = this._read();
            [this.paper, this.pencil] = makeCanvas(width, height);
            this.pencil.drawImage(old, 0, 0, width, height);
        }
        if (before) {
            const copy = this.ink.create('ink');
            this.ink.wear(copy, before.image, true);
            this.ink.reorder(copy, order => order.toBack(copy));
            if (this.retired) stage.images.destroy(this.retired);
            this.retired = before.image; // 等搬过去了再删
        }
        this.changed();
    }

    clear () {
        this.ink.clear();
        this.journal.length = 0;
        this.pencil.setTransform(1, 0, 0, 1, 0, 0);
        this.pencil.clearRect(0, 0, this.paper.width, this.paper.height);
        this._noted();
        this.stage.images.surfaces.get(this.image).fresh = true;
        this.stage.dirty = true;
    }

    line ({color4f, diameter}, x0, y0, x1, y1) {
        this.ink.stroke('ink', x0, y0, x1, y1, diameter, color4f);
        this._note([x0, y0, x1, y1, diameter, ...color4f]);
        this.stage.dirty = true;
    }

    stamp (drawable) {
        const {world, row} = drawable;
        const {images} = this.stage;
        const image = world.imageOf(row);
        if (!image) return;
        this.ink.show(this.ink.copy('ink', world, row), true); // 隐藏的角色也能盖章
        const source = images.sources[image];
        if (source) {
            const matrix = placement(world, images, row, source.width, source.height);
            this._note({source, matrix, alpha: Math.max(0, Math.min(1, world.get(row, OPACITY)))});
        }
        this.stage.dirty = true;
    }

    _note (entry) {
        this.journal.push(entry);
        this._noted();
        if (this.journal.length >= JOURNAL) this._read();
    }

    _noted () {
        this.version++;
        const surface = this.stage.images.surfaces.get(this.image);
        if (surface) surface.readVersion = this.version;
    }

    /** 把账上的都画到 paper 上，返回它。 */
    _read () {
        const {paper, pencil, journal} = this;
        if (journal.length === 0) return paper;
        pencil.lineCap = 'round';
        for (const entry of journal) {
            pencil.setTransform(1, 0, 0, -1, paper.width / 2, paper.height / 2);
            if (entry.source) {
                pencil.transform(...entry.matrix);
                pencil.globalAlpha = entry.alpha;
                pencil.drawImage(entry.source, 0, 0);
                pencil.globalAlpha = 1;
                continue;
            }
            const [x0, y0, x1, y1, diameter, r, g, b, a] = entry;
            pencil.strokeStyle = `rgb(${r * 255} ${g * 255} ${b * 255} / ${a})`;
            pencil.lineWidth = diameter;
            pencil.beginPath();
            pencil.moveTo(x0, y0);
            pencil.lineTo(x1, y1);
            pencil.stroke();
        }
        journal.length = 0;
        return paper;
    }

    imageFor () {
        return this.image;
    }

    dispose () {
        this.stage.engine.releaseWorld(this.ink);
        this.stage.images.destroy(this.image);
        if (this.retired) this.stage.images.destroy(this.retired);
    }
}
