import {Job, work} from './heavy';

self.onmessage = (e: MessageEvent<{id: number; job: Job}>) => {
    (self as unknown as Worker).postMessage({id: e.data.id, value: work(e.data.job)});
};
