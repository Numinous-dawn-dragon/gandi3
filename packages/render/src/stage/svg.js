import {loadSvgString} from 'scratch-svg-renderer';

/**
 * Costumes written by Gandi's costume editor carry `data-p2-*` attributes on
 * their elements (gandi-gui, paint2/io/svgOut.ts).
 * @const {RegExp}
 */
const EDITOR_SVG = /\sdata-p2-/;

/**
 * Parse an SVG the costume editor wrote, without scratch-svg-renderer's
 * stroke-width normalisation.
 *
 * `loadSvgString` runs `transformStrokeWidths` on every costume: it pushes each
 * group's transform down to the leaves and bakes path transforms into the path
 * data. That is there for Scratch 2.0's stroke quirks, and for a picture that
 * never refers to its own coordinates it changes nothing visible. The editor's
 * pictures do refer to them: an effect's filter region, the clip that makes an
 * inside or outside stroke, a clipping mask are all written in the coordinates
 * of the element that uses them. Once the transform is baked out of that
 * element they point somewhere else, and a shape that had been dragged lost its
 * glow, its stroke or itself on the stage while the editor and the costume's
 * thumbnail still showed it.
 *
 * Nothing else in the normalisation applies to these files: they always have a
 * viewBox and a size, and none of the Illustrator or Scratch 2.0 fix-ups match
 * them. Images are still drawn pixelated, as loadSvgString does.
 *
 * @param {string} svgData - the SVG source.
 * @return {?SVGSVGElement} the parsed SVG, or null to use loadSvgString.
 */
const loadEditorSvg = svgData => {
    if (!EDITOR_SVG.test(svgData)) return null;
    const svgDom = new DOMParser().parseFromString(svgData, 'text/xml');
    const svgTag = svgDom.documentElement;
    if (!svgTag || svgTag.localName !== 'svg' ||
        svgDom.getElementsByTagName('parsererror').length > 0 ||
        !svgTag.getAttribute('viewBox') || !svgTag.getAttribute('width') || !svgTag.getAttribute('height')) {
        return null;
    }
    const pixelated = 'image-rendering: optimizespeed; image-rendering: pixelated;';
    for (const image of Array.from(svgTag.getElementsByTagName('image'))) {
        const style = image.getAttribute('style');
        image.setAttribute('style', style ? `${pixelated} ${style}` : pixelated);
    }
    return svgTag;
};

/** viewBox 的四个数：SVG 的数字写法，逗号和空白都能隔开。 */
const VIEWBOX_NUMBER = '[-+]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][-+]?\\d+)?';
// 只认 XML 的空白：别的空白字符（不换行空格这类）浏览器的 viewBox 解析不认，交给真解析去判
const VIEWBOX_SEP = '(?:[ \\t\\r\\n]*,[ \\t\\r\\n]*|[ \\t\\r\\n]+)';
const VIEWBOX = new RegExp(`^[ \\t\\r\\n]*(${VIEWBOX_NUMBER})${VIEWBOX_SEP}(${VIEWBOX_NUMBER})${VIEWBOX_SEP}` +
    `(${VIEWBOX_NUMBER})${VIEWBOX_SEP}(${VIEWBOX_NUMBER})[ \\t\\r\\n]*$`);
/** 根元素上的一个属性：名字 = '值' 或 "值"。 */
const ROOT_ATTRIBUTE = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 不解析整份文档，只从根元素的属性里读出 viewBox（尺寸和旋转中心只要它）。
 *
 * 打开作品时每张矢量造型都要先有尺寸（VM 建完皮肤马上读 size、算旋转中心），以前为此当场把整份 SVG
 * 交给 DOMParser 再做一遍 transformStrokeWidths：五百多张造型的作品里这一步占了打开时间的一半以上，
 * 而那时一张图都还不用画。规整不会改有 viewBox 的根元素的 viewBox（transformStrokeWidths 只动图形，
 * transformImages 只动 <image>，缺 width / height 时从 viewBox 补），所以读属性得到的和解析之后
 * `svgTag.viewBox.baseVal` 是同一组数。
 *
 * 只认最规矩的写法，别的一律返回 null、照旧当场解析：根元素前面只能有 XML 声明、处理指令和注释（有
 * DOCTYPE 就可能有实体）；根元素就是不带前缀的 <svg>；xmlns 没写或者就是 SVG 的；viewBox 是四个
 * 普通数字、宽高不为负、值里没有实体引用。
 * @param {string} svgData - SVG 源文本。
 * @returns {?{x: number, y: number, width: number, height: number}} viewBox，读不准时 null。
 */
