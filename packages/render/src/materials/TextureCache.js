// VM 持有图片，一个 WebGL 上下文只上传一次。局部 UI 使用独立上下文，不能共用舞台的 WebGLTexture。
class TextureCache {
    constructor (gl) {
        this.gl = gl;
        this.items = new Map();
        this.empty = null;
    }

    upload (image) {
        const gl = this.gl;
        const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const premult = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
        const texture = gl.createTexture();
        if (!texture) throw Error('无法分配纹理');
        try {
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            if (image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
            return texture;
        } catch (error) {
            gl.deleteTexture(texture);
            throw error;
        } finally {
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premult);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
            gl.bindTexture(gl.TEXTURE_2D, previous);
        }
    }

    get (entry, layer) {
        if (!entry || !entry.image) {
            if (!this.empty) this.empty = {texture: this.upload(null), size: [1, 1]};
            return this.empty;
        }
        let item = this.items.get(entry);
        if (item) return item;
        const image = entry.image;
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        const gl = this.gl;
        try {
            if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw Error('纹理超出设备限制');
            item = {texture: this.upload(image), size: [width, height]};
        } catch (error) {
            layer.onError?.('纹理上传失败 ' + error.message);
            item = {...this.get(null, layer)};
        }
        item.release = () => {
            if (item.texture !== this.empty?.texture) gl.deleteTexture(item.texture);
            this.items.delete(entry);
            entry.releases.delete(item.release);
        };
        entry.releases.add(item.release);
        this.items.set(entry, item);
        return item;
    }

    dispose () {
        for (const item of this.items.values()) item.release();
        if (this.empty) this.gl.deleteTexture(this.empty.texture);
        this.empty = null;
    }
}

module.exports = TextureCache;
