import LineBreaker from 'linebreak';

/** 切成一截截，每一截中间不该断开。ends 是写完这一截必须换行。 */
const chunksOf = function* (text) {
    const breaker = new LineBreaker(text);
    let from = 0;
    for (let stop = breaker.nextBreak(); stop; stop = breaker.nextBreak()) {
        yield {word: text.slice(from, stop.position).replace(/[\r\n]+$/, ''), ends: stop.required};
        from = stop.position;
    }
};

const segmenter = typeof Intl === 'object' && Intl.Segmenter ? new Intl.Segmenter(undefined, {granularity: 'grapheme'}) : null;
/** 看起来是一个字的不拆：带声调的字母、几个码点拼成的表情。 */
const lettersOf = word => (segmenter ? Array.from(segmenter.segment(word), ({segment}) => segment) : Array.from(word));

/**
 * 把文字排成几行，每行不超过 limit。放得下就接着写，放不下换行；一整行都放不下的长词一个字一个字断。
 * @param {function(string): number} widthOf 一段文字多宽。
 * @returns {Array<string>} 至少有一行。
 */
export const wrapText = (text, limit, widthOf) => {
    const lines = [];
    let open = false;
    for (const {word, ends} of chunksOf(text.normalize())) {
        if (!open) lines.push('');
        const joined = lines[lines.length - 1] + word;
        if (widthOf(joined) <= limit) {
            lines[lines.length - 1] = joined;
        } else {
            for (const piece of widthOf(word) > limit ? lettersOf(word) : [word]) {
                const last = lines[lines.length - 1];
                if (last === '' || widthOf(last + piece) <= limit) lines[lines.length - 1] = last + piece;
                else lines.push(piece);
            }
        }
        open = !ends;
    }
    // 末尾的空行不占地方
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines.length > 0 ? lines : [''];
};
