import type {Picture} from '../io/pictures';
import {Layer, Part, Poly, Scene, V3, uvOf} from '../model/geometry';
import type {Lens} from '../model/lens';

/**
 * 编辑器中间那块画面：自己一块 WebGL 2 画布，和舞台无关。
 *
 * 先把每个面的编号画进一张图，再画地面、影子、模型，最后按编号图描边：同一个面里没有线，面和面、形体和形体之间才有。
 * 凹凸和舞台上的算法一样（见渲染器 backend/webgl2/diorama.glsl.js 的 solidWith），没有光照扩展也能看出效果。
 */

const MESH = `#version 300 es
layout(location=0) in vec3 at; layout(location=1) in vec3 normal; layout(location=2) in vec2 uv; layout(location=3) in vec3 tint;
layout(location=4) in vec4 id; layout(location=5) in vec4 style;
uniform mat4 view; uniform float mode; uniform vec3 sun;
out vec3 vAt; out vec3 vNormal; out vec2 vUv; out vec3 vTint; flat out vec4 vId; flat out vec4 vStyle;
void main () {
    vec3 p = at;
    if (mode > 1.5) { p -= sun * (at.z / sun.z); p.z = 0.05; }
    gl_Position = view * vec4(p, 1);
    vAt = at; vNormal = normal; vUv = uv; vTint = tint; vId = id; vStyle = style;
}`;
/** vStyle：出了图怎么办（1 平铺，2 是方块，uv 是第几格）、哪一层（0 底下的纯色 1 立牌 2 贴图）、凹凸、发光（1 整张 2 另一张图）。 */
const MESH_PAINT = `#version 300 es
precision highp float;
uniform sampler2D picture; uniform sampler2D relief; uniform sampler2D shine;
uniform float mode; uniform float mapped; uniform float cells; uniform vec3 sun; uniform vec4 lamp;
in vec3 vAt; in vec3 vNormal; in vec2 vUv; in vec3 vTint; flat in vec4 vId; flat in vec4 vStyle; out vec4 color;
float height (vec2 at) { return dot(texture(picture, at), vec4(0.3, 0.55, 0.15, 0)); }
void main () {
    vec3 x1 = dFdx(vAt); vec3 y1 = dFdy(vAt); vec2 x2 = dFdx(vUv); vec2 y2 = dFdy(vUv);
    vec4 c = vec4(vTint, 1);
    if (vStyle.y > 0.5) {
        c = texture(picture, vUv);
        if (vStyle.x < 0.5 && (vUv.x < 0.0 || vUv.y < 0.0 || vUv.x > 1.0 || vUv.y > 1.0)) c = vec4(0);
    }
    if (vStyle.y > 1.5 && (mode > 0.5 || c.a < 0.004)) discard;
    if (vStyle.y > 0.5 && vStyle.y < 1.5 && c.a < 0.4) discard;
    if (mode > 1.5) { color = vec4(0, 0, 0, 0.3); return; }
    if (mode > 0.5) { color = vId; return; }
    if (cells > 0.5 && vStyle.x > 1.5) {
        // 搭方块时画出一格一格的边，同色的一大片也看得出落在哪格
        vec2 wide = max(fwidth(vUv), vec2(1e-5));
        vec2 off = abs(fract(vUv - 0.5) - 0.5) / wide;
        float line = (1.0 - clamp(min(off.x, off.y) - 0.25, 0.0, 1.0)) * clamp(1.5 - max(wide.x, wide.y) * 5.0, 0.0, 1.0);
        c.rgb = mix(c.rgb, vec3(step(dot(c.rgb, vec3(0.3, 0.55, 0.15)), 0.42)), line * 0.2);
    }
    vec3 n = normalize(vNormal);
    if (vStyle.y > 0.5 && vStyle.z > 0.001) {
        vec2 px = 1.0 / vec2(textureSize(picture, 0));
        vec3 m = mapped > 0.5 ? texture(relief, vUv).rgb * 2.0 - 1.0 :
            vec3(height(vUv - vec2(px.x, 0)) - height(vUv + vec2(px.x, 0)), height(vUv + vec2(0, px.y)) - height(vUv - vec2(0, px.y)), 1);
        float turn = sign(x2.x * y2.y - y2.x * x2.y);
        vec3 right = (x1 * y2.y - y1 * x2.y) * turn; vec3 down = (y1 * x2.x - x1 * y2.x) * turn;
        if (length(right) > 1e-9 && length(down) > 1e-9) n = normalize(normalize(right) * m.x * vStyle.z - normalize(down) * m.y * vStyle.z + n * max(m.z, 0.2));
    }
    float light = 0.6 + 0.14 * n.z + 0.34 * max(0.0, dot(n, sun));
    if (lamp.w > 0.5) {
        vec3 d = lamp.xyz - vAt;
        light = 0.26 + 0.05 * n.z + 1.15 * max(0.0, dot(n, normalize(d))) / (1.0 + dot(d, d) / 9000.0);
    }
    light *= 0.86 + 0.14 * smoothstep(0.0, 14.0, vAt.z);
    vec3 glow = vStyle.w > 1.5 ? texture(shine, vUv).rgb * c.a : vStyle.w > 0.5 ? c.rgb : vec3(0);
    color = vec4(min(c.rgb * light + glow, vec3(c.a)), c.a);
}`;
const FULL = `#version 300 es
out vec2 uv; void main () { uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2.0 - 1.0, 0, 1); }`;
/** 选中的形体用一张小图记着，按编号查。 */
const EDGE = `#version 300 es
precision highp float;
uniform sampler2D ids; uniform sampler2D chosen; uniform vec3 accent; uniform vec2 hot; uniform float dpr;
in vec2 uv; out vec4 color;
float picked (vec4 at) { return at.a < 0.5 ? 0.0 : texelFetch(chosen, ivec2(int(at.b * 255.0 + 0.5) + 256 * int((1.0 - at.a) * 255.0 + 0.5), 0), 0).r; }
void main () {
    vec2 px = 1.0 / vec2(textureSize(ids, 0));
    vec4 me = texture(ids, uv);
    float line = 0.0; float around = 0.0; float mine = picked(me);
    for (int i = 0; i < 4; i++) {
        vec2 way = i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1);
        line += float(distance(texture(ids, uv + way * px * dpr * 0.8), me) > 0.0015);
        around = max(around, picked(texture(ids, uv + way * px * dpr * 2.2)) * (1.0 - mine));
    }
    line = min(1.0, line / 2.0) * 0.5;
    color = vec4(vec3(0.05, 0.05, 0.08) * line, line);
    if (hot.x + hot.y > 0.0 && me.a > 0.5 && distance(me.rg, hot) < 0.002) color = vec4(accent * 0.26, 0.26) + color * 0.74;
    if (around > 0.5) color = vec4(accent, 1);
}`;
const FLOOR = `#version 300 es
layout(location=0) in vec3 at; uniform mat4 view; out vec2 p; void main () { p = at.xy; gl_Position = view * vec4(at, 1); }`;
const FLOOR_PAINT = `#version 300 es
precision highp float;
uniform vec3 ink; uniform vec3 accent; uniform vec2 middle; uniform float reach; uniform float mirror; uniform vec3 fine; uniform float sheet; in vec2 p; out vec4 color;
float grid (vec2 at, float cell, float wide) {
    vec2 f = max(fwidth(p) / cell, vec2(1e-5));
    vec2 g = abs(fract(at / cell - 0.5) - 0.5) / f;
    return (1.0 - clamp(min(g.x, g.y) / wide, 0.0, 1.0)) * clamp(1.4 - max(f.x, f.y) * 5.0, 0.0, 1.0);
}
void main () {
    float near = 1.0 - smoothstep(reach * 0.35, reach, distance(p, middle));
    float a = max(grid(p - fine.yz, fine.x, 1.0) * (fine.x == 8.0 ? 0.12 : 0.2), grid(p, 32.0, 1.15) * 0.26) * near;
    float axis = (1.0 - clamp(abs(p.x) / fwidth(p.x) / 1.3, 0.0, 1.0)) * near * mirror * step(0.35, fract(p.y / 8.0)) * 0.8;
    // 地面有一层底色，贴近了看也知道东西站在哪
    float all = max(max(a, axis), sheet * near);
    color = vec4(mix(ink, accent, step(a, axis) * step(0.001, axis)) * all, all);
}`;

