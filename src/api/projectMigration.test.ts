import { expect, test } from "bun:test";
import { exportProjects, handleProjectMigration } from "../../worker/projectMigration";
import { migrationFixture } from "../../scripts/fixtures/projectMigration";
import { migrationFilename, portableValue } from "../../shared/projectMigration";

test("exports only projects in the requested order, exact match names and nullable absent fields without writes", async () => {
  const { sqlite, db } = migrationFixture();
  try {
    const before = sqlite.query("select total_changes() changes").get();
    const payload = await exportProjects(db, ["export-p2", "export-p1", "export-p3"], "https://example.test", new Date("2026-11-30T12:00:00Z"));
    expect(Object.keys(payload)).toEqual(["schemaVersion", "exportedAt", "source", "tables"]);
    expect(Object.keys(payload.tables)).toEqual(["projects"]);
    expect(payload.tables.projects.map((p) => p.name)).toEqual(["Sem cliente", "Projeto completo", "Arquivado"]);
    expect(payload.tables.projects[0]).toMatchObject({ client_name: "", client_cnpj: null, responsible_email: null });
    const project = payload.tables.projects[1];
    expect(project).toMatchObject({ client_name: "  Açai & Ramos  ", client_company: "Comércio São João LTDA", responsible_name: "Gestora Teste", responsible_email: null, client_cnpj: null, project_type_name: "Projetos Teste", project_modality_name: "Memorial Teste", journey_template_name: "Template Teste" });
    expect(project.steps.map((step) => step.step_order)).toEqual([2, 9]);
    expect(project.steps[1]).toMatchObject({ is_not_applicable: true, status: "bloqueado", objective: "Objetivo preservado", execution_instructions: "Instruções integrais", document: null });
    expect(payload.tables.projects[0].steps[0]).toMatchObject({ document: null, checklist: [{ label: "Legado concluído", done: true, order: 2 }], links: [{ title: "Arquivo", url: "https://example.test/file.pdf", notes: null, order: 3 }] });
    expect(sqlite.query("select total_changes() changes").get()).toEqual(before);
  } finally { sqlite.close(); }
});

test("exports canonical execution, full live prompts, duplicate titles and portable block references", async () => {
  const { sqlite, db } = migrationFixture(true);
  try {
    const payload = await exportProjects(db, ["export-p1"], "https://example.test");
    const project = payload.tables.projects[0];
    expect(project).toMatchObject({ client_cnpj: "12345678000190", responsible_email: "gestora@example.test" });
    const step = project.steps[0];
    expect(step.checklist).toEqual([{ label: "Repetido", done: true, order: 1 }, { label: "Repetido", done: false, order: 2 }]);
    expect(step.prompts).toEqual([{ title: "Repetido", content: "Conteúdo atual e completo da biblioteca.", order: 3 }, { title: "Repetido", content: "Texto personalizado e diferente.", order: 4 }]);
    const blocks = (step.document as { blocks: any[] }).blocks;
    const check = blocks.find((block) => block.type === "checklist");
    expect(check.value.checked[check.config.items[0].id]).toBe(true);
    expect(check.value.checked[check.config.items[1].id]).toBe(false);
    expect(blocks.find((block) => block.type === "context").value.contexts[0].content).toBe("Contexto digitado no projeto.");
    expect(blocks[2].files[0].url).toBe("https://example.test/api/journey-files/project/export-step1/mvp-prompt-a/export-file");
    const serialized = JSON.stringify(payload);
    for (const forbidden of ["DO-NOT-EXPORT", "NEVER-EXPORT-R2-KEY", "data:image", '"promptId"', '"mvp-item-a"']) expect(serialized).not.toContain(forbidden);
    expect(project.workspace).toMatchObject({ conversation_not_applicable: true, checklist: [{ label: "Tudo pronto", done: true, order: 7 }], contexts: [{ title: "Contexto completo", content: "Texto integral do contexto.", category: "Operação", order: 5 }] });
    expect((project.workspace.references as any[]).map((r) => r.kind)).toEqual(["file", "support", "support"]);
  } finally { sqlite.close(); }
});

test("rejects missing projects and corrupt documents instead of generating a partial migration", async () => {
  const { sqlite, db } = migrationFixture();
  try {
    await expect(exportProjects(db, ["missing"], "https://example.test")).rejects.toThrow("indisponiveis");
    sqlite.exec("update journey_step_documents set document_json = '{}' where id = 'export-document'");
    await expect(exportProjects(db, ["export-p1"], "https://example.test")).rejects.toThrow("sem blocks");
    sqlite.prepare("update journey_step_documents set document_json = ? where id = 'export-document'").run(JSON.stringify({ blocks: [null] }));
    await expect(exportProjects(db, ["export-p1"], "https://example.test")).rejects.toThrow("Bloco invalido");
  } finally { sqlite.close(); }
});

