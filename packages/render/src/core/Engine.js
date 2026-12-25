import {Images} from './Images';
import {WebGPUBackend} from '../backend/webgpu/WebGPUBackend';
import {WebGL2Backend} from '../backend/webgl2/WebGL2Backend';

const BACKENDS = {webgpu: WebGPUBackend, webgl2: WebGL2Backend};
const RETRIES = 5;

/** 地址栏加 ?backend=webgl2 只用这一种，排查显卡问题时用。 */
const preferred = () => {
    const asked = globalThis.location && new URLSearchParams(globalThis.location.search).get('backend');
    return BACKENDS[asked] ? [asked] : Object.keys(BACKENDS);
};

/**
 * 渲染引擎的入口：若干画面（View）+ 一份图片库 + 一个显卡后端。
 * 造出来就能用。后端在背后连接，连上之前场景照常改，连上那一刻把图片全部传过去；
 * 显卡断开后恢复也是同一条路。
 */
export class Engine {
    /**
     * @param {HTMLCanvasElement|OffscreenCanvas} canvas 画到哪。
     * @param {object} [options] {backends: 依次尝试的后端, powerPreference}。
     */
    constructor (canvas, options = {}) {
        this.canvas = canvas;
        this.options = options;
        this.names = options.backends || preferred();
        this.views = [];
        this.backend = null;
        this.images = new Images();
        this.drawn = '';
        this.closed = false;
        this.failures = 0;
        this.onGraphics = () => {}; // 'ready' 连上了，'lost' 断开了，'missing' 这台设备用不了
        this.ready = this._connect();
        this.ready.catch(error => {
            console.error(error);
            this.onGraphics('missing');
        });
    }

    resize (width, height) {
        const {canvas} = this;
        if (canvas.width === width && canvas.height === height) return;
        canvas.width = width;
        canvas.height = height;
        this.invalidate();
    }

    /** 催一次：断开的显卡请尽快回来。 */
    askBack () {
        const {lostBackend} = this;
        if (this.backend || !lostBackend) return;
        if (this.failures > RETRIES) {
            this.failures = 0;
            this._recover(lostBackend);
        } else if (lostBackend.askBack) lostBackend.askBack();
    }

    invalidate () {
        this.drawn = '';
    }

    /** @returns {boolean} 这一帧真的画了没有；世界、镜头、图片都没变就不画。 */
    draw () {
        if (!this.backend) return false;
        // 先画各张图，再画屏幕：穿着它们的角色要用这一帧的内容
        for (const surface of this.images.surfaces.values()) this._drawSurface(surface);
        const state = this._state(this.views);
        const changed = state !== this.drawn;
        if (changed) this.backend.draw(this.views, this.images);
        this.drawn = state;
        this.images.sweep();
        return changed;
    }

    releaseWorld (world) {
        if (this.backend) this.backend.releaseWorld(world);
        this.views = this.views.filter(view => view.world !== world);
    }

    destroy () {
        this.closed = true;
        if (this.backend) this.backend.destroy();
        this.backend = null;
    }

    _drawSurface (surface) {
        if (surface.views.length === 0 || surface.held) return;
        // 画笔这种只往上添的，没有新东西就什么都不用做
        if (surface.keep && !surface.fresh && surface.views.every(view => view.world.count === 0)) return;
        const state = this._state(surface.views, surface.id);
        if (state === surface.drawn && !surface.fresh) return;
        this.backend.draw(surface.views, this.images, surface);
        surface.fresh = false;
        surface.drawn = state;
        surface.revision++;
        if (surface.onDrawn) surface.onDrawn();
    }

    /** 决定画面长什么样的一切。self 是正在画的那张图，穿着它自己的角色不画，也就不看它。 */
    _state (views, self = 0) {
        const parts = [this.images.version];
        for (const view of views) {
            const {world, camera, rect, background} = view;
            if (world.lighting && world.lighting.enabled) parts.push(world.lighting.version);
            parts.push(world.version, camera.mask, camera.transform(), rect, background);
            if (camera.tilted) {
                const {tilt, fov, z, blur, mist, fade, keep} = camera;
                // 水面、正在变透的墙每帧都在动
                parts.push(tilt, fov, z, blur, mist, fade, keep.map(({row}) => row), world.ground.version, this.backend.restless(view) ? performance.now() : 0);
            }
            if (world.depths.length > 1) for (const depth of world.depths) if (depth) parts.push(camera.depth(depth));
            for (const id of world.solo) {
                const surface = this.images.surfaces.get(world.imageOf(id));
                if (surface && surface.id !== self) parts.push(surface.revision);
            }
            for (const pieces of world.parts.values()) for (const {mesh, cloud} of pieces) parts.push((mesh || cloud).version);
        }
        return parts.join();
    }

    async _connect () {
        for (const name of this.names) {
            try {
                const backend = await BACKENDS[name].create(this.canvas, this.options);
                if (!backend) continue;
                if (this.closed) {
                    backend.destroy();
                    return;
                }
                this.names = [name]; // 一块画布只能要一种上下文，重连也还是它
                this._attach(backend);
                return;
            } catch (error) {
                console.warn(`渲染后端 ${name} 启动失败`, error);
            }
        }
        throw new Error('这台设备既不支持 WebGPU 也不支持 WebGL 2');
    }

    _attach (backend) {
        this.backend = backend;
        backend.wake = () => this.invalidate();
        this.images.attach(backend);
        this.invalidate();
        this.draw();
        this.onGraphics('ready');
        backend.lost.then(() => {
            if (this.closed || this.backend !== backend) return;
            this.lostBackend = backend;
            this.backend = null;
            this.images.attach(null);
            this.onGraphics('lost');
            if (++this.failures <= RETRIES) this._recover(backend);
        });
    }

    async _recover (backend) {
        const asking = backend.askBack && setInterval(() => backend.askBack(), 1000);
        await backend.restored;
        clearInterval(asking);
        await this._connect().catch(error => console.error('显卡断开后没能恢复', error));
    }
}
