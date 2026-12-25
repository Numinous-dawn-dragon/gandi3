import log from '../../util/log';
import {FramePlayer, VideoPlayer, framesSource, gifSize, openGif} from '../media/players';
import {CompositePlayer, openSvgMedia} from '../media/composite';
import {Skin, makeCanvas} from './Skin';

/** 会动的造型：动图、视频、嵌着它们的矢量图。画面放在一张能反复重画的图里。 */
export class MediaSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.kind = null;
        this.player = null;
        this.source = null; // 视频的来源，角色要自己的一份播放器时照它再建
        this.instance = false; // 是不是某个角色自己的那一份
        this.resolution = 1;
        this.center = null;
        this.pixels = [0, 0];
        this.image = 0;
        this.canvas = null;
        this.generation = 0;
        this.ready = Promise.resolve({width: 0, height: 0});
    }

    get video () {
        return this.player instanceof VideoPlayer ? this.player : null;
    }

    setSource (source, resolution = 1, center = null) {
        const generation = ++this.generation;
        const kept = source.kind === 'svg' && this.player instanceof CompositePlayer ? this.player.release() : null;
        if (this.player) this.player.close();
        this.player = null;
        this.kind = source.kind;
        this.source = source.kind === 'video' ? source : null;
        this.resolution = resolution || 1;
        this.center = center;
        this.stage.media.add(this);
        this.ready = this._open(source, generation, kept).then(() => {
            if (kept) for (const player of kept.values()) player.close();
            return {width: this.pixels[0], height: this.pixels[1]};
        });
        this.ready.catch(error => {
            if (generation === this.generation) log.warn('媒体造型放不了', source.kind, error);
        });
    }

    async _open (source, generation, kept) {
        const current = () => generation === this.generation;
        const fallback = this.stage.mediaDecoders.gif;
        if (source.kind === 'svg') {
            const {x, y, width, height, player} = openSvgMedia(source.svg, fallback, kept);
            this.player = player;
            this.resolution = player.canvas.width / width;
            if (this.center) this.center = [this.center[0] - x, this.center[1] - y];
            this._resize(player.canvas.width, player.canvas.height);
            // 尺寸取造型坐标里的原值，不受像素取整影响
            this.width = width;
            this.height = height;
            return;
        }
        if (source.kind === 'video') {
            await new Promise((resolve, reject) => {
                this.player = new VideoPlayer(source.data, source.mime || 'video/mp4', (width, height) => {
                    if (current()) this._resize(width, height);
                    resolve();
                }, reject);
            });
            return;
        }
        if (source.kind === 'frames') {
            this._resize(source.width, source.height);
            this.player = new FramePlayer(framesSource(source));
            return;
        }
        this._resize(...(gifSize(source.data) || [0, 0]));
        const frames = await openGif(source.data, fallback);
        if (!current()) {
            if (frames.close) frames.close();
            return;
        }
        if (frames.width && frames.height) this._resize(frames.width, frames.height);
        this.player = new FramePlayer(frames);
    }

    /** 照 base 再开一份播放器，进度、暂停、速度各管各的。 */
    adopt (base) {
        if (!base.source) return false;
        this.instance = true;
        this.setSource(base.source, base.resolution, base.center);
        this._resize(...base.pixels);
        const frame = base.player && base.player.image();
        if (frame) this._show(frame); // 新的视频要几十毫秒才出第一帧，先借一张
        return true;
    }

    _resize (width, height) {
        if (this.pixels[0] === width && this.pixels[1] === height && this.canvas) return;
        this.pixels = [width, height];
        this.width = width / this.resolution;
        this.height = height / this.resolution;
        [this.centerX, this.centerY] = this.center || [this.width / 2, this.height / 2];
        if (this.image) this.stage.images.destroy(this.image);
        this.image = 0;
        [this.canvas, this.context] = makeCanvas(width, height);
        this.changed();
    }

    tick (now) {
        const {player} = this;
        if (!player) return;
        const shown = this.instance ? this.wearers.size > 0 : [...this.wearers].some(d => d.visible);
        if (!shown) {
            player.suspend();
            return;
        }
        if (!player.tick(now)) return;
        const frame = player.image();
        if (frame) this._show(frame);
    }

    _show (frame) {
        const {images} = this.stage;
        const {width, height} = this.canvas;
        if (frame instanceof ImageData) this.context.putImageData(frame, 0, 0);
        else {
            this.context.clearRect(0, 0, width, height);
            this.context.drawImage(frame, 0, 0, width, height);
        }
        const first = !this.image;
        if (first) {
            this.image = images.createSurface(width, height, {
                width: this.width, height: this.height, centerX: this.centerX, centerY: this.centerY,
                nearest: this.kind !== 'video' && this.kind !== 'svg'
            });
        }
        images.writeSurface(this.image, this.canvas);
        this.stage.dirty = true;
        if (first) this.changed();
    }

    imageFor () {
        return this.image;
    }

    control (op, value) {
        const {video} = this;
        if (!video) return false;
        switch (op) {
        case 'restart': video.restart(); break;
        case 'pause': video.pause(); break;
        case 'stop': video.stop(); break;
        case 'resume': video.resume(); break;
        case 'seek': video.seek(Number(value) || 0); break;
        case 'rate': video.setRate(Number(value) || 1); break;
        case 'loop': video.setLoop(value); break;
        default: return false;
        }
        return true;
    }

    info () {
        const {video} = this;
        return video && {
            time: video.time,
            duration: video.duration,
            playing: video.playing && !video.ended,
            ended: video.ended,
            loop: video.video.loop,
            rate: video.video.playbackRate
        };
    }

    restart () {
        if (!this.instance && this.player && this.player.restart) this.player.restart();
    }

    /** 一张缩略图，data URI。 */
    async poster (maxSize = 320) {
        const {generation} = this;
        await this.ready;
        for (let tries = 0; tries < 500; tries++) {
            if (generation !== this.generation) throw new Error('媒体造型换了内容');
            const frame = this.player && this.player.image();
            if (frame) {
                const [width, height] = this.pixels;
                const k = Math.min(1, maxSize / Math.max(width, height));
                const [full, context] = makeCanvas(width, height);
                if (frame instanceof ImageData) context.putImageData(frame, 0, 0);
                else context.drawImage(frame, 0, 0, width, height);
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(width * k));
                canvas.height = Math.max(1, Math.round(height * k));
                canvas.getContext('2d').drawImage(full, 0, 0, canvas.width, canvas.height);
                return canvas.toDataURL('image/png');
            }
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        throw new Error('媒体造型一直没有画面');
    }

    dispose () {
        this.generation++;
        if (this.player) this.player.close();
        this.stage.media.delete(this);
        if (this.image) this.stage.images.destroy(this.image);
    }
}
