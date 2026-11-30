import { createRequire } from "node:module";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

if (!process.argv.includes("--production-read-only")) throw new Error("Use --production-read-only para verificar explicitamente a publicacao.");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const origin = "https://central-projetos-ia-api.patrickramos1-a11y.workers.dev";
const artifacts = path.resolve("tmp/migration-verification");
await mkdir(artifacts, { recursive: true });
let browser;
try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  // Only GETs and the read-only export POST can reach production.
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const readOnly = request.method() === "GET" || (request.method() === "POST" && url.pathname === "/api/migrations/projects");
    return url.origin === origin && readOnly ? route.continue() : route.abort();
  });
  await context.addInitScript(() => { if (!localStorage.getItem("central_ia_user_id")) localStorage.setItem("central_ia_user_id", "user-patrick"); });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  const trigger = page.getByRole("button", { name: "Exportar migração", exact: true });
  await trigger.waitFor();
  await page.getByRole("button", { name: "Todos os projetos", exact: true }).click();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Exportar migração" });
  await dialog.getByLabel("Somente selecionados (0)", { exact: true }).check();
  await dialog.getByRole("checkbox").nth(1).check();
  await page.screenshot({ path: path.join(artifacts, "production-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: path.join(artifacts, "production-mobile.png") });
  const responsePromise = page.waitForResponse((response) => response.url() === `${origin}/api/migrations/projects` && response.request().method() === "POST");
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Baixar JSON (1)", exact: true }).click();
  const response = await responsePromise;
  if (!response.ok()) throw new Error(`Exportacao retornou ${response.status()}: ${(await response.json()).error}`);
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^sisramos-migracao-projetos-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(response.headers()["content-type"], "application/json; charset=utf-8");
  assert.equal(response.headers()["cache-control"], "no-store");
  // Inspect the browser's temporary download; do not copy project data into the repository.
  const payload = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.source, "central-de-projetos-mvp");
  assert.ok(!Number.isNaN(Date.parse(payload.exportedAt)));
  assert.deepEqual(Object.keys(payload.tables), ["projects"]);
  assert.equal(payload.tables.projects.length, 1);
  const project = payload.tables.projects[0];
  assert.equal(typeof project.client_name, "string");
  assert.ok(project.client_cnpj === null || /^\d+$/.test(project.client_cnpj));
  assert.ok(["planejado", "em_andamento", "concluido", "bloqueado", "arquivado"].includes(project.status));
  assert.deepEqual(project.steps.map((step) => step.step_order), [...project.steps.map((step) => step.step_order)].sort((a, b) => a - b));
  for (const step of project.steps) {
    assert.ok(["pendente", "em_andamento", "concluido", "bloqueado"].includes(step.status));
    assert.equal(typeof step.is_not_applicable, "boolean");
    assert.ok(step.document === null || Array.isArray(step.document.blocks));
    for (const key of ["checklist", "prompts", "links"]) assert.ok(Array.isArray(step[key]));
  }
  for (const key of ["references", "checklist", "contexts"]) assert.ok(Array.isArray(project.workspace[key]));
  await page.getByRole("status").filter({ hasText: "Migração exportada: 1 projeto(s)." }).waitFor();

  const allProjects = (await (await context.request.get(`${origin}/api/tables/projects?select=id`)).json()).data;
  await trigger.click();
  await dialog.getByLabel(`Todos os filtrados (${allProjects.length})`, { exact: true }).check();
  const allDownloadPromise = page.waitForEvent("download", { timeout: 90000 });
  await dialog.getByRole("button", { name: `Baixar JSON (${allProjects.length})`, exact: true }).click();
  const allDownload = await allDownloadPromise;
  const allPayload = JSON.parse(await readFile(await allDownload.path(), "utf8"));
  assert.deepEqual(allPayload.tables.projects.map((item) => item.source_id).sort(), allProjects.map((item) => item.id).sort());
  await page.getByRole("status").filter({ hasText: `Migração exportada: ${allProjects.length} projeto(s).` }).waitFor();

  const users = (await (await context.request.get(`${origin}/api/tables/app_users?select=id,name,status`)).json()).data;
  const access = [];
  for (const user of users) {
    const capability = await context.request.get(`${origin}/api/migrations/projects/access?userId=${encodeURIComponent(user.id)}`);
    const allowed = (await capability.json()).allowed;
    assert.equal(allowed, user.id === "user-patrick" && user.status === "ativo");
    access.push({ name: user.name, allowed });
    if (!allowed) {
      const denied = await context.request.post(`${origin}/api/migrations/projects`, { data: { userId: user.id, projectIds: [project.source_id] } });
      assert.equal(denied.status(), 403);
    }
  }
  const otherUser = users.find((user) => user.id !== "user-patrick" && user.status === "ativo");
  assert.ok(otherUser);
  await page.evaluate((id) => localStorage.setItem("central_ia_user_id", id), otherUser.id);
  await page.reload();
  await page.getByRole("heading", { name: "Projetos", exact: true }).waitFor();
  assert.equal(await trigger.count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: "PASS", selectedDownloadCount: 1, allFilteredDownloadCount: allPayload.tables.projects.length, filename: download.suggestedFilename(), profiles: access, desktop: true, mobile: true, dataWrites: 0 }, null, 2));
} finally {
  await browser?.close();
}
