import {helpers, translate} from '../core/glsl';
import {CELLS, CELL_LAMPS, LAMP_TILES, SPACE_ROWS} from '../core/Staging';

/**
 * 立体画面的摆放、取色和光照。只写这一份 GLSL，WebGPU 那边由 core/glsl 翻译。
 *
 * space 里是什么（每格 4 个数）：
 *   0 到 3  世界到画面的矩阵
 *   4  镜头在哪 x y z  高度乘几成（镜头没怎么斜时比 1 小）
 *   5  立着的图往右的方向 x y  往上时：平放占几成 立起占几成
 *   6  投影子时光从哪来 x y  0 不是在投影子 1 x y 是方向 2 x y 是灯的位置
 *   7  雾的颜色  浓度
 *   8  镜头到看着的地方多远  水面多高  水面的时间  1 是正在画倒影
 *   9 到 12  世界到太阳影子图（0 到 1）
 *   13  太阳平着在哪个方向 x y  有没有太阳影子  取几个点
 *   14  灯格的左 下 一格多大  灯影图上下颠倒是 -1
 *   15  低于多高的不画（画倒影时）  画面几个像素 宽 高  只写深度时多不透明才算
 *   28 到 31  画面到世界的矩阵
 *   20  画面上的位置在倒影图的哪里：乘多少 x y  加多少 x y
 *   16  环境光 有没有开光照  17  天光 高光  18  阳光 斜面  19  太阳方向 浮雕
 */