export const peekViewBox = svgData => {
    if (typeof svgData !== 'string') return null;
    let at = 0;
    const length = svgData.length;
    if (svgData.charCodeAt(0) === 0xFEFF) at = 1;
    for (;;) {
        while (at < length && /\s/.test(svgData[at])) at++;
        if (svgData.startsWith('<?', at)) {
            const end = svgData.indexOf('?>', at + 2);
            if (end < 0) return null;
            at = end + 2;
        } else if (svgData.startsWith('<!--', at)) {
            const end = svgData.indexOf('-->', at + 4);
            if (end < 0) return null;
            at = end + 3;
        } else {
            break;
        }
    }
    if (!svgData.startsWith('<svg', at) || !/[\s/>]/.test(svgData[at + 4] || '')) return null;
    at += 4;
    let viewBox = null;
    ROOT_ATTRIBUTE.lastIndex = at;
    let match;
    while ((match = ROOT_ATTRIBUTE.exec(svgData)) !== null) {
        const name = match[1];
        const value = typeof match[2] === 'string' ? match[2] : match[3];
        if (name === 'viewBox') {
            if (viewBox !== null) return null;
            viewBox = value;
        } else if (name === 'xmlns' && value !== SVG_NS) {
            return null;
        }
        at = ROOT_ATTRIBUTE.lastIndex;
    }
    // 属性读完必须正好到根元素的结尾，否则就是没读懂的写法
    const rest = svgData.slice(at, at + 3);
    if (!/^\s*\/?>/.test(rest)) return null;
    if (viewBox === null || viewBox.indexOf('&') >= 0) return null;
    if (!VIEWBOX.test(viewBox)) return null;
    /*
     * 数值交给浏览器自己的 viewBox 解析：它按单精度逐位累加，和「先读成双精度再 fround」在最后一位上会不一样
     * （catparty 里 97.61269 就差一位），而尺寸、旋转中心要和整份解析之后读到的逐位相同。往一个空的 <svg>
     * 元素上设属性只解析这一个属性，不建文档。
     */
    const element = viewBoxElement();
    if (element === null) return null;
    element.setAttribute('viewBox', viewBox);
    const {x, y, width, height} = element.viewBox.baseVal;
    if (!(width >= 0) || !(height >= 0) || !isFinite(x) || !isFinite(y) || !isFinite(width) || !isFinite(height)) {
        return null;
    }
    return {x, y, width, height};
};

/** peekViewBox 借来解析属性值的 <svg> 元素；没有 DOM（单测）时 null。 */
let viewBoxProbe;
const viewBoxElement = () => {
    if (typeof viewBoxProbe === 'undefined') {
        viewBoxProbe = null;
        if (typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
            const element = document.createElementNS(SVG_NS, 'svg');
            if (element && element.viewBox && element.viewBox.baseVal !== undefined) viewBoxProbe = element;
        }
    }
    return viewBoxProbe;
};

/**
 * 把 SVG 源文本解析成渲染用的元素：造型编辑器写的走 loadEditorSvg，其余走 scratch-svg-renderer 的规整。
 * @param {string} svgData - SVG 源文本。
 * @returns {{svgTag: SVGSVGElement, editor: boolean}} 元素，以及是不是造型编辑器写的（只有它可能是合成造型）。
 */
export const parseSvg = svgData => {
    const editorTag = loadEditorSvg(svgData);
    if (editorTag) return {svgTag: editorTag, editor: true};
    const svgTag = loadSvgString(spaceArcFlags(svgData));
    fixArcRotations(svgTag);
    return {svgTag, editor: false};
};

