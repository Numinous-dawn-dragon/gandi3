import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {BitmapDoc} from '../model/doc';
import {RESOLUTION, bytesOfURI, encodeWhole, encodeWholeNow, openImage, whole} from '../io/costume';
import {Workspace} from './Editor';
import {BitmapSession} from './session';
import {t} from '@/i18n';
import {Doc, NodeId, RasterNode, findNode, updateNode} from '@/paint2/model/doc';
import {compose, scaling, translation} from '@/paint2/model/geom';
import type {OnionGhost} from '@/paint2/ui/CostumeEditor';
import {toast} from '@/ui/toast';

/**
 * 改矢量造型里的一张图片、或者一个图片文件：借位图造型的整个编辑界面，改完写回那个节点。
 *
 * 图层存在图片自己的字节里（见 io/source.ts），所以嵌在 SVG 里也不丢。
 */

const SETTLE_MS = 250;

interface Host {
    doc: Doc;
    /** 换掉文档，不记撤销；整段编辑在退出时记成一步。 */
    previewDoc: (doc: Doc) => void;
}

/** 像素放回节点。画布左上角从 (0, 0) 挪走了多少记在 centre 里，扩大、裁剪之后图在造型里不动位置。 */
const place = (node: RasterNode, doc: BitmapDoc, canvas: HTMLCanvasElement, dataURI: string, base: RasterNode): RasterNode => {
    const {cell, centre} = doc;
    const unit = unitOf(base);
    const [kx, ky] = [base.width / unit.width / (doc.detail ?? 1), base.height / unit.height / (doc.detail ?? 1)];
    return {
        ...node, image: canvas, width: canvas.width, height: canvas.height, source: {dataURI}, media: undefined,
        transform: compose(base.transform, compose(translation(-centre.x * cell * kx, -centre.y * cell * ky), scaling(kx, ky)))
    };
};

/** 图片本来有多少像素；节点的宽高可能是缩过的。 */
const unitOf = ({image, width, height}: RasterNode): {width: number; height: number} => ({
    width: (image as HTMLImageElement).naturalWidth || image.width || width,
    height: (image as HTMLImageElement).naturalHeight || image.height || height
});

const bytesOf = (node: RasterNode): {bytes: Uint8Array | null; url: string} => {
    const uri = node.source?.dataURI;
    if (uri?.startsWith('data:')) {
        return {bytes: bytesOfURI(uri), url: uri};
    }
    const canvas = document.createElement('canvas');
    ({width: canvas.width, height: canvas.height} = unitOf(node));
    canvas.getContext('2d')?.drawImage(node.image, 0, 0, canvas.width, canvas.height);
    return {bytes: null, url: canvas.toDataURL('image/png')};
};

const ImageEditor: React.FC<{
    host: Host; id: NodeId;
    /** changed：这一趟改过没有。 */
    onBack?: (changed: boolean) => void;
    /** 还没放回去的改动：有就返回放好的整份文档。存盘、切走时来拿。 */
    pending: React.MutableRefObject<((put?: boolean) => Doc | null) | null>;
    /** 改 GIF 的帧时：前后帧的虚影、正在播放的那一帧。图都和画布一样大。 */
    ghosts?: OnionGhost[] | null;
    frame?: OnionGhost | null;
    /** 像素数是定死的（图片文件、GIF 的帧）：不给提高精细度。 */
    fixed?: boolean;
}> = ({host, id, onBack, pending, ghosts = null, frame = null, fixed = false}) => {
    const latest = useRef(host);
    latest.current = host;
    const [session, setSession] = useState<BitmapSession | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const start = useRef(host.doc);
    const base = useMemo(() => findNode(latest.current.doc, id) as RasterNode | null, [id]);

    useEffect(() => {
        if (!base) {
            return undefined;
        }
        let gone = false;
        const {bytes, url} = bytesOf(base);
        openImage(bytes, url).then(doc => {
            if (!gone) {
                const made = new BitmapSession(doc);
                made.fixed = fixed;
                setSession(made);
            }
        }).catch((error: Error) => !gone && setProblem(error.message));
        return () => {
            gone = true;
        };
    }, [base, fixed]);

    const put = useCallback((uri: string, canvas: HTMLCanvasElement, doc: BitmapDoc): Doc => updateNode(
        latest.current.doc, id, node => (node.kind === 'raster' && base ? place(node, doc, canvas, uri, base) : node)
    ), [id, base]);

    const saved = useRef(0);
    useEffect(() => {
        if (!session) {
            return undefined;
        }
        saved.current = session.art;
        let timer = 0;
        let turn = 0;
        const now = (write = false): Doc | null => {
            if (write) {
                session.finish();
            }
            // 一笔画到一半：等抬手。
            if (session.art === saved.current || (!write && session.gesture)) {
                return null;
            }
            turn++;
            session.settle();
            const {doc} = session.state;
            const canvas = whole(doc, session.canvas);
            const next = put(encodeWholeNow(doc, canvas), canvas, doc);
            if (write) {
                saved.current = session.art;
                latest.current.previewDoc(next);
            }
            return next;
        };
        const save = async (): Promise<void> => {
            const mine = ++turn;
            const {art} = session;
            session.settle();
            const {doc} = session.state;
            const canvas = whole(doc, session.canvas);
            const uri = await encodeWhole(doc, canvas);
            if (mine === turn) {
                saved.current = art;
                latest.current.previewDoc(put(uri, canvas, doc));
            }
        };
        const schedule = (): void => {
            if (timer || session.art === saved.current) {
                return;
            }
            timer = window.setTimeout(() => {
                timer = 0;
                if (session.gesture || session.state.modal) {
                    schedule();
                } else {
                    void save().catch((error: Error) => toast.error(t('保存失败：{message}', {message: error.message}))).then(schedule);
                }
            }, SETTLE_MS);
        };
        const off = session.onState(schedule);
        pending.current = now;
        return () => {
            off();
            turn++;
            window.clearTimeout(timer);
            if (pending.current === now) {
                pending.current = null;
            }
        };
    }, [session, put, pending]);

    const home = useMemo(() => ({where: {targetId: null, costumeId: id}, dirty: false, preview: () => undefined}), [id]);
    // 这里没有旋转中心，centre 记的是图的左上角；虚影按左上角对齐，一格一像素。
    const fit = (ghost: OnionGhost): OnionGhost => ({...ghost, rcx: 0, rcy: 0, res: RESOLUTION / (session?.state.doc.cell ?? 1)});
    return session ? <Workspace session={session} keeper={home} ghosts={ghosts?.map(fit) ?? null} frame={frame && fit(frame)} stage={null} sharpens={!fixed}
        onBack={onBack && (() => {
            const last = pending.current?.(true);
            onBack(Boolean(last) || latest.current.doc !== start.current);
        })} /> : <div className="p2 be"><div className="be-loading">{problem}</div></div>;
};

export default ImageEditor;