const source = `
vec4 projected (vec3 p) { return space[0] * p.x + space[1] * p.y + space[2] * p.z + space[3]; }

/** 平面上的一点在立体里的哪里。a: 编号 怎么摆 脚下 x y，b: 脚下多高 不透明度 倒影 离地 */
vec3 placed (vec2 world, vec4 a, vec4 b) {
    if (a.y > 0.5) { return vec3(world.x, world.y - b.w, b.x + b.w * space[4].w); }
    vec2 right = space[5].xy;
    if (space[6].z > 0.5 && a.y > -0.5) {
        // 影子就是这张纸片的投影。光和纸面不到 25 度时两张各转开一点凑够 25 度，见 Staging 的 twinned
        vec2 away = space[6].xy;
        if (space[6].z > 1.5) { away = normalize(a.zw - space[6].xy + vec2(0.001)); }
        vec2 back = vec2(-right.y, right.x);
        float s = min(abs(dot(away, back)), 1.0);
        float turn = max(0.0, 0.4226 * sqrt(1.0 - s * s) - 0.9063 * s);
        if (b.z < 0.0) {
            if (turn < 0.0001) { return vec3(a.zw, b.x); }
            back = -back;
        }
        right = right * sqrt(1.0 - turn * turn) + back * turn;
    }
    vec2 d = world - a.zw;
    return vec3(a.zw + right * d.x + vec2(-right.y, right.x) * (d.y * space[5].z), b.x + d.y * space[5].w);
}
/** 网格上的一点：跟着角色转、放大。 */
vec3 solidAt (vec3 p, vec4 place, vec4 shape, vec4 a, vec4 b) {
    if (a.y > 4.5) { return vec3(p.xy, p.z * space[4].w); }
    vec2 q = p.xy * abs(shape.x);
    float c = cos(place.z);
    float n = sin(place.z);
    return vec3(place.x + c * q.x - n * q.y, place.y + n * q.x + c * q.y, b.x + (p.z * abs(shape.x) + b.w) * space[4].w);
}
vec3 solidFacing (vec3 v, vec4 place, vec4 a) {
    if (a.y > 4.5) { return v; }
    float c = cos(place.z);
    float n = sin(place.z);
    return vec3(c * v.x - n * v.y, n * v.x + c * v.y, v.z);
}
/** 图上的法线（z 朝着看的人）在世界里朝哪。立着的图稍微仰一点，头顶的光照得到它。 */
vec3 facingOf (vec3 n, float kind) {
    if (kind > 0.5) { return n; }
    vec3 right = vec3(space[5].xy, 0.0);
    vec3 up = vec3(vec2(-right.y, right.x) * space[5].z, space[5].w);
    vec3 facing = cross(right, up);
    return normalize(right * n.x + up * n.y + facing * n.z + vec3(0.0, 0.0, 0.6 * space[5].w * n.z));
}

/**
 * 从图集取色。放大时像素边缘清楚又不闪，缩小时多取几点取平均。
 * at 是在 rect（图集上的 x y 宽 高，像素）里的位置，grain 是一个屏幕像素跨过几个图上的像素。
 */
vec4 picked (vec4 rect, float page, vec2 at, vec2 grain, float sharp) {
    vec2 low = rect.xy + min(vec2(0.5), rect.zw * 0.5);
    vec2 high = rect.xy + max(rect.zw - 0.5, rect.zw * 0.5);
    float far = max(grain.x, grain.y);
    if (far <= 1.25) {
        vec2 spot = at;
        if (sharp > 0.5) {
            vec2 edge = floor(at + 0.5);
            spot = edge + clamp((at - edge) / max(grain, vec2(0.0001)), vec2(-0.5), vec2(0.5));
        }
        return atlasAt(clamp(rect.xy + spot, low, high), page);
    }
    vec2 reach = min(grain, vec2(8.0));
    vec4 sum = vec4(0.0);
    for (int i = 0; i < 4; i++) {
        vec2 off = vec2(float(i % 2) - 0.5, float(i / 2) - 0.5) * 0.5;
        sum += atlasAt(clamp(rect.xy + at + vec2(off.x + off.y * 0.4, off.y - off.x * 0.4) * reach, low, high), page);
    }
    return sum * 0.25;
}

/** 太阳照不照得到。沿着面往外挪刚好盖过取样的范围，再多影子就离开脚了。 */
float sunlit (vec3 at, vec3 face) {
    if (space[13].z < 0.5) { return 1.0; }
    vec3 p = at + face * 0.0012 / length(vec3(space[9].x, space[10].x, space[11].x));
    float unit = length(vec3(space[9].z, space[10].z, space[11].z)); // 一个单位在深度里是多少
    vec3 q = space[9].xyz * p.x + space[10].xyz * p.y + space[11].xyz * p.z + space[12].xyz;
    if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) { return 1.0; }
    if (space[13].w < 1.5) { return sunDepth(vec3(q.xy, q.z - unit * 0.5)); }
    // 九点加权，边缘软一点，太阳慢慢移动时影子才不会一格一格地跳
    float sum = 0.0;
    for (int i = 0; i < 9; i++) {
        vec2 at = vec2(float(i % 3), float(i / 3)) - 1.0;
        sum += sunDepth(vec3(q.xy + at * 0.0007, q.z - unit * 0.5)) * (2.0 - abs(at.x)) * (2.0 - abs(at.y));
    }
    return sum / 16.0;
}
/** 灯照不照得到这一点。每盏灯六个方向各一张深度图，拼在一张大图上。 */
float lampSeen (vec3 lamp, float radius, float slot, float near, vec3 p) {
    vec3 d = p - lamp;
    vec3 a = abs(d);
    float m = a.z;
    vec2 s = d.xy;
    float side = d.z > 0.0 ? 4.0 : 5.0;
    if (a.x >= a.y && a.x >= a.z) {
        m = a.x;
        s = d.yz;
        side = d.x > 0.0 ? 0.0 : 1.0;
    } else if (a.y >= a.z) {
        m = a.y;
        s = d.xz;
        side = d.y > 0.0 ? 2.0 : 3.0;
    }
    if (m <= near + 1.0) { return 1.0; }
    s = s / m;
    s.y *= space[14].w;
    float far = radius + 40.0;
    float z = far / (far - near) - far * near / ((far - near) * (m * 0.996 - 0.4));
    vec2 cell = vec2(side + 6.0 * mod(slot, 2.0), floor(slot / 2.0));
    vec2 inside = clamp(s * 0.5 + 0.5, vec2(0.006), vec2(0.994));
    vec2 scale = vec2(12.0, ${LAMP_TILES}.0);
    if (space[13].w < 1.5) { return lampDepth(vec3((cell + inside) / scale, z)); }
    float sum = 0.0;
    for (int i = 0; i < 4; i++) {
        vec2 off = (vec2(float(i % 2), float(i / 2)) - 0.5) * 0.009;
        sum += lampDepth(vec3((cell + clamp(inside + off, vec2(0.006), vec2(0.994))) / scale, z));
    }
    return sum * 0.25;
}
/** 立着的图上的一点要朝光挪多远，才不会被自己的影子盖住。across 是离正中多远，level 是光有多平。 */
float clearing (vec2 away, float across, float level) {
    float s = min(abs(dot(away, vec2(-space[5].y, space[5].x))), 1.0);
    float turn = max(0.0, 0.4226 * sqrt(1.0 - s * s) - 0.9063 * s);
    return 6.0 + abs(across) * turn / (0.4226 * max(level, 0.3));
}
/** root：立着的图的脚下 x y z，w 是 1，又矮又宽、投影时不转的是 2；别的 w 是 0。 */
vec3 lampsAt (vec3 p, vec3 n, vec3 face, vec4 root) {
    vec2 q = floor((p.xy - space[14].xy) / space[14].z);
    vec3 sum = vec3(0.0);
    if (any(lessThan(q, vec2(0.0))) || any(greaterThanEqual(q, vec2(${CELLS}.0)))) { return sum; }
    int row = int(q.y) * ${CELLS} + int(q.x);
    float wrap = root.w > 0.5 ? 0.5 : 0.08;
    for (int k = 0; k < ${CELL_LAMPS}; k++) {
        float at = cellRow(row, k / 4)[k % 4];
        if (at < 0.0) { break; }
        vec4 where = lampRow(int(at), 0);
        vec3 d = where.xyz - p;
        float far = length(d);
        if (far >= where.w) { continue; }
        if (root.w < 0.5 && dot(face, d) < -1.0) { continue; }
        vec3 l = d / max(far, 0.001);
        float r = far / where.w;
        vec4 tint = lampRow(int(at), 1);
        vec4 aim = lampRow(int(at), 2);
        vec4 more = lampRow(int(at), 3);
        float open = (1.0 - r * r) * (1.0 - r * r) / (1.0 + tint.w * 4.0 * r * r);
        if (aim.w > -1.5) { open *= smoothstep(aim.w, more.x, dot(-l, aim.xyz)); }
        open *= 0.2 + 0.8 * max(0.0, (dot(n, l) + wrap) / (1.0 + wrap));
        if (open < 0.002) { continue; }
        if (more.y >= 0.0 && space[8].w < 0.5 && (root.w < 0.5 || distance(root.xy, where.xy) > 9.0)) {
            vec3 from = p + face * (0.4 + far * 0.012);
            if (root.w > 1.5) { from = p + l * 6.0; }
            else if (root.w > 0.5) {
                float shift = clearing(normalize(root.xy - where.xy + vec2(0.001)), dot(p.xy - root.xy, space[5].xy), length(l.xy));
                from = p + l * min(shift, far * 0.8);
            }
            open *= lampSeen(where.xyz, where.w, more.y, more.z, from);
        }
        sum += tint.rgb * open;
    }
    return sum;
}
vec3 arriving (vec3 p, vec3 n, vec3 face, vec4 root, float local) {
    vec3 sum = max(space[16].rgb + space[17].rgb * n.z * 1.2, vec3(0.0)) * (0.8 + 0.2 * max(n.z, 0.0));
    float wrap = root.w > 0.5 ? 0.5 : 0.06;
    float s = (dot(n, space[19].xyz) + wrap) / (1.0 + wrap);
    if (s > 0.0 && dot(space[18].rgb, vec3(1.0)) > 0.0) {
        float open = 0.0;
        if (root.w > 1.5) { open = sunlit(p + space[19].xyz * 6.0, vec3(0.0)); }
        else if (root.w > 0.5) { open = sunlit(p + space[19].xyz * clearing(space[13].xy, dot(p.xy - root.xy, space[5].xy), length(space[19].xy)), vec3(0.0)); }
        else { open = sunlit(p, face); }
        sum += space[18].rgb * s * open;
    }
    sum += lampsAt(p, n, face, root) * local;
    if (root.w > 0.5) { sum = sum * mix(0.76, 1.0, smoothstep(0.0, 14.0, p.z - root.z)); }
    return sum;
}
float mistAt (vec3 p) {
    float d = distance(p, space[4].xyz);
    return (1.0 - exp(-max(0.0, d - space[8].x * 1.15) / (space[8].x * 0.9))) * space[7].w;
}
/** 最后的颜色，预乘。a、b 是受光方式的前两格。 */
vec4 shaded (vec4 color, vec3 p, vec3 n, vec3 face, vec4 root, vec4 a, vec4 b) {
    if (space[16].w < 0.5) {
        // 没开光照：侧面压暗一点，看得出是立体的
        float shade = root.w > 0.5 ? 1.0 : 0.72 + 0.28 * max(n.z, 0.0) + 0.12 * abs(n.y);
        return vec4(mix(color.rgb * shade, space[7].rgb * color.a, mistAt(p)), color.a);
    }
    vec3 light = mix(vec3(1.0), arriving(p, n, face, root, a.w), a.x);
    vec3 c = color.rgb * (light + a.z);
    float specular = b.y < 0.0 ? space[17].w : b.y;
    if (specular > 0.0 && a.x > 0.0) {
        vec3 half_ = normalize(space[19].xyz + normalize(space[4].xyz - p));
        c += space[18].rgb * pow(max(dot(n, half_), 0.0), 24.0) * (1.0 - n.z) * specular * color.a * 0.5;
    }
    return vec4(mix(c, space[7].rgb * color.a, mistAt(p)), color.a);
}
/** 亮面上的反光：太阳一处，附近的灯各一处。gloss 越大越集中。 */
vec3 glints (vec3 p, vec3 n, float gloss) {
    vec3 eye = normalize(space[4].xyz - p);
    float power = 4.0 + 124.0 * gloss * gloss;
    vec3 sum = vec3(0.0);
    float s = dot(n, space[19].xyz);
    if (s > 0.0) {
        float bright = pow(max(dot(n, normalize(space[19].xyz + eye)), 0.0), power) * smoothstep(0.0, 0.1, s);
        sum += space[18].rgb * bright * sunlit(p + space[19].xyz * 2.0, n);
    }
    vec2 q = floor((p.xy - space[14].xy) / space[14].z);
    if (all(greaterThanEqual(q, vec2(0.0))) && all(lessThan(q, vec2(${CELLS}.0)))) {
        int row = int(q.y) * ${CELLS} + int(q.x);
        for (int k = 0; k < ${CELL_LAMPS}; k++) {
            float at = cellRow(row, k / 4)[k % 4];
            if (at < 0.0) { break; }
            vec4 where = lampRow(int(at), 0);
            vec3 d = where.xyz - p;
            float r = length(d) / where.w;
            if (r >= 1.0) { continue; }
            vec3 l = normalize(d);
            sum += lampRow(int(at), 1).rgb * pow(max(dot(n, normalize(l + eye)), 0.0), power) * (1.0 - r * r) * smoothstep(0.0, 0.1, dot(n, l));
        }
    }
    return sum * (0.12 + 0.88 * gloss * gloss);
}
/** 作者用 material 定了质感的。looks：粗糙 高光 受光 金属。 */
vec4 glossed (vec4 color, vec3 p, vec3 n, vec3 face, vec4 root, vec4 a, vec4 looks, vec3 emission) {
    vec3 c = color.rgb;
    if (space[16].w > 0.5) {
        float metal = clamp(looks.w, 0.0, 1.0);
        float mask = a.x * clamp(looks.z, 0.0, 1.0);
        vec3 shine = glints(p, n, 1.0 - clamp(looks.x, 0.0, 1.0)) * clamp(looks.y, 0.0, 1.0);
        vec3 bright = c * arriving(p, n, face, root, a.w) * (1.0 - 0.9 * metal) + mix(vec3(color.a), c, metal) * shine;
        c = mix(c, bright, mask) + color.rgb * a.z;
    }
    return vec4(mix(c + clamp(emission, vec3(0.0), vec3(16.0)) * color.a, space[7].rgb * color.a, mistAt(p)), color.a);
}
/** 水面：波纹推着倒影晃。color 是已经算好光的水。 */
vec4 watered (vec4 color, vec3 p, vec2 pixel, float strength) {
    float t = space[8].z;
    vec2 q = floor(p.xy * 0.5) * 2.0;
    float slow = sin(q.y * 0.32 + t * 1.5 + sin(q.x * 0.045 + t * 0.5) * 2.4);
    float wide = sin(q.y * 0.13 - t * 0.9 + q.x * 0.03);
    vec2 uv = pixel / space[15].yz;
    vec3 seen = mirrorAt(uv + vec2(slow * 0.0035 + wide * 0.0022, wide * 0.003)).rgb * 0.6 +
        mirrorAt(uv + vec2(slow * 0.006, 0.006 + slow * 0.004)).rgb * 0.4;
    vec3 c = color.rgb * (1.0 - 0.35 * strength) + seen * strength * 0.75 * color.a;
    c += space[16].rgb * smoothstep(0.93, 1.0, slow * 0.6 + wide * 0.45) * 0.4 * strength * color.a;
    return vec4(c, color.a);
}
/** 发光的贴图此刻亮几成：kind 是负的就天黑才亮。 */
float glowing (float kind) {
    float day = dot(space[16].rgb + space[18].rgb * 0.5, vec3(0.3, 0.55, 0.15));
    return kind > 0.0 ? 1.0 : 1.0 - smoothstep(0.48, 0.62, day);
}
/** 灯的光晕，uv 是 -1 到 1。 */
float haloAt (vec2 uv) {
    float d = length(uv);
    float fade = max(1.0 - d, 0.0) * max(1.0 - d, 0.0);
    return exp(-d * d * 18.0) * 0.4 + fade * fade * 0.12;
}
`;

