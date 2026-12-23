const twgl = require('twgl.js');

// 预乘的叠加结果原样合回世界帧。这里两张纹理都是 FBO，没有造型上传时的 Y 翻转。
const blit = () => [
    'attribute vec2 a_position; varying vec2 uv; void main(){' +
        'gl_Position = vec4(a_position*2.,0.,1.); uv = a_position+.5; }',
    'precision mediump float; varying vec2 uv; uniform sampler2D image; void main(){ gl_FragColor = texture2D(image,uv); }'
];

const destroy = (gl, target) => {
    if (!target) return;
    gl.deleteTexture(target.texture);
    gl.deleteFramebuffer(target.framebuffer);
};

// 和当前世界像素一一对应。透明洞、脚底切行和 sampleOcclusion 读取造型框外都依赖完整的前景。
const allocate = (gl, width, height, filter = gl.LINEAR) => {
    const framebuffer = gl.createFramebuffer();
    const texture = gl.createTexture();
    const target = {width, height, framebuffer, texture, format: 'rgba8'};
    if (texture && framebuffer) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return target;
    }
    destroy(gl, target);
    return null;
};

class Occlusion {
    constructor (gl) {
        this.gl = gl;
        this.list = [];
        this.rows = [];
        this.subjects = [];
        this.ids = new Set();
        this.orders = new Map();
    }

    dispose () {
        this.releaseRanks();
        destroy(this.gl, this.mask);
        destroy(this.gl, this.color);
        this.mask = this.color = null;
    }

    releaseRanks () {
        destroy(this.gl, this.ranks);
        if (this.table) this.gl.deleteTexture(this.table);
        this.ranks = this.table = this.tableSize = this.bytes = null;
    }

