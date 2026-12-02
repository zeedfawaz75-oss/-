import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const serviceWorkerPath = new URL("../.output/public/sw.js", import.meta.url);
const buildMarker = "__BUILD_ID__";
const serviceWorker = await readFile(serviceWorkerPath, "utf8");

if (!serviceWorker.includes(buildMarker)) {
  throw new Error("Service Worker build marker is missing from .output/public/sw.js.");
}

await writeFile(serviceWorkerPath, serviceWorker.replace(buildMarker, randomUUID()), "utf8");
