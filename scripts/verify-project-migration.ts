import { mkdir } from "node:fs/promises";
import path from "node:path";
import worker from "../worker/index";
import { migrationFixture } from "./fixtures/projectMigration";

// Uses only a disposable in-memory fixture; no requests to production are allowed.
const { db, sqlite } = migrationFixture();
const dist = path.resolve("dist");
const artifactDir = path.resolve("tmp/migration-verification");
await mkdir(artifactDir, { recursive: true });
const assets = { fetch: async (request: Request) => {
  const target = path.resolve(dist, "." + new URL(request.url).pathname);
  if (!target.startsWith(dist + path.sep) && target !== dist) return new Response(null, { status: 404 });
  const file = Bun.file(target);
  return new Response(await file.exists() && target !== dist ? file : Bun.file(path.join(dist, "index.html")));
} };
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => worker.fetch(request, { DB: db, ASSETS: assets as Fetcher, MIGRATION_EXPORT_USER_IDS: "export-manager" }) });
const apiServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => worker.fetch(request, { DB: db, MIGRATION_EXPORT_USER_IDS: "export-manager" }) });
try {
  if (process.argv.includes("--preview")) {
    console.log(`Demonstracao local com dados ficticios: http://127.0.0.1:${server.port}`);
    console.log('Selecione "Gestora Teste" para verificar a exportacao. Nenhum dado de producao e utilizado.');
    await new Promise<void>((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  } else {
    const child = Bun.spawn(["node", "scripts/verify-project-migration-browser.mjs", `http://127.0.0.1:${server.port}`, artifactDir, `http://127.0.0.1:${apiServer.port}`], { stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0) throw new Error("Browser verification failed.");
  }
} finally {
  server.stop(true);
  apiServer.stop(true);
  sqlite.close();
}
