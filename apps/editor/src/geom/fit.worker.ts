import { solveJob, type FitJob } from "./jobs";

self.onmessage = (e: MessageEvent<{ jobs: FitJob[]; ms: number }>) => {
  const ms = Math.max(400, Math.min(e.data.ms, 6000 / e.data.jobs.length));
  e.data.jobs.forEach((j, i) => (self as unknown as Worker).postMessage({ i, r: solveJob(j, ms) }));
};
