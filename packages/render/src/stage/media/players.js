import log from '../../util/log';

/** GIF 里写 0 或者小得不像话的帧延时，浏览器都按 100 毫秒放。 */
const gifDelay = ms => (ms > 10 ? ms : 100);

/** 落后这么多毫秒就不逐帧追了，从当前这一帧重新计时（标签页切走、角色隐藏之后回来）。 */
const RESYNC_AFTER = 250;
/**
 * 从 GIF 头里读画面尺寸（逻辑屏幕描述，小端 16 位），不解码。
 * @param {Uint8Array} bytes GIF 文件。
 * @returns {?Array<number>} [宽, 高]；不是 GIF 就是 null。
 */
export const gifSize = bytes => {
    if (!bytes || bytes.length < 10 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) {
        return null;
    }
    return [bytes[6] | (bytes[7] << 8), bytes[8] | (bytes[9] << 8)];
};

/**
 * 一串帧，按各自的时长轮着放。帧从哪来由 `decode(i)` 决定（ImageDecoder 现解，或者一个现成的数组）。
 */
export class FramePlayer {
    /**
     * @param {object} source 帧的来源。
     * @param {number} source.count 帧数。
     * @param {number} [source.repeat] 放完一遍之后再放几遍；不给或 Infinity 是一直循环。
     * @param {function(number): Promise<{image: *, durationMs: number, close: ?function}>} source.decode 取第 i 帧。
     * @param {?function} source.close 整个来源用完了。
     */
    constructor (source) {
        this.source = source;
        this.index = 0;
        this.current = null;
        this.next = null;
        this.until = null;
        this.loops = 0;
        this.fresh = false;
        this.playing = true;
        this.closed = false;
        this._load(0, true);
    }

    get repeat () {
        const repeat = this.source.repeat;
        return typeof repeat === 'number' && isFinite(repeat) ? repeat : Infinity;
    }

    _load (index, asCurrent) {
        const slot = {index, frame: null};
        if (!asCurrent) this.next = slot;
        this.source.decode(index).then(frame => {
            if (this.closed || (!asCurrent && this.next !== slot)) {
                if (frame.close) frame.close();
                return;
            }
            if (asCurrent) {
                if (this.current && this.current.close) this.current.close();
                this.current = frame;
                this.index = index;
                this.until = null;
                this.fresh = true;
                this._preload();
            } else {
                slot.frame = frame;
            }
        }, err => {
            log.warn('MediaSkin: frame decode failed', index, err);
            if (!asCurrent && this.next === slot) this.next = null;
        });
    }

    _preload () {
        if (this.source.count < 2) return;
        let index = this.index + 1;
        if (index >= this.source.count) {
            if (this.loops >= this.repeat) return;
            index = 0;
        }
        this._load(index, false);
    }

    /** 跳到第 i 帧（编辑器、积木用）。 */
    show (index) {
        // 已经解好等着的那一帧用不上了：VideoFrame 要手动放掉，不然浏览器会一直留着它的显存
        if (this.next && this.next.frame && this.next.frame.close) this.next.frame.close();
        this.next = null;
        this.loops = 0;
        this._load(Math.max(0, Math.min(this.source.count - 1, index | 0)), true);
    }

    /** 从第一帧重新放（点绿旗时）。 */
    restart () {
        this.show(0);
    }

    image () {
        return this.current ? this.current.image : null;
    }

