/** 正在画的那一遍。可以中途停下来抄一份画面，再接着画。 */
export class Brush {
    /**
     * @param {GPUCommandEncoder} encoder 命令。
     * @param {GPUTexture} texture 画到哪。
     * @param {'load'|'clear'} loadOp 要不要留着原来的内容。
     */
    constructor (encoder, texture, loadOp) {
        this.encoder = encoder;
        this.texture = texture;
        this.setup = () => {};
        this.lit = false;
        this.trim = null; // 正在画的角色只许画在这一片里
        this._begin(loadOp);
    }

    get size () {
        return [this.texture.width, this.texture.height];
    }

    /** 每次（重新）开始都要设一遍的东西：视口、绑定组。 */
    use (setup) {
        this.setup = setup;
        setup(this.pass);
    }

    pause (work) {
        this.pass.end();
        work(this.encoder);
        this._begin('load');
        this.setup(this.pass);
        if (this.trim) this.pass.setScissorRect(...this.trim);
    }

    end () {
        this.pass.end();
    }

    _begin (loadOp) {
        this.pass = this.encoder.beginRenderPass({colorAttachments: [{
            view: this.texture.createView(), loadOp, storeOp: 'store', clearValue: [0, 0, 0, 0]
        }]});
    }
}
