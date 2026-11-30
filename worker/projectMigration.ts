import { migrationFilename, portableDocument, portableValue, type MigrationRecord as Row, type ProjectMigration } from "../shared/projectMigration";
import { resolvePromptContent } from "../shared/stepBuilder";
import { classifyJourneyLink } from "./workspaceLinks";

type Env = { DB: D1Database; MIGRATION_EXPORT_USER_IDS?: string };
const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "access-control-allow-origin": "*" };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const text = (v: unknown) => typeof v === "string" ? v : "";
const nullable = (v: unknown) => text(v).trim() ? text(v) : null;
const bool = (v: unknown) => v === true || v === 1 || v === "1";
const records = (v: unknown): Row[] => Array.isArray(v) ? v.filter((item): item is Row => !!item && typeof item === "object" && !Array.isArray(item)) : [];
const object = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const order = (rows: Row[], key: string) => [...rows].sort((a, b) => Number(a[key] ?? 0) - Number(b[key] ?? 0));
const referenceKind = (kind: string) => kind === "directory" ? "file" : kind === "conversation" ? "link" : "support";
const parse = (v: unknown, label: string): unknown => {
  try { return JSON.parse(text(v)); } catch { throw new Error(`JSON invalido em ${label}. Exportacao cancelada para evitar perda de dados.`); }
};

async function allowed(env: Env, userId: string) {
  if (!userId || !(env.MIGRATION_EXPORT_USER_IDS ?? "").split(",").map((id) => id.trim()).includes(userId)) return false;
  const user = await env.DB.prepare("select status from app_users where id = ?").bind(userId).first<{ status: string }>();
  return user?.status === "ativo";
}

export async function handleProjectMigration(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname !== "/api/migrations/projects" && url.pathname !== "/api/migrations/projects/access") return null;
  if (url.pathname.endsWith("/access") && request.method === "GET") return reply({ allowed: await allowed(env, url.searchParams.get("userId") ?? "") });
  if (request.method !== "POST" || url.pathname.endsWith("/access")) return reply({ error: "Metodo nao permitido." }, 405);
  let body: Row;
  try {
    const raw = await request.text();
    if (raw.length > 1_000_000) return reply({ error: "Selecao muito grande." }, 413);
    body = object(JSON.parse(raw));
  } catch { return reply({ error: "Requisicao JSON invalida." }, 400); }
  if (!await allowed(env, text(body.userId))) return reply({ error: "Exportacao restrita aos perfis de gestao autorizados." }, 403);
  if (!Array.isArray(body.projectIds) || !body.projectIds.length || body.projectIds.length > 10000 || body.projectIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 128)) return reply({ error: "Selecione de 1 a 10000 projetos validos." }, 400);
  const ids = [...new Set(body.projectIds as string[])];
  try {
    const now = new Date();
    const payload = await exportProjects(env.DB, ids, url.origin, now);
    return new Response(JSON.stringify(payload, null, 2), { headers: { ...headers,
      "content-disposition": `attachment; filename="${migrationFilename(now)}"`,
      "x-project-count": String(payload.tables.projects.length),
    } });
  } catch (error) { return reply({ error: error instanceof Error ? error.message : "Falha ao exportar projetos." }, 409); }
}