    /**
     * @param {number} now 毫秒。
     * @returns {boolean} 画面是不是换了。
     */
    tick (now) {
        if (!this.current) return false;
        let changed = false;
        if (this.fresh) {
            this.fresh = false;
            changed = true;
        }
        if (this.until === null) {
            this.until = now + this.current.durationMs;
        }
        if (!this.playing) {
            // 暂停着：把到点的时刻跟着往后推，恢复时接着这一帧剩下的时间走
            this.until += now - (this._last || now);
            this._last = now;
            return changed;
        }
        this._last = now;
        if (now >= this.until) {
            const next = this.next;
            if (next && next.frame) {
                if (this.current.close) this.current.close();
                if (next.index < this.index) this.loops++;
                this.current = next.frame;
                this.index = next.index;
                this.next = null;
                this.until = now - this.until > RESYNC_AFTER ?
                    now + this.current.durationMs : this.until + this.current.durationMs;
                changed = true;
                this._preload();
            } else if (!next && now - (this._retried || 0) > 500) {
                // 上一次没取成（解码出错），或者放够遍数停在最后一帧了：前者隔半秒再试一次
                this._retried = now;
                if (this.loops < this.repeat || this.index < this.source.count - 1) this._preload();
            }
        }
        return changed;
    }

    /** 没人看了：帧播放器没有要停的东西，回来时按落后太多重新计时。 */
    suspend () {}

    close () {
        this.closed = true;
        if (this.current && this.current.close) this.current.close();
        if (this.next && this.next.frame && this.next.frame.close) this.next.frame.close();
        this.current = this.next = null;
        if (this.source.close) this.source.close();
    }
}

/**
 * 一段视频：一个不进文档的 <video>，静音、循环。有人看就放，没人看就停。
 */
export class VideoPlayer {
    /**
     * @param {Uint8Array} bytes 视频文件。
     * @param {string} mime 类型。
     * @param {function(number, number)} onSize 知道画面尺寸了。
     * @param {function(Error)} onError 放不了。
     */
    constructor (bytes, mime, onSize, onError) {
        this.url = URL.createObjectURL(new Blob([bytes], {type: mime}));
        const video = this.video = document.createElement('video');
        // 舞台上的视频默认没有声音：浏览器不让带声音的视频不经点击就自动播放。
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'auto';
        this.fresh = false;
        this.playing = true;
        /** 不循环时放到头了（积木「当视频播放结束」读它）；重新播放、跳转、改成循环都会清掉。 */
        this.ended = false;
        this.closed = false;
        this._lastTime = -1;
        this._starting = false;
        this._onFrame = () => {
            if (this.closed) return;
            this.fresh = true;
            video.requestVideoFrameCallback(this._onFrame);
        };
        video.addEventListener('loadedmetadata', () => {
            if (!this.closed) onSize(video.videoWidth, video.videoHeight);
        });
        video.addEventListener('loadeddata', () => {
            this.fresh = true;
        });
        video.addEventListener('seeked', () => {
            this.fresh = true;
        });
        // 只有不循环的时候才会触发 ended。停在最后一帧，别让 tick 又把它 play() 回开头
        video.addEventListener('ended', () => {
            if (this.closed) return;
            this.playing = false;
            this.ended = true;
        });
        video.addEventListener('error', () => {
            if (!this.closed) onError(new Error(`video cannot be decoded (${mime})`));
        });
        if (typeof video.requestVideoFrameCallback === 'function') {
            this._hasFrameCallback = true;
            video.requestVideoFrameCallback(this._onFrame);
        }
        video.src = this.url;
    }

    image () {
        return this.video.readyState >= 2 ? this.video : null;
    }

    /** 总时长（秒）；元数据还没读到时是 0。 */
    get duration () {
        const duration = this.video.duration;
        return isFinite(duration) ? duration : 0;
    }

    /** 当前播放到第几秒。 */
    get time () {
        return this.video.currentTime || 0;
    }

    /** 从头播放。 */
    restart () {
        this.ended = false;
        this.video.currentTime = 0;
        this.playing = true;
        this.fresh = true;
    }

    /** 接着放；已经放完了就从头来。 */
    resume () {
        if (this.ended) {
            this.restart();
            return;
        }
        this.playing = true;
    }

    pause () {
        this.playing = false;
    }

    /** 停止：回到开头停住。 */
    stop () {
        this.playing = false;
        this.ended = false;
        this.video.currentTime = 0;
        this.fresh = true;
    }