const SIZES = [3, 3, 2, 3, 4, 4];
const STRIDE = 19;
const CHOSEN = 1024;
const SUN: V3 = [-0.352, -0.528, 0.773];
const rgb = (hex: string): V3 => {
    const n = parseInt(hex.slice(1, 7), 16) || 0;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

interface Batch {picture: Picture | null; relief: Picture | null; shine: Picture | null; floor: number; from: number; count: number; array: WebGLVertexArrayObject}
/** 一块面在显卡里的那份。looks 是画它时用的外观，变了才重做。 */
interface Piece {looks: Array<{id: string; faces: Part['faces']; colour: string}>; batches: Batch[]; array: WebGLVertexArrayObject; buffer: WebGLBuffer}
type Program = {program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null};

export interface Look {
    ink: string;
    accent: string;
    dpr: number;
    selected?: string[];
    /** 指着的面，`形体/面`。 */
    hot?: string | null;
    /** 画出左右对称的中线。 */
    mirror?: boolean;
    /** 只画模型：没有地面、影子、描边。 */
    bare?: boolean;
    /** 试光的灯。 */
    lamp?: V3 | null;
    /** 搭方块时：方块上画格线，地面的格子和模型对齐。 */
    cells?: {cell: number; x: number; y: number} | null;
}

export class View {
    private readonly gl: WebGL2RenderingContext;
    private programs!: Record<'mesh' | 'edge' | 'floor', Program>;
    private floor!: {array: WebGLVertexArrayObject; buffer: WebGLBuffer};
    private empty!: WebGLVertexArrayObject;
    private ids!: {frame: WebGLFramebuffer; texture: WebGLTexture; depth: WebGLRenderbuffer; size: string};
    private chosen!: WebGLTexture;
    private textures = new Map<string, WebGLTexture>();
    private pieces = new Map<Poly[], Piece>();
    private batches: Batch[] = [];
    private faces = new Map<string, number>();
    private parts = new Map<string, number>();
    private loaded: {scene: Scene; pictures: Map<string, Picture>} | null = null;
    /** 显卡重置过，要重画。 */
    onRestored: (() => void) | null = null;
    private readonly lost = (e: Event): void => e.preventDefault();
    private readonly restored = (): void => {
        this.textures.clear();
        this.pieces.clear();
        this.start();
        if (this.loaded) {
            const {scene, pictures} = this.loaded;
            this.loaded = null;
            this.load(scene, pictures);
        }
        this.onRestored?.();
    };

    constructor (readonly canvas: HTMLCanvasElement) {
        const gl = canvas.getContext('webgl2', {antialias: true, alpha: true, premultipliedAlpha: true, stencil: true});
        if (!gl) {
            throw new Error('WebGL 2');
        }
        this.gl = gl;
        this.start();
        canvas.addEventListener('webglcontextlost', this.lost);
        canvas.addEventListener('webglcontextrestored', this.restored);
    }

    private start (): void {
        const {gl} = this;
        const program = (vertex: string, paint: string): Program => {
            const made = gl.createProgram() as WebGLProgram;
            for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, paint]] as const) {
                const shader = gl.createShader(type) as WebGLShader;
                gl.shaderSource(shader, text);
                gl.compileShader(shader);
                gl.attachShader(made, shader);
            }
            gl.linkProgram(made);
            if (!gl.isContextLost() && !gl.getProgramParameter(made, gl.LINK_STATUS)) {
                throw new Error(gl.getProgramInfoLog(made) ?? 'shader');
            }
            const spots = new Map<string, WebGLUniformLocation | null>();
            return {program: made, at: name => {
                if (!spots.has(name)) {
                    spots.set(name, gl.getUniformLocation(made, name));
                }
                return spots.get(name) ?? null;
            }};
        };
        this.programs = {mesh: program(MESH, MESH_PAINT), edge: program(FULL, EDGE), floor: program(FLOOR, FLOOR_PAINT)};
        this.floor = this.buffers([3], 3);
        this.empty = gl.createVertexArray() as WebGLVertexArrayObject;
        this.ids = {
            frame: gl.createFramebuffer() as WebGLFramebuffer, texture: gl.createTexture() as WebGLTexture,
            depth: gl.createRenderbuffer() as WebGLRenderbuffer, size: ''
        };
        this.chosen = gl.createTexture() as WebGLTexture;
    }

    private buffers (sizes: number[], stride: number): {array: WebGLVertexArrayObject; buffer: WebGLBuffer} {
        const {gl} = this;
        const [array, buffer] = [gl.createVertexArray() as WebGLVertexArrayObject, gl.createBuffer() as WebGLBuffer];
        gl.bindVertexArray(array);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        sizes.reduce((offset, size, i) => {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offset * 4);
            return offset + size;
        }, 0);
        return {array, buffer};
    }

    private sampled (texture: WebGLTexture, min: number, mag: number, wrap: number): void {
        const {gl} = this;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    }

    private textureOf ({stamp, canvas, crisp}: Picture): WebGLTexture {
        const {gl} = this;
        const known = this.textures.get(stamp);
        if (known) {
            return known;
        }
        const texture = gl.createTexture() as WebGLTexture;
        this.sampled(texture, gl.LINEAR_MIPMAP_LINEAR, crisp ? gl.NEAREST : gl.LINEAR, gl.REPEAT);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
        gl.generateMipmap(gl.TEXTURE_2D);
        this.textures.set(stamp, texture);
        return texture;
    }

    /** 换上这一份模型。一块面一份顶点，只重做变了的：拖一张贴图、放一格方块时别的都不动。 */
    load (scene: Scene, pictures: Map<string, Picture>): void {
        if (this.loaded?.scene === scene && this.loaded.pictures === pictures) {
            return;
        }
        if (this.loaded?.pictures !== pictures || this.faces.size > 60000 || this.parts.size > CHOSEN - 100) {
            this.drop(this.pieces);
            this.faces.clear();
            this.parts.clear();
        }
        this.loaded = {scene, pictures};
        const old = this.pieces;
        this.pieces = new Map();
        for (const chunk of scene.chunks) {
            const known = old.get(chunk);
            const fresh = known && known.looks.every(({id, faces, colour}) => {
                const part = scene.placed.get(id);
                return part && part.faces === faces && part.colour === colour;
            });
            if (known && fresh) {
                old.delete(chunk);
            }
            this.pieces.set(chunk, known && fresh ? known : this.piece(scene, pictures, chunk));
        }
        this.drop(old);
        // 底下的先画，贴图一张张叠在上面
        this.batches = [...this.pieces.values()].flatMap(({batches}) => batches).sort((a, b) => a.floor - b.floor);
        this.forget(pictures);
    }
    private drop (pieces: Map<Poly[], Piece>): void {
        for (const {array, buffer} of pieces.values()) {
            this.gl.deleteVertexArray(array);
            this.gl.deleteBuffer(buffer);
        }
        pieces.clear();
    }

    /** 把一块面摊成三角形。每个面先一层纯色，贴图叠在上面，同一层里用同样几张图的一起画。 */
    private piece (scene: Scene, pictures: Map<string, Picture>, polys: Poly[]): Piece {
        const looks = new Map<string, Part>();
        const floors: Array<Map<string, Pick<Batch, 'picture' | 'relief' | 'shine'> & {polys: Array<{poly: Poly; layer: Layer | null}>; count: number}>> = [];
        const put = (poly: Poly, floor: number, layer: Layer | null): void => {
            const picture = (layer && pictures.get(layer.costume)) ?? null;
            if (layer && !picture) {
                return;
            }
            const relief = (layer?.map && pictures.get(layer.map)) || null;
            const shine = (layer?.glow && layer.glow !== 'self' && pictures.get(layer.glow)) || null;
            const groups = floors[floor] ??= new Map();
            const key = layer ? [picture, relief, shine].map(one => one?.stamp ?? '').join('|') : '';
            const group = groups.get(key) ?? {picture, relief, shine, polys: [], count: 0};
            groups.set(key, group);
            group.polys.push({poly, layer});
            group.count += (poly.v.length - 2) * 3;
        };
        for (const poly of polys) {
            const part = scene.placed.get(poly.part);
            if (!part) {
                continue;
            }
            looks.set(poly.part, part);
            const layers = part.faces[poly.face]?.layers ?? [];
            // 立牌和镂空的面只有图，没有底下的纯色
            if (layers.length === 0 || (part.kind !== 'card' && !part.faces[poly.face]?.bare)) {
                put(poly, 0, null);
            }
            layers.forEach((layer, i) => put(poly, i + 1, layer));
        }
        const {array, buffer} = this.buffers(SIZES, STRIDE);
        const batches: Batch[] = [];
        let count = 0;
        floors.forEach((groups, floor) => groups?.forEach(group => {
            batches.push({picture: group.picture, relief: group.relief, shine: group.shine, floor, from: count, count: group.count, array});
            count += group.count;
        }));
        const data = new Float32Array(count * STRIDE);
        let at = 0;
        const idOf = (map: Map<string, number>, key: string): number => {
            const known = map.get(key) ?? map.size + 1;
            map.set(key, known);
            return known;
        };
        floors.forEach((groups, floor) => groups?.forEach(({picture, relief, shine, polys: own}) => {
            for (const {poly, layer} of own) {
                const part = looks.get(poly.part) as Part;
                const cube = part.kind === 'voxel';
                const uv = layer && picture ? uvOf(layer, scene.surfs(poly.part)[poly.face], picture.width, picture.height, poly) : null;
                const bump = layer?.bump ?? (relief ? 1 : 0);
                const [face, mine] = [idOf(this.faces, `${poly.part}/${poly.face}`), idOf(this.parts, poly.part)];
                // 编号拆成四个 0 到 1 的数存进颜色：面两个、形体一个加上透明度里的高位
                const tail = [
                    ...rgb(poly.colour ?? part.faces[poly.face]?.colour ?? part.colour), (face & 255) / 255, (face >> 8) / 255, (mine & 255) / 255, 1 - ((mine >> 8) / 255),
                    cube ? 2 : layer?.repeat ? 1 : 0, !layer ? 0 : floor === 1 && (part.kind === 'card' || part.faces[poly.face]?.bare) ? 1 : 2, bump, shine ? 2 : layer?.glow ? 1 : 0
                ];
                const vertex = (i: number): void => {
                    const {p, n, u, v} = poly.v[i];
                    data.set(p, at);
                    data.set(n, at + 3);
                    data[at + 6] = uv ? uv[i][0] : cube ? u : 0;
                    data[at + 7] = uv ? uv[i][1] : cube ? v : 0;
                    data.set(tail, at + 8);
                    at += STRIDE;
                };
                for (let i = 1; i < poly.v.length - 1; i++) {
                    vertex(0);
                    vertex(i);
                    vertex(i + 1);
                }
            }
        }));
        const {gl} = this;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        return {looks: [...looks.values()].map(({id, faces, colour}) => ({id, faces, colour})), batches, array, buffer};
    }

    /** 换掉的图放掉。 */
    private forget (pictures: Map<string, Picture>): void {
        const used = new Set([...pictures.values()].map(({stamp}) => stamp));
        for (const [stamp, texture] of this.textures) {
            if (!used.has(stamp)) {
                this.gl.deleteTexture(texture);
                this.textures.delete(stamp);
            }
        }
    }

    private paint (matrix: Float32Array, mode: number, lamp?: V3 | null, cells = false): void {
        const {gl, programs: {mesh: {program, at}}} = this;
        // 要新传的图先传好：传的时候会动贴图单元
        for (const {picture, relief, shine} of this.batches) {
            for (const one of [picture, relief, shine]) {
                if (one) {
                    this.textureOf(one);
                }
            }
        }
        gl.useProgram(program);
        gl.uniformMatrix4fv(at('view'), false, matrix);
        gl.uniform1f(at('mode'), mode);
        gl.uniform1f(at('cells'), cells ? 1 : 0);
        gl.uniform3fv(at('sun'), SUN);
        gl.uniform4f(at('lamp'), ...(lamp ?? [0, 0, 0] as V3), lamp ? 1 : 0);
        ['picture', 'relief', 'shine'].forEach((name, i) => gl.uniform1i(at(name), i));
        for (const {picture, relief, shine, from, count, array} of this.batches) {
            gl.bindVertexArray(array);
            [picture, relief, shine].forEach((one, i) => {
                gl.activeTexture(gl.TEXTURE0 + i);
                gl.bindTexture(gl.TEXTURE_2D, one ? this.textureOf(one) : null);
            });
            gl.uniform1f(at('mapped'), relief ? 1 : 0);
            gl.drawArrays(gl.TRIANGLES, from, count);
        }
        gl.activeTexture(gl.TEXTURE0);
    }

    private fitIds (): void {
        const {gl, canvas: {width, height}, ids} = this;
        if (ids.size === `${width}x${height}`) {
            return;
        }
        ids.size = `${width}x${height}`;
        this.sampled(ids.texture, gl.NEAREST, gl.NEAREST, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindRenderbuffer(gl.RENDERBUFFER, ids.depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, ids.frame);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ids.texture, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, ids.depth);
    }

    draw (lens: Lens, look: Look): void {
        const {gl, canvas: {width, height}} = this;
        if (gl.isContextLost()) {
            return;
        }
        const matrix = lens.matrix();
        const accent = rgb(look.accent);
        gl.viewport(0, 0, width, height);
        gl.clearColor(0, 0, 0, 0);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.cullFace(gl.BACK);
        gl.disable(gl.BLEND);
        gl.enable(gl.CULL_FACE);
        if (!look.bare) {
            this.fitIds();
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.ids.frame);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            this.paint(matrix, 1);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        if (!look.bare && (lens.eye.pitch > 0.02 || !lens.eye.flat)) {
            gl.disable(gl.CULL_FACE);
            gl.depthMask(false);
            this.ground(lens, matrix, look, accent);
            if (lens.eye.pitch > 0.02 || (!lens.eye.flat && lens.from[2] > 0)) {
                // 影子叠在一起的地方只画一次
                gl.enable(gl.STENCIL_TEST);
                gl.stencilFunc(gl.EQUAL, 0, 255);
                gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
                this.paint(matrix, 2);
                gl.disable(gl.STENCIL_TEST);
            }
            gl.depthMask(true);
            gl.enable(gl.CULL_FACE);
        }
        this.paint(matrix, 0, look.lamp, Boolean(look.cells));
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        if (!look.bare) {
            this.edges(look, accent);
        }
    }

    private ground (lens: Lens, matrix: Float32Array, {ink, mirror, cells}: Look, accent: V3): void {
        const {gl, programs: {floor: {program, at}}} = this;
        const [x, y] = lens.eye.target;
        // 越贴近地面看得越远
        const reach = Math.max(200, lens.eye.dist * (1.7 + (3 * Math.max(0, 1 - (lens.eye.pitch / 0.3)))));
        gl.useProgram(program);
        gl.bindVertexArray(this.floor.array);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.floor.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x - reach, y - reach, 0, x + reach, y - reach, 0, x - reach, y + reach, 0, x + reach, y + reach, 0]), gl.DYNAMIC_DRAW);
        gl.uniformMatrix4fv(at('view'), false, matrix);
        gl.uniform3fv(at('ink'), rgb(ink));
        gl.uniform3fv(at('accent'), accent);
        gl.uniform2f(at('middle'), x, y);
        gl.uniform1f(at('reach'), reach);
        gl.uniform1f(at('sheet'), 0.055);
        gl.uniform1f(at('mirror'), mirror ? 1 : 0);
        gl.uniform3f(at('fine'), cells?.cell ?? 8, cells?.x ?? 0, cells?.y ?? 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    private edges ({dpr, selected = [], hot}: Look, accent: V3): void {
        const {gl, programs: {edge: {program, at}}} = this;
        const chosen = new Uint8Array(CHOSEN);
        for (const id of selected) {
            const own = this.parts.get(id);
            if (own !== undefined && own < CHOSEN) {
                chosen[own] = 255;
            }
        }
        const face = (hot && this.faces.get(hot)) || 0;
        gl.useProgram(program);
        gl.bindVertexArray(this.empty);
        gl.activeTexture(gl.TEXTURE1);
        this.sampled(this.chosen, gl.NEAREST, gl.NEAREST, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, CHOSEN, 1, 0, gl.RED, gl.UNSIGNED_BYTE, chosen);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.ids.texture);
        gl.uniform1i(at('ids'), 0);
        gl.uniform1i(at('chosen'), 1);
        gl.uniform3fv(at('accent'), accent);
        gl.uniform1f(at('dpr'), dpr);
        gl.uniform2f(at('hot'), (face & 255) / 255, (face >> 8) / 255);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    dispose (): void {
        this.canvas.removeEventListener('webglcontextlost', this.lost);
        this.canvas.removeEventListener('webglcontextrestored', this.restored);
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
}