export async function exportProjects(db: D1Database, ids: string[], origin: string, now = new Date()): Promise<ProjectMigration> {
  const idsJson = JSON.stringify(ids);
  const selected = "select value from json_each(?)";
  const steps = `select id from project_steps where project_id in (${selected})`;
  // Optional matching columns are absent in the current MVP. Never infer them from notes.
  const columns = await db.batch<{ name: string }>([db.prepare("pragma table_info(clients)"), db.prepare("pragma table_info(app_users)")]);
  const cnpj = columns[0].results.some((col) => col.name === "cnpj") ? "c.cnpj" : "null";
  const email = columns[1].results.some((col) => col.name === "email") ? "u.email" : "null";
  const queries = [
    `select p.id, p.name, p.status, p.notes,
      case when trim(coalesce(c.name, '')) != '' then c.name when trim(coalesce(c.company, '')) != '' then c.company else coalesce(p.company, '') end client_name,
      case when c.id is not null then c.company else p.company end client_company,
      ${cnpj} client_cnpj, coalesce(u.name, p.responsible) responsible_name, ${email} responsible_email,
      t.name project_type_name, m.name project_modality_name, j.name journey_template_name
      from projects p left join clients c on c.id = p.client_id left join app_users u on u.id = p.responsible_user_id
      left join project_types t on t.id = p.project_type_id left join project_modalities m on m.id = p.project_modality_id
      left join journey_templates j on j.id = p.journey_template_id where p.id in (${selected})`,
    `select * from project_steps where project_id in (${selected}) order by step_order, created_at, id`,
    `select * from journey_step_documents where owner_type = 'project' and step_id in (${steps}) and state in ('draft','published') order by case state when 'draft' then 0 else 1 end, version_number desc, id`,
    `select * from project_step_structures where owner_type = 'project' and project_step_id in (${steps}) and state in ('draft','published') order by case state when 'draft' then 0 else 1 end, version_number desc, id`,
    `select * from journey_step_values where owner_type = 'project' and owner_step_id in (${steps})`,
    `select * from project_step_block_values where project_step_id in (${steps})`,
    `select * from project_step_checklist_items where project_step_id in (${steps}) order by item_order, created_at, id`,
    `select p.*, l.content library_content from project_step_prompts p left join prompts l on l.id = p.prompt_id where p.project_step_id in (${steps}) order by p.prompt_order, p.created_at, p.id`,
    `select * from project_step_links where project_step_id in (${steps}) order by link_order, created_at, id`,
    `select * from project_workspaces where project_id in (${selected})`,
    `select * from project_workspace_references where project_id in (${selected}) order by sort_order, created_at, id`,
    `select * from project_workspace_checklist_items where project_id in (${selected}) order by item_order, created_at, id`,
    `select * from project_workspace_contexts where project_id in (${selected}) order by context_order, created_at, id`,
    `select f.* from journey_step_files f where f.owner_type = 'project' and f.owner_step_id in (${steps}) order by created_at, id`,
    `select * from project_step_block_files where project_step_id in (${steps}) order by created_at, id`,
    `select * from project_step_contexts where project_step_id in (${steps}) order by context_order, created_at, id`,
    `select * from project_summaries where project_id in (${selected}) order by version_number desc`,
    // Only prompts referenced by selected documents, never the whole prompt library.
    `select distinct p.id, p.content from prompts p join (
      select document_json from journey_step_documents where owner_type = 'project' and state in ('draft','published') and owner_id in (${selected})
      union all select document_json from project_step_structures where owner_type = 'project' and state in ('draft','published') and project_step_id in (select id from project_steps where project_id in (select value from json_each(?)))
    ) d join json_each(d.document_json, '$.blocks') b on p.id = json_extract(b.value, '$.config.promptId')`,
  ];
  // A single read batch gives one consistent snapshot and avoids lazy initialization writes.
  const result = await db.batch<Row>(queries.map((sql, i) => db.prepare(sql).bind(...(i === queries.length - 1 ? [idsJson, idsJson] : [idsJson]))));
  if (result.some((entry) => !entry.success)) throw new Error("Falha na leitura. Nenhum arquivo parcial foi gerado.");
  const [projects, allSteps, documents, legacyDocs, values, legacyValues, checks, prompts, links, workspaces, references, workspaceChecks, contexts, files, legacyFiles, legacyContexts, summaries, library] = result.map((entry) => entry.results ?? []);
  if (projects.length !== new Set(ids).size) throw new Error("A selecao mudou: ha projetos indisponiveis. Atualize a lista e tente novamente.");
  const libraryMap = new Map(library.map((row) => [text(row.id), text(row.content)]));
  const by = (rows: Row[], key: string, id: unknown) => rows.filter((row) => row[key] === id);
  const checklist = (rows: Row[]) => rows.map((row) => ({ label: text(row.label), done: bool(row.is_done), order: Number(row.item_order) }));
  const link = (row: Row) => ({ title: text(row.title), url: text(row.url), notes: nullable(row.notes), order: Number(row.link_order) });
  const output = new Map(projects.map((project) => {
    const projectSteps = by(allSteps, "project_id", project.id).map((step) => {
      const canonical = documents.find((doc) => doc.step_id === step.id);
      const doc = canonical ?? legacyDocs.find((item) => item.project_step_id === step.id);
      const stepValues = by(canonical ? values : legacyValues, canonical ? "owner_step_id" : "project_step_id", step.id);
      const stepFiles = by(canonical ? files : legacyFiles, canonical ? "owner_step_id" : "project_step_id", step.id);
      let document: Row | null = null;
      if (doc) {
        const parsed = object(parse(doc.document_json, `documento da etapa ${text(step.name)}`));
        if (!Array.isArray(parsed.blocks)) throw new Error(`Documento sem blocks na etapa ${text(step.name)}.`);
        if (records(parsed.blocks).length !== parsed.blocks.length) throw new Error(`Bloco invalido na etapa ${text(step.name)}. Exportacao cancelada.`);
        document = { blocks: order(records(parsed.blocks), "order").map((block) => {
          const config = { ...object(block.config) };
          if (block.type === "prompt") {
            config.contentSnapshot = resolvePromptContent(config, libraryMap.get(text(config.promptId)));
            delete config.promptId;
          }
          if (block.type === "project_summary") {
            const summary = summaries.find((s) => s.project_id === project.id && (config.summaryId ? s.id === config.summaryId : ["active", "ativo"].includes(text(s.status))));
            if (summary) config.summary = { raw_text: text(summary.raw_text), consolidated_text: text(summary.consolidated_text), version_number: Number(summary.version_number) };
          }
          const value = stepValues.find((item) => item.block_id === block.id);
          return { ...block, config,
            ...(value ? { value: parse(value.value_json, `valor de ${text(block.title)}`), completion_state: value.completion_state } : {}),
            files: stepFiles.filter((file) => file.block_id === block.id).map((file) => ({ name: text(file.name), description: nullable(file.description), url: canonical
              ? `${origin}/api/journey-files/project/${encodeURIComponent(text(step.id))}/${encodeURIComponent(text(block.id))}/${encodeURIComponent(text(file.id))}`
              : text(file.url) })),
          };
        }), completionRules: records(parsed.completionRules) };
      }
      const hasBlock = (type: string) => records(document?.blocks).some((block) => block.type === type);
      // Use the canonical category instead of merging by title: repeated titles are valid.
      const stepChecklist = hasBlock("checklist") ? [] : checklist(by(checks, "project_step_id", step.id));
      const stepPrompts = hasBlock("prompt") ? [] : by(prompts, "project_step_id", step.id).map((p) => ({ title: text(p.title), content: text(p.library_content ?? p.content), order: Number(p.prompt_order) }));
      const stepLinks = hasBlock("materials") ? [] : by(links, "project_step_id", step.id).map(link);
      for (const block of records(document?.blocks)) {
        const config = object(block.config); const value = object(block.value);
        if (block.type === "checklist") for (const item of order(records(config.items), "order")) {
          const next = { label: text(item.label), done: bool(object(value.checked)[text(item.id)] ?? item.done), order: stepChecklist.length + 1 };
          stepChecklist.push(next);
        }
        if (block.type === "prompt") {
          const next = { title: text(block.title), content: text(config.contentSnapshot), order: Number(block.order) };
          stepPrompts.push(next);
        }
        if (block.type === "materials") for (const item of [...records(config.links), ...records(value.links)]) {
          if (text(item.url) && !stepLinks.some((l) => l.url === item.url)) stepLinks.push({ title: text(item.title), url: text(item.url), notes: nullable(item.notes), order: stepLinks.length + 1 });
        }
      }
      return { source_id: text(step.id), name: text(step.name), description: nullable(step.description), step_order: Number(step.step_order),
        status: ["pendente", "em_andamento", "concluido", "bloqueado"].includes(text(step.status)) ? text(step.status) : "pendente",
        is_not_applicable: bool(step.is_not_applicable), objective: nullable(step.objective), expected_output: nullable(step.expected_output),
        execution_instructions: nullable(step.execution_instructions), notes: nullable(step.notes), document: document ? portableDocument(document) : null,
        checklist: order(stepChecklist, "order"), prompts: order(stepPrompts, "order"), links: order(stepLinks, "order"),
        contexts: by(legacyContexts, "project_step_id", step.id).map((c) => ({ title: text(c.title), content: text(c.content), order: Number(c.context_order) })),
      };
    });
    const workspace = workspaces.find((w) => w.project_id === project.id);
    const refs = by(references, "project_id", project.id).map((ref) => ({ kind: referenceKind(text(ref.kind)), title: text(ref.title), target: text(ref.target), notes: nullable(ref.notes), order: Number(ref.sort_order) }));
    // Workspace also shows links originating in steps. Include those without duplicating manual entries.
    for (const step of projectSteps) for (const item of [...step.links, ...by(links, "project_step_id", step.source_id).map(link)]) {
      if (!refs.some((ref) => ref.target === item.url)) refs.push({ kind: referenceKind(classifyJourneyLink(text(item.title), text(item.url))), title: text(item.title), target: text(item.url), notes: nullable(item.notes), order: Math.max(0, ...refs.map((ref) => ref.order)) + 1 });
    }
    return [text(project.id), { source_id: text(project.id), name: text(project.name),
      status: ["planejado", "em_andamento", "concluido", "bloqueado", "arquivado"].includes(text(project.status)) ? text(project.status) : "planejado",
      notes: nullable(project.notes), client_name: text(project.client_name), client_company: nullable(project.client_company),
      client_cnpj: text(project.client_cnpj).replace(/\D/g, "") || null, responsible_name: nullable(project.responsible_name), responsible_email: nullable(project.responsible_email),
      project_type_name: nullable(project.project_type_name), project_modality_name: nullable(project.project_modality_name), journey_template_name: nullable(project.journey_template_name),
      steps: projectSteps, workspace: { conversation_not_applicable: bool(workspace?.conversation_not_applicable), references: refs,
        checklist: checklist(by(workspaceChecks, "project_id", project.id)), contexts: by(contexts, "project_id", project.id).map((c) => ({ title: text(c.title), content: text(c.content), category: nullable(c.category), order: Number(c.context_order) })) },
    }] as const;
  }));
  return portableValue({ schemaVersion: 1, exportedAt: now.toISOString(), source: "central-de-projetos-mvp", tables: { projects: ids.map((id) => output.get(id)!) } }) as ProjectMigration;
}