/**
 * 作者的着色器能用的立体数据。高度换回舞台单位。
 * placeAt、depthAt 要整个画面的深度，只有整屏的效果能读别处；单个角色的读到的是自己。
 */
const heights = `
vec3 screenOf (vec3 place) {
    vec4 c = projected(vec3(place.xy, place.z * space[4].w));
    if (c.w <= 0.0) { return vec3(-9.0, -9.0, 0.0); }
    return vec3(c.x / c.w * 0.5 + 0.5, 0.5 - c.y / c.w * 0.5, distance(vec3(place.xy, place.z * space[4].w), space[4].xyz));
}
float focusDepth () { return space[8].x; }
/** 这一点在倒影图里的哪里（左上角起）：倒影是以水面为镜子画的，比水面高的积水也能这样取。 */
vec2 mirrored (vec3 place) { return screenOf(vec3(place.xy, 2.0 * space[8].y / max(space[4].w, 0.01) - place.z)).xy; }
vec3 eyePlace () { return vec3(space[4].xy, space[4].z / max(space[4].w, 0.01)); }
vec3 sunToward () { return space[19].xyz; }
vec3 sunTint () { return space[18].rgb; }
float sunAt (vec3 place) {
    if (space[13].z < 0.5) { return 1.0; }
    vec3 q = space[9].xyz * place.x + space[10].xyz * place.y + space[11].xyz * (place.z * space[4].w) + space[12].xyz;
    if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) { return 1.0; }
    return sunDepth(vec3(q.xy, q.z - 0.0012));
}
`;
const across = `
vec3 behindPixel (vec2 uv) {
    float d = deepAt(uv);
    vec4 q = space[28] * (uv.x * 2.0 - 1.0) + space[29] * (1.0 - uv.y * 2.0) + space[30] * (space[14].w > 0.0 ? d * 2.0 - 1.0 : d) + space[31];
    return q.xyz / q.w;
}
vec3 placeAt (vec2 uv) {
    vec3 p = behindPixel(uv);
    return vec3(p.xy, p.z / max(space[4].w, 0.01));
}
float depthAt (vec2 uv) { return distance(behindPixel(uv), space[4].xyz); }
`;
const itself = `
vec3 placeAt (vec2 uv) { return vec3(herePlace().xy, herePlace().z / max(space[4].w, 0.01)); }
float depthAt (vec2 uv) { return distance(herePlace(), space[4].xyz); }
`;
export const reachScreen = `${heights}${across}`;
export const reachOwn = `${heights}${itself}`;