/** transformStrokeWidths 写出来的一段圆弧：`A rx ry 旋转 大弧 方向 x y`。 */
const NAN_ARC_ROTATION = /A ([^ ]+) ([^ ]+) NaN /g;

/**
 * 圆弧的旋转角写回 0。
 *
 * transformStrokeWidths 把变换烘进圆弧时，正圆（rx = ry）的旋转角算出来是 0/0（`_calculateTransformedEllipse`），
 * 写成 NaN，浏览器从那一段起整条路径都不画（#741 联合国徽标的地球那几圈）。正圆转多少都一样，0 就是对的；
 * 别的圆弧算不出 NaN，不受影响。
 * @param {SVGSVGElement} svgTag - 规整过的 SVG。
 */
const fixArcRotations = svgTag => {
    for (const path of Array.from(svgTag.getElementsByTagName('path'))) {
        const d = path.getAttribute('d');
        if (d && d.indexOf('NaN') >= 0) path.setAttribute('d', d.replace(NAN_ARC_ROTATION, 'A $1 $2 0 '));
    }
};

/** 路径里的一个数：SVG 的写法（`.5`、`1e-3`、`-.2` 都算）。 */
const PATH_NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
/** 带圆弧命令的 `d` 属性。 */
const ARC_PATH_ATTRIBUTE = /(\sd\s*=\s*)(["'])([^"']*[aA][^"']*)\2/g;

/**
 * 圆弧命令里紧挨着写的两个标志位拆开：`a28.5 28.5 0 006.96-10.3` → `… 0 0 0 6.96 -10.3`。
 *
 * SVG 允许 large-arc-flag、sweep-flag 和后面的坐标不加分隔（压缩工具常这么写，联合国徽标就是，#741），
 * 浏览器认。但 loadSvgString 的 transformStrokeWidths 把变换烘进路径时按「一串数字」切，`006.96`
 * 读成一个数，整条路径错位、控制台报 Expected arc flag，舞台上图形被扯成碎片。这里先把带圆弧的路径
 * 按规范重新断一遍。读不懂的路径原样留着。
 * @param {string} d - 路径数据。
 * @returns {string} 拆开后的路径数据。
 */
const spacePathArcFlags = d => {
    let out = '';
    let command = '';
    let arg = 0;
    let at = 0;
    // 真有挤在一起的标志位才改写：别的路径一个字节都不动。
    let glued = false;
    while (at < d.length) {
        const ch = d[at];
        if (ch === ' ' || ch === ',' || ch === '\t' || ch === '\n' || ch === '\r') {
            at++;
            continue;
        }
        if (/[a-df-zA-DF-Z]/.test(ch)) {
            out += out ? ` ${ch}` : ch;
            command = ch;
            arg = 0;
            at++;
            continue;
        }
        if ((command === 'a' || command === 'A') && (arg % 7 === 3 || arg % 7 === 4)) {
            if (ch !== '0' && ch !== '1') return d;
            out += ` ${ch}`;
            arg++;
            at++;
            if (at < d.length && /[\d.+-]/.test(d[at])) glued = true;
            continue;
        }
        PATH_NUMBER.lastIndex = at;
        const number = PATH_NUMBER.exec(d);
        if (!number) return d;
        out += ` ${number[0]}`;
        arg++;
        at += number[0].length;
    }
    return glued ? out : d;
};

/**
 * @param {string} svgData - SVG 源文本。
 * @returns {string} 带圆弧的路径都拆开了标志位的源文本；没有圆弧时原样返回。
 */
const spaceArcFlags = svgData => {
    if (typeof svgData !== 'string' || !/[aA][\s,]*[\d.]/.test(svgData)) return svgData;
    return svgData.replace(ARC_PATH_ATTRIBUTE, (whole, head, quote, d) => {
        const spaced = spacePathArcFlags(d);
        return spaced === d ? whole : `${head}${quote}${spaced}${quote}`;
    });
};