    // RGBA8 的 RGB 只存层序。不可把半透明颜色混成一个不存在的对象编号。
    // 角色编号分开查一张小表，因而不受 8/16 位限制。仅在对象顺序变化时上传。
    uploadTable () {
        if (this.count > 1048575) return false;
        const gl = this.gl;
        const width = 1024;
        const height = Math.ceil((this.count + 1) / width);
        let dirty = false;
        if (!this.bytes || height > this.tableSize[1]) {
            this.bytes = new Uint8Array(width * height * 4);
            this.tableSize = [width, height];
            dirty = true;
        }
        const data = this.bytes;
        for (let i = 0; i < this.list.length; i++) {
            const id = this.list[i] + 1;
            if (id > 16777215) return false;
            const p = (i + this.first) * 4;
            if (data[p] === (id & 255) && data[p + 1] === ((id >> 8) & 255) && data[p + 2] === (id >> 16)) continue;
            dirty = true;
            data[p] = id;
            data[p + 1] = id >> 8;
            data[p + 2] = id >> 16;
            data[p + 3] = 255;
        }
        if (!dirty && this.table) return true;
        gl.activeTexture(gl.TEXTURE0);
        if (!this.table) {
            this.table = gl.createTexture();
            if (!this.table) return false;
            gl.bindTexture(gl.TEXTURE_2D, this.table);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        }
        gl.bindTexture(gl.TEXTURE_2D, this.table);
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
        if (flip) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, this.tableSize[1], 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
        } finally {
            if (flip) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        }
        return true;
    }

    begin (watchOrder) {
        this.list.length = this.rows.length = this.subjects.length = 0;
        this.count = 0;
        this.record = this.query || watchOrder;
        this.orders.clear();
    }

    // 扩展可能拆成多段调用原生绘制。记下实际排序、地图切行后的各段，跳过扩展代理、
    // UI 和最靠后的主体之前的部分。不能在重绘前景时再按脚底重排一次。
    append (renderer, ids, rows, start, end, cull) {
        const offset = this.count + 1 - start;
        this.count += end - start;
        for (let i = start; i < end; i++) {
            const id = ids[i];
            if (this.record && !this.orders.has(id)) this.orders.set(id, i + offset);
            if (this.ids.size === 0) continue;
            if (this.ids.has(id)) {
                const d = renderer._allDrawables[id];
                if (d && d.skin && !d.skin.isTilemap && !d.skin.renderSkeleton && d.getVisible() &&
                    (!cull || renderer._cullTest(d) === renderer.constructor.CULL_ON_SCREEN)) {
                    if (!this.subjects.length) this.first = i + offset;
                    this.subjects.push(this.list.length);
                }
            }
            if (!this.subjects.length) continue;
            this.list.push(id);
            this.rows.push(rows ? rows[i] : null);
        }
        return offset;
    }

    draw (renderer, mode, projection, world) {
        if (!this.subjects.length) return;
        const gl = this.gl;
        const {width, height} = world;
        if (!width || !height) return;
        const fail = message => {
            for (const index of this.subjects) {
                for (const layer of renderer._gameMaterials.get(this.list[index])) {
                    if (layer.source.overlay && layer.onError) layer.onError(message);
                }
            }
        };
        if (this.mask && (this.mask.width !== width || this.mask.height !== height)) this.dispose();
        // 单角色只需一张前景纹理。多角色共享第二张反向合成缓冲，不按角色数占用显存。
        if (width * height > 4096 * 2160) return fail('前景合成的画布像素数超过 4096 × 2160');
        this.world = world;
        this.multi = this.subjects.length > 1;
        renderer._doExitDrawRegion();
        const bind = target => gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        const clear = target => {
            bind(target);
            gl.clear(gl.COLOR_BUFFER_BIT);
        };
        try {
            if (!this.mask) this.mask = allocate(gl, width, height);
            if (this.multi && !this.color) this.color = allocate(gl, width, height);
            if (!this.mask || (this.multi && !this.color)) {
                this.dispose();
                return fail('无法创建前景合成缓冲');
            }
            gl.viewport(0, 0, width, height);
            gl.disable(gl.SCISSOR_TEST);
            gl.disable(gl.DEPTH_TEST);
            gl.enable(gl.BLEND);
            gl.clearColor(0, 0, 0, 0);
            if (this.multi) clear(this.color);
            clear(this.mask);
            const common = {framebufferWidth: width, framebufferHeight: height, allowTiles: true,
                resolvedRows: this.rows, orderOffset: this.first};
            if (this.front) {
                if (!this.ranks) this.ranks = allocate(gl, width, height, gl.NEAREST);
                if (!this.ranks || !this.uploadTable()) {
                    this.releaseRanks();
                    return fail('无法创建图层索引，绘制顺序上限 1048575，渲染编号上限 16777215');
                }
                clear(this.ranks);
                // 世界最前一层与查询者无关，只画一次。片元读取时再排除查询者自己和后方。
                const dither = gl.isEnabled(gl.DITHER);
                gl.disable(gl.BLEND);
                gl.disable(gl.DITHER);
                try {
                    renderer._drawThese(this.list, mode, projection,
                        {...common, composite: this.ranks, ranks: true, startIndex: 1});
                } finally {
                    gl.enable(gl.BLEND);
                    if (dither) gl.enable(gl.DITHER);
                }
            }
            const foreground = {...common, composite: this.mask};
            const overlay = {...common, composite: this.multi ? this.color : world, overlay: this};
            let end = this.list.length;
            // 前景 alpha = 1 - Π(1 - alpha_i)，各段顺序不影响结果。由前往后只追加新增的一段，
            // 每个遮挡者最多重绘一次。叠加色用 destination-over，靠前的角色始终压住后排。
            for (let i = this.subjects.length - 1; i >= 0; i--) {
                const index = this.subjects[i];
                if (index + 1 < end) {
                    bind(this.mask);
                    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                    foreground.startIndex = index + 1;
                    foreground.endIndex = end;
                    renderer._drawThese(this.list, mode, projection, foreground);
                }
                end = index + 1;
                bind(overlay.composite);
                if (this.multi) gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
                else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                overlay.startIndex = index;
                overlay.endIndex = index + 1;
                renderer._drawThese(this.list, mode, projection, overlay);
            }
            if (this.multi) {
                const info = renderer._materials.program([], 'overlay-blit', blit).info;
                if (!info) return fail('无法合成前景');
                bind(world);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                gl.useProgram(info.program);
                twgl.setBuffersAndAttributes(gl, info, renderer._bufferInfo);
                twgl.setUniforms(info, {image: this.color.texture});
                twgl.drawBufferInfo(gl, renderer._bufferInfo, gl.TRIANGLES);
            }
        } finally {
            renderer._doExitDrawRegion();
            renderer._regionId = null;
            bind(world);
            this.world = null;
            gl.viewport(0, 0, width, height);
            gl.clearColor(...renderer._backgroundColor4f);
            gl.activeTexture(gl.TEXTURE0);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
    }
}

module.exports = Occlusion;