const OUTSIDE = {
    values: {space: `vec4[${SPACE_ROWS}]`},
    functions: {atlasAt: 'vec4', lampRow: 'vec4', cellRow: 'vec4', sunDepth: 'float', lampDepth: 'float', mirrorAt: 'vec4'}
};
const VERTEX_ONLY = ['projected', 'placed', 'solidAt', 'solidFacing'];
const cut = (text, names, keep) => {
    // 一个函数从上一个 } 之后开始，到顶格的 } 为止；单行的函数自成一段
    const pieces = text.split(/\n(?=(?:\/\*\*|vec|float))/).reduce((all, piece) => {
        if (all.length > 0 && !/\(/.test(all[all.length - 1].replace(/\/\*\*[\s\S]*?\*\//, ''))) all[all.length - 1] += `\n${piece}`;
        else all.push(piece);
        return all;
    }, []);
    return pieces.filter(piece => names.some(name => new RegExp(`\\b${name} \\([^)]*\\) \\{`).test(piece)) === keep).join('\n');
};

/** 顶点着色器要的：把东西摆进立体里。 */
export const placing = cut(source, VERTEX_ONLY, true);
/** 只要世界到画面那一步。 */
export const projecting = cut(source, ['projected'], true);
/** 只要从图集取色，平面画面用。 */
export const picking = cut(source, ['picked'], true);
/** 片元着色器要的：取色和光照。 */
export const shading = cut(source, VERTEX_ONLY, false);

/**
 * 两遍虚化。整屏的几遍两个后端各有外壳，算法在这里。
 * lens[0]: 对焦的距离 虚化多强 一个像素多大 x y
 */
const blurring = `
float hazy (float far) { return clamp((abs(far - lens[0].x) / lens[0].x - 0.07) * 2.6, 0.0, 1.0) * lens[0].y; }
vec4 softened (vec2 uv) {
    vec4 sum = vec4(0.0);
    for (int i = 0; i < 4; i++) {
        vec2 at = uv + (vec2(float(i % 2), float(i / 2)) - 0.5) * lens[0].zw * 2.0;
        sum += vec4(min(sceneAt(at).rgb, vec3(9.0)), 0.0);
    }
    return vec4(sum.rgb * 0.25, hazy(deepAt(uv)));
}
vec4 spread (vec2 uv) {
    vec4 here = softAt(uv);
    float widest = clamp(0.0105 / lens[0].w, 4.0, 26.0); // 虚化后的像素是原来的一半大
    vec3 sum = here.rgb;
    float weight = 1.0;
    float most = here.a;
    for (int i = 1; i < 40; i++) {
        float r = sqrt(float(i) / 40.0) * widest;
        float turn = float(i) * 2.39996;
        vec4 other = softAt(uv + vec2(cos(turn), sin(turn)) * r * lens[0].zw * 2.0);
        float use = smoothstep(r - 2.0, r + 1.0, max(other.a, here.a * 0.9) * widest);
        sum += other.rgb * use;
        weight += use;
        most = max(most, other.a * use * 0.8);
    }
    return vec4(sum / weight, max(here.a, most * step(0.15, here.a)));
}
vec4 focused (vec2 uv) {
    vec4 clear = sceneAt(uv);
    vec4 soft = softAt(uv);
    return vec4(mix(clear.rgb, soft.rgb, smoothstep(0.06, 0.5, soft.a)), clear.a);
}
`;
export const focus = blurring;

const wgsl = (code, outside) => {
    const {code: text, entry} = translate(code.replace(/\/\*\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), 's_', new Map(), outside);
    // 外壳按原名叫
    const names = [...code.matchAll(/^(?:vec[234]|float) (\w+) \(/gm)].map(match => match[1]);
    return names.reduce((all, name) => all.split(entry(name)).join(`s_${name}`), text);
};
export const placingWGSL = wgsl(placing, OUTSIDE);
export const projectingWGSL = wgsl(projecting, OUTSIDE);
export const pickingWGSL = wgsl(picking, OUTSIDE);
export const shadingWGSL = `${helpers}\n${wgsl(shading, OUTSIDE)}`;
const reachWGSL = code => {
    const text = wgsl(code, {values: OUTSIDE.values, functions: {...OUTSIDE.functions, projected: 'vec4', deepAt: 'float', herePlace: 'vec3'}}).replace(/\bprojected\(/g, 's_projected(');
    // 作者按原名叫
    const kinds = {vec2: 'vec2f', vec3: 'vec3f', float: 'f32'};
    const aliases = [...code.matchAll(/^(vec[23]|float) (\w+) \((?:(vec\d) (\w+))?\) \{/gm)].map(([, result, name, type, arg]) =>
        `fn ${name}(${type ? `${arg}: ${kinds[type]}` : ''}) -> ${kinds[result]} { return s_${name}(${arg || ''}); }`);
    return `${text}\n${aliases.join('\n')}`;
};
export const reachScreenWGSL = reachWGSL(reachScreen);
export const reachOwnWGSL = reachWGSL(reachOwn);
export const focusWGSL = `${helpers}\n${wgsl(focus, {
    values: {lens: 'vec4[2]'}, functions: {sceneAt: 'vec4', softAt: 'vec4', deepAt: 'float'}
})}`;