    /**
     * 跳到第几秒（夹在 0 和总时长之间）。
     * @param {number} seconds 秒。
     */
    seek (seconds) {
        const duration = this.duration;
        const to = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
        this.video.currentTime = to;
        // 跳回去的话，放完的状态作废；停在末尾的 ended 照旧由 ended 事件重新置位
        if (!duration || to < duration) this.ended = false;
        this.fresh = true;
    }

    /**
     * 速度倍数；浏览器只认 0.0625 到 16。
     * @param {number} rate 倍数。
     */
    setRate (rate) {
        // 默认速率也改：刚建的 <video> 读文件时会把 playbackRate 重置成默认速率（克隆体抄速度时就是这时候）
        this.video.defaultPlaybackRate = this.video.playbackRate = Math.max(0.0625, Math.min(16, rate));
    }

    /**
     * 循环开关。
     * @param {boolean} on 是否循环。
     */
    setLoop (on) {
        this.video.loop = !!on;
        if (on) this.ended = false;
    }

    tick () {
        const video = this.video;
        if (this.playing && video.paused && !this._starting && video.readyState >= 2) {
            this._starting = true;
            const started = video.play();
            const settle = () => {
                this._starting = false;
            };
            // 带声音的视频在用户还没点过页面时会被浏览器拒播：退成静音再放，画面不能因为声音卡住
            const refused = err => {
                settle();
                if (err && err.name === 'NotAllowedError' && !video.muted) video.muted = true;
            };
            if (started && started.then) started.then(settle, refused); else settle();
        } else if (!this.playing && !video.paused) {
            video.pause();
        }
        if (video.readyState < 2) return false;
        if (!this._hasFrameCallback && video.currentTime !== this._lastTime) {
            this.fresh = true;
        }
        if (!this.fresh) return false;
        this.fresh = false;
        this._lastTime = video.currentTime;
        return true;
    }

    suspend () {
        if (!this.video.paused) this.video.pause();
    }

    close () {
        this.closed = true;
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();
        URL.revokeObjectURL(this.url);
    }
}

export const framesSource = source => {
    const frames = source.frames;
    return {
        count: frames.length,
        repeat: source.repeat,
        decode: index => Promise.resolve({
            image: frames[index].image,
            durationMs: gifDelay(frames[index].delayMs)
        })
    };
};

/**
 * @param {Uint8Array} bytes GIF 文件。
 * @param {?function} fallback 宿主给的解码器：bytes => {width, height, repeat, frames}（可以是 Promise）。
 * @returns {Promise<object>} FramePlayer 要的来源。
 */
export const openGif = (bytes, fallback) => {
    if (typeof ImageDecoder === 'function') {
        // eslint-disable-next-line no-undef
        const decoder = new ImageDecoder({data: bytes, type: 'image/gif'});
        return decoder.tracks.ready.then(() => decoder.completed).then(() => {
            const track = decoder.tracks.selectedTrack;
            return {
                count: track.frameCount,
                // GIF 里没写循环扩展块是「只放一遍」（0），写了 0 是一直循环（Infinity）
                repeat: track.repetitionCount,
                decode: index => decoder.decode({frameIndex: index}).then(result => ({
                    image: result.image,
                    // VideoFrame 的时长是微秒
                    durationMs: gifDelay((result.image.duration || 0) / 1000),
                    close: () => result.image.close()
                })),
                close: () => decoder.close()
            };
        });
    }
    if (typeof fallback === 'function') {
        return Promise.resolve(fallback(bytes)).then(decoded => Object.assign(
            framesSource(decoded), {width: decoded.width, height: decoded.height}));
    }
    // 都没有：只显示第一帧
    return createImageBitmap(new Blob([bytes], {type: 'image/gif'})).then(bitmap => ({
        count: 1,
        width: bitmap.width,
        height: bitmap.height,
        decode: () => Promise.resolve({image: bitmap, durationMs: 100})
    }));
};