test("endpoint fails closed, checks server allowlist and active profile, validates selection and downloads JSON", async () => {
  const { sqlite, db } = migrationFixture();
  const call = (body: unknown, allowed = "export-manager") => {
    const url = new URL("https://example.test/api/migrations/projects");
    return handleProjectMigration(new Request(url, { method: "POST", body: JSON.stringify(body) }), { DB: db, MIGRATION_EXPORT_USER_IDS: allowed }, url);
  };
  try {
    expect((await call({ userId: "export-manager", projectIds: ["export-p1"] }, ""))!.status).toBe(403);
    expect((await call({ userId: "export-member", projectIds: ["export-p1"] }))!.status).toBe(403);
    for (const projectIds of [[], null, [4], [""], ["a".repeat(129)]]) expect((await call({ userId: "export-manager", projectIds }))!.status).toBe(400);
    const response = (await call({ userId: "export-manager", projectIds: ["export-p1", "export-p1"] }))!;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="sisramos-migracao-projetos-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("x-project-count")).toBe("1");
    expect((await response.json() as any).tables.projects).toHaveLength(1);
    sqlite.exec("update app_users set status = 'inativo' where id = 'export-manager'");
    expect((await call({ userId: "export-manager", projectIds: ["export-p1"] }))!.status).toBe(403);
  } finally { sqlite.close(); }
});

test("flattens checklists in block order and preserves classified workspace links from both sources", async () => {
  const { sqlite, db } = migrationFixture();
  try {
    const row = sqlite.query("select document_json from journey_step_documents where id = 'export-document'").get() as { document_json: string };
    const document = JSON.parse(row.document_json);
    document.blocks.push({ id: "second-check", type: "checklist", title: "Outro checklist", order: 10, config: { items: [{ id: "second-item", label: "Ultimo item", order: 1 }] } });
    document.blocks.find((block: any) => block.type === "materials").config.links.push({ title: "Servidor", url: "R:\\Outra pasta" });
    sqlite.prepare("update journey_step_documents set document_json = ? where id = 'export-document'").run(JSON.stringify(document));
    sqlite.exec("insert into project_step_links (id,project_step_id,title,url,link_order) values ('extra-link','export-step1','Conversa','https://chatgpt.com/c/teste',1)");
    const project = (await exportProjects(db, ["export-p1"], "https://example.test")).tables.projects[0];
    expect(project.steps[0].checklist).toEqual([{ label: "Repetido", done: true, order: 1 }, { label: "Repetido", done: false, order: 2 }, { label: "Ultimo item", done: false, order: 3 }]);
    const refs = project.workspace.references as any[];
    expect(refs.map((ref) => ref.order)).toEqual([3, 4, 5, 6, 7]);
    expect(refs.find((ref) => ref.title === "Servidor").kind).toBe("file");
    expect(refs.find((ref) => ref.title === "Conversa").kind).toBe("link");
  } finally { sqlite.close(); }
});

test("filename uses Sao Paulo day; portable values omit credentials and binary data", () => {
  expect(migrationFilename(new Date("2026-12-01T01:00:00Z"))).toBe("sisramos-migracao-projetos-2026-11-30.json");
  expect(portableValue({ auth: { token: "secret" }, file: "data:text/plain;base64,YQ==", nested: { senha: "secret", description: "preservado" }, url: "https://user:pass@example.test/file?token=abc&mode=view" })).toEqual({ file: null, nested: { description: "preservado" }, url: "https://example.test/file?mode=view" });
});

test("reads legacy block documents only when canonical is absent, preferring draft over published", async () => {
  const { sqlite, db } = migrationFixture();
  try {
    sqlite.prepare("insert into project_step_structures (id,owner_type,project_step_id,state,document_json) values ('legacy-document','project','export-legacy','published',?)").run(JSON.stringify({ blocks: [{ id: "old-block", type: "long_answer", title: "Resposta", order: 1, config: {} }] }));
    sqlite.prepare("insert into project_step_block_values (id,project_step_id,structure_id,block_id,value_json) values ('old-value','export-legacy','legacy-document','old-block',?)").run(JSON.stringify({ text: "Resposta antiga preservada." }));
    sqlite.prepare("insert into journey_step_documents (id,owner_type,owner_id,step_id,state,document_json) values ('published-doc','project','export-p1','export-step1','published',?)").run(JSON.stringify({ blocks: [{ id: "published-only", title: "Não exportar esta versão" }] }));
    const payload = await exportProjects(db, ["export-p2", "export-p1"], "https://example.test");
    expect((payload.tables.projects[0].steps[0].document as any).blocks[0].value.text).toBe("Resposta antiga preservada.");
    expect(JSON.stringify(payload)).not.toContain("Não exportar esta versão");
  } finally { sqlite.close(); }
});

test("exports more than a UI page and all five project statuses without a hidden row limit", async () => {
  const { sqlite, db } = migrationFixture();
  try {
    const statuses = ["planejado", "em_andamento", "concluido", "bloqueado", "arquivado"];
    const ids = Array.from({ length: 1005 }, (_, index) => `bulk-${index}`);
    sqlite.transaction(() => ids.forEach((id, index) => sqlite.prepare("insert into projects (id,name,status) values (?,?,?)").run(id, id, statuses[index % 5])))();
    const payload = await exportProjects(db, ids, "https://example.test");
    expect(payload.tables.projects).toHaveLength(1005);
    expect(new Set(payload.tables.projects.map((project) => project.status)).size).toBe(5);
  } finally { sqlite.close(); }
});
