// 下载位图编辑器「智能识别」用的模型和运行时，放到 packages/editor/models/（不进仓库，约 150 MB）。
//
//   node scripts/fetch-models.mjs [目录]
//
// 开发时在 .env.development.local 里写 VITE_GANDI_MODELS=/models/，开发服务器会直接读这个目录；不放 public 是免得
// 每次构建都带上它。部署时把这个目录放到自己的静态站上，构建时用 VITE_GANDI_MODELS 指过去（和编辑器不同源时要开 CORS）。
// 运行时那两个脚本存成 .js：很多静态站（包括 nginx 的默认配置）不把 .mjs 当脚本发，浏览器就不肯加载。
// 换了版本要连文件名一起改，见 src/bitmap/io/smart.ts 的 FILES。
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const out = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '../models'));
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist';
const BIREFNET = 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c';
const SLIMSAM = 'https://huggingface.co/Xenova/slimsam-77-uniform/resolve/5850ab45f587c112167512ffef949107115e26a0/onnx';
const FILES = [
    ['ort.webgpu.min.js', `${ORT}/ort.webgpu.min.mjs`, '329cd956772397a1aedd668e911195d39afefb182f6fc14aafa4f08ac8d8f379'],
    ['ort-wasm-simd-threaded.asyncify.js', `${ORT}/ort-wasm-simd-threaded.asyncify.mjs`, '59cf781530e1a16df2a291d78798e3ec1152467edaec402d6f9599d85047c302'],
    ['ort-wasm-simd-threaded.asyncify.wasm', `${ORT}/ort-wasm-simd-threaded.asyncify.wasm`, 'ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec'],
    ['birefnet-lite-512.onnx', `${BIREFNET}/onnx/model_fp16.onnx`, 'eff9216bb2f9d3f023d9c2b7196845a7485739ab1f231593633e4d2344ffc516'],
    ['birefnet-lite-512.LICENSE.txt', `${BIREFNET}/LICENSE`, 'b5cd5faac84a0acb8a6bdb8aeef0919e528891be27216df84eab398d7c8bd2aa'],
    ['slimsam-encoder.onnx', `${SLIMSAM}/vision_encoder_fp16.onnx`, '11aaeb49c75e7b3f4cbf8a32c2c819406520c6b3affb4068ff474b2240c8aa38'],
    ['slimsam-decoder.onnx', `${SLIMSAM}/prompt_encoder_mask_decoder_fp16.onnx`, 'df24d49a6f1a5dc0dbbecd84ca0fff9f14c76e63b81fd35c2b92c1321b007f71']
];

const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');

fs.mkdirSync(out, {recursive: true});
for (const [name, url, sha] of FILES) {
    const file = path.join(out, name);
    if (fs.existsSync(file) && hashOf(fs.readFileSync(file)) === sha) {
        console.log(`已有  ${name}`);
        continue;
    }
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`${url} ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hashOf(bytes) !== sha) {
        throw new Error(`${name} 的校验和不对：${hashOf(bytes)}`);
    }
    fs.writeFileSync(file, bytes);
    console.log(`下好  ${name}  ${(bytes.length / 1048576).toFixed(1)} MB`);
}
console.log(`都在 ${out}`);
