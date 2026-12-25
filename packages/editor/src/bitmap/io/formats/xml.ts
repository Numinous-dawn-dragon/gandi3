import {need} from './unpack';

/** 够读 ORA / KRA 清单的 XML 解析：worker 和 Node 里没有 DOMParser。不认 DTD 里自定义的实体，所以没有实体膨胀。 */

export interface Tag {
    /** 不带命名空间前缀。 */
    name: string;
    attrs: Map<string, string>;
    children: Tag[];
    text: string;
}

const MAX_TAGS = 200000;
const MAX_NESTED = 100;

const NAMED: Record<string, string> = {lt: '<', gt: '>', amp: '&', quot: '"', apos: '\''};

const plain = (text: string): string => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, hex, dec, name) => {
    if (name) {
        return NAMED[name.toLowerCase()];
    }
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

export const parseXml = (bytes: Uint8Array): Tag => {
    const text = new TextDecoder().decode(bytes);
    const root: Tag = {name: '', attrs: new Map(), children: [], text: ''};
    const stack = [root];
    const past = (mark: string, from: number): number => {
        const at = text.indexOf(mark, from);
        need(at >= 0);
        return at + mark.length;
    };
    let tags = 0;
    for (let at = 0; at < text.length;) {
        const top = stack[stack.length - 1];
        const open = text.indexOf('<', at);
        if (open < 0) {
            break;
        }
        top.text += plain(text.slice(at, open));
        if (text.startsWith('<!--', open)) {
            at = past('-->', open + 4);
        } else if (text.startsWith('<![CDATA[', open)) {
            at = past(']]>', open + 9);
            top.text += text.slice(open + 9, at - 3);
        } else if (text.startsWith('<?', open)) {
            at = past('?>', open);
        } else if (text.startsWith('<!', open)) {
            at = past('>', open);
            // 带内部子集的 DOCTYPE 里可以定义实体，这些软件都不写。
            need(!text.slice(open, at).includes('['));
        } else if (text.startsWith('</', open)) {
            at = past('>', open);
            need(stack.length > 1);
            stack.pop();
        } else {
            const name = /[^\s/>]+/y;
            name.lastIndex = open + 1;
            const found = name.exec(text);
            need(found && ++tags <= MAX_TAGS && stack.length <= MAX_NESTED);
            const tag: Tag = {name: found[0].slice(found[0].indexOf(':') + 1), attrs: new Map(), children: [], text: ''};
            const attr = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
            at = name.lastIndex;
            for (;;) {
                attr.lastIndex = at;
                const one = attr.exec(text);
                if (!one) {
                    break;
                }
                tag.attrs.set(one[1], plain(one[2] ?? one[3]));
                at = attr.lastIndex;
            }
            const end = /\s*(\/?)>/y;
            end.lastIndex = at;
            const close = end.exec(text);
            need(close);
            at = end.lastIndex;
            top.children.push(tag);
            if (!close[1]) {
                stack.push(tag);
            }
        }
    }
    need(stack.length === 1 && root.children.length === 1);
    return root.children[0];
};

export const quoted = (text: string): string =>
    // eslint-disable-next-line no-control-regex
    text.replace(/[\u0000-\u001f]/g, ' ').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c] as string));

/** 属性里的整数；没写、不是数时用 fallback，离谱的数当坏文件。 */
export const whole = (tag: Tag, name: string, fallback = 0): number => {
    const value = Math.round(Number(tag.attrs.get(name) ?? fallback));
    need(Number.isFinite(value) && Math.abs(value) < 1e7);
    return value;
};
