import type {Plugin} from 'vite';

// stb-vorbis 0.0.8 compiles asynchronously but then calls new WebAssembly.Instance
// on the main thread. Chrome 109 rejects this for modules larger than 4 KiB.
// Keep the compiled module for the decoder's recovery path and initialize the
// first instance asynchronously, without changing WebAssembly on the page.
export const asyncVorbis = (): Plugin => ({
    name: 'async-vorbis',
    enforce: 'pre',
    transform(source, id) {
        if (!id.replace(/\\/g, '/').endsWith('/stb-vorbis/dist/index.js')) return null;
        const init = 'A.module=await WebAssembly.compile(Q),A.exports=A.createInstance()';
        if (!source.includes(init)) throw new Error('Check stb-vorbis initialization after dependency update');
        return source.replace(init, 'const {module,instance}=await WebAssembly.instantiate(Q,a);' +
            'A.module=module,A.exports=instance.exports,A.exports._initialize?.()');
    }
});
