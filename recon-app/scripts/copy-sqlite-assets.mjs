import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import ts from "typescript";

const source = resolve("node_modules/@sqlite.org/sqlite-wasm/dist");
const destination = resolve("public/vendor/sqlite");
const assets = ["index.mjs", "sqlite3.wasm", "sqlite3-opfs-async-proxy.js", "sqlite3-worker1.mjs"];

await mkdir(destination, { recursive: true });
await Promise.all(assets.map((asset) => copyFile(resolve(source, asset), resolve(destination, asset))));

const workerSource = await readFile(resolve("src/lib/client/conversation-sqlite.worker.ts"), "utf8");
const workerJavaScript = ts.transpile(workerSource, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 })
  .replace('from "@sqlite.org/sqlite-wasm"', 'from "./vendor/sqlite/index.mjs"');
await writeFile(resolve("public/recon-sqlite-worker.js"), workerJavaScript);
