import { fitModel, type ModelOpts, type Soup } from "./modelFit";

self.onmessage = (e: MessageEvent<{ soup: Soup; opts: ModelOpts }>) => (self as unknown as Worker).postMessage(fitModel(e.data.soup, e.data.opts));
