import { getWorkerUrl, setWorkerUrl } from "maplibre-gl";
import workerSource from "virtual:tabularis-map-worker";

let workerUrl: string | null = null;
let previousWorkerUrl: string | null = null;
let workerUsers = 0;

export function acquireWorker(): () => void {
  if (!workerUrl) {
    previousWorkerUrl = getWorkerUrl();
    workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    setWorkerUrl(workerUrl);
  }
  workerUsers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    workerUsers--;
    if (workerUsers === 0 && workerUrl) {
      const ownedUrl = workerUrl;
      if (getWorkerUrl() === ownedUrl && previousWorkerUrl !== null) setWorkerUrl(previousWorkerUrl);
      URL.revokeObjectURL(ownedUrl);
      workerUrl = null;
      previousWorkerUrl = null;
    }
  };
}
