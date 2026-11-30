import { handleProjectStepRequest } from "./blockBuilder";
import { handleJourneyDomainRequest } from "./journeyDomain";
import { buildTableReadQuery } from "./tableRead";
import { handleProjectWorkspaceRequest, isProjectWorkspaceOrganized, readWorkspaceOverview } from "./projectWorkspace";
import { handleStageLibraryRequest } from "./stageLibrary";
import { applyProjectStatusTransition, closeOpenStepsOfConcludedProjects, readProjectStatus } from "./projectCompletion";
import { handleDeliveriesRequest } from "./deliveries";
import { handleProjectMigration } from "./projectMigration";

type Env = {
  DB: D1Database;
  FILES?: R2Bucket;
  ASSETS?: Fetcher;
  MIGRATION_EXPORT_USER_IDS?: string;
};

type RecordValue = string | number | boolean | null;
type DataRecord = Record<string, RecordValue | undefined>;

const tableColumns: Record<string, string[]> = {
  app_users: ["id", "name", "status", "created_at", "updated_at"],
  ai_tools: ["id", "name", "description", "logo_url", "access_url", "usage_instructions", "status", "created_at"],
  prompt_categories: ["id", "name", "description", "status", "created_at"],
  project_types: ["id", "name", "description", "status", "created_at"],
  project_modalities: ["id", "name", "description", "project_type_id", "status", "created_at", "updated_at"],
  prompts: ["id", "title", "short_description", "content", "category_id", "ai_tool_id", "project_type_id", "variables", "version", "status", "created_at"],
  journey_templates: ["id", "name", "description", "project_type_id", "project_modality_id", "context", "status", "created_at"],
  journey_steps: ["id", "journey_template_id", "name", "description", "step_order", "objective", "ai_tool_id", "expected_output", "checklist", "execution_instructions", "status", "created_at"],
  step_prompts: ["id", "journey_step_id", "prompt_id", "title", "content", "ai_tool_id", "prompt_status", "is_required", "placeholder_note", "prompt_order", "usage_notes", "created_at"],
  procedures: ["id", "title", "description", "content", "category", "project_type_id", "journey_step_id", "status", "created_at"],
  projects: ["id", "name", "company", "client_id", "responsible", "responsible_user_id", "project_type_id", "project_modality_id", "journey_template_id", "status", "notes", "completed_at", "completed_by", "completed_at_estimated", "created_at", "updated_at"],
  project_steps: ["id", "project_id", "source_journey_step_id", "name", "description", "step_order", "objective", "ai_tool_id", "expected_output", "execution_instructions", "status", "is_not_applicable", "notes", "created_at", "updated_at"],
  project_step_checklist_items: ["id", "project_step_id", "label", "is_done", "item_order", "created_at"],
  project_step_prompts: ["id", "project_step_id", "prompt_id", "title", "content", "ai_tool_id", "prompt_status", "is_required", "placeholder_note", "prompt_order", "usage_notes", "created_at"],
  project_step_links: ["id", "project_step_id", "title", "url", "notes", "link_order", "created_at"],
  project_step_phases: ["id", "project_step_id", "title", "description", "phase_order", "status", "requires_previous_phase", "prerequisite_phase_id", "completion_condition", "created_at", "updated_at"],
  project_step_contexts: ["id", "project_step_id", "phase_id", "title", "content", "context_order", "status", "created_at", "updated_at"],
  project_summaries: ["id", "project_id", "raw_text", "consolidated_text", "version_number", "status", "parse_status", "item_count", "selected_item_count", "prompt_config_json", "created_by", "created_at", "updated_at", "activated_at", "archived_at"],
  project_summary_items: ["id", "summary_id", "project_id", "parent_id", "topic_number", "title", "level", "sort_order", "original_text", "is_selected", "status", "notes", "parse_confidence", "parse_warning", "created_at", "updated_at"],
  prompt_blocks: ["id", "title", "description", "content", "category", "ai_tool_id", "project_type_id", "journey_step_id", "status", "created_at", "updated_at"],
  generated_prompts: ["id", "project_id", "summary_id", "summary_item_id", "base_prompt_id", "base_prompt_snapshot", "selected_blocks_json", "final_prompt", "notes", "ai_tool_id", "created_by", "created_at", "status", "archived_at"],
  project_step_structures: ["id", "owner_type", "project_step_id", "client_step_id", "template_step_id", "schema_version", "version_number", "revision", "state", "title", "document_json", "created_by", "created_at", "updated_at", "published_at", "archived_at"],
  project_step_block_values: ["id", "project_step_id", "structure_id", "block_id", "value_json", "completion_state", "updated_by", "created_at", "updated_at"],
  project_step_block_files: ["id", "project_step_id", "structure_id", "block_id", "item_id", "name", "content_type", "size_bytes", "version_number", "description", "approval_status", "url", "created_by", "created_at"],
  project_step_block_events: ["id", "project_step_id", "structure_id", "block_id", "event_type", "event_payload_json", "created_by", "created_at"],
  clients: ["id", "name", "company", "logo_url", "client_kind", "is_active", "responsible", "responsible_user_id", "project_type_id", "journey_template_id", "entry_month", "status", "notes", "created_at", "updated_at"],
  client_steps: ["id", "client_id", "source_journey_step_id", "name", "description", "step_order", "objective", "required_evidence_label", "status", "notes", "due_date", "completed_at", "created_at", "updated_at"],
  client_step_checklist_items: ["id", "client_step_id", "label", "is_done", "item_order", "created_at"],
  client_step_links: ["id", "client_step_id", "title", "url", "notes", "link_order", "created_at"],
};

const booleanColumns = new Set(["is_done", "is_required", "requires_previous_phase", "is_selected", "is_not_applicable", "is_active"]);

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "access-control-allow-headers": "content-type,cf-access-jwt-assertion",
};

export default {
  async fetch(request: Request, env: Env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      const url = new URL(request.url);
      const parts = url.pathname.split("/").filter(Boolean);

      const migrationResponse = await handleProjectMigration(request, env, url);
      if (migrationResponse) return migrationResponse;

      if (url.pathname === "/api/health") {
        return json({ ok: true, storage: "cloudflare-d1" });
      }

      if (url.pathname === "/api/overview" && request.method === "GET") {
        const [promptCount, summaryProjects, workspaces, clientContexts] = await Promise.all([
          env.DB.prepare("select count(*) as total from prompts").first<{ total: number }>(),
          env.DB.prepare("select distinct project_id from project_summaries where status != 'archived'").all<{ project_id: string }>(),
          readWorkspaceOverview(env.DB),
          env.DB.prepare("select client_id, count(*) as total from client_contexts where status = 'active' group by client_id").all<{ client_id: string; total: number }>(),
        ]);
        return json({ data: {
          promptCount: promptCount?.total ?? 0,
          summaryProjectIds: (summaryProjects.results ?? []).map((row) => row.project_id),
          workspaces,
          clientContextCounts: (clientContexts.results ?? []).map((row) => ({ clientId: row.client_id, count: row.total })),
        } });
      }

      if (url.pathname === "/api/maintenance/close-concluded-project-steps" && request.method === "POST") {
        return json({ data: await closeOpenStepsOfConcludedProjects(env.DB) });
      }

      const deliveriesResponse = await handleDeliveriesRequest(request, env, parts, url);
      if (deliveriesResponse) return deliveriesResponse;

      const workspaceResponse = await handleProjectWorkspaceRequest(request, env, parts);
      if (workspaceResponse) return workspaceResponse;

      const stageLibraryResponse = await handleStageLibraryRequest(request, env, parts);
      if (stageLibraryResponse) return stageLibraryResponse;

      const domainResponse = await handleJourneyDomainRequest(request, env, parts, url);
      if (domainResponse) {
        return domainResponse;
      }

      if (parts[0] === "api" && parts[1] === "project-steps" && parts[2]) {
        return handleProjectStepRequest(request, env, parts[2], parts.slice(3), url);
      }

      if (parts[0] === "api" && parts[1] === "tables") {
        return handleTableRequest(request, env, parts[2], parts[3], url);
      }

      if (parts[0] === "api" && parts[1] === "files") {
        return handleFileRequest(request, env, parts.slice(2), url);
      }

      if (url.pathname === "/api/client-logos" && request.method === "POST") {
        return handleClientLogoUpload(request, env);
      }

      if (env.ASSETS) {
        const assetResponse = await env.ASSETS.fetch(request);
        if (request.method === "GET" && assetResponse.headers.get("content-type")?.includes("text/html") && url.searchParams.get("project")) {
          return withJourneyPreview(assetResponse, env.DB, url);
        }
        return assetResponse;
      }

      return jsonError("Rota nao encontrada.", 404);
    } catch (error) {
      return jsonError(error instanceof Error ? error.message : "Erro interno.", 500);
    }
  },
};

async function withJourneyPreview(response: Response, db: D1Database, url: URL) {
  const projectId = url.searchParams.get("project")?.trim();
  if (!projectId) return response;
  const project = await db.prepare("select p.name, p.company, c.name as client_name from projects p left join clients c on c.id = p.client_id where p.id = ? limit 1").bind(projectId).first<{ name: string; company: string | null; client_name: string | null }>();
  if (!project) return response;
  const company = project.client_name || project.company || "Ramos Engenharia";
  const title = `${project.name} | ${company} | Ramos Jornadas`;
  const description = `Jornada de ${project.name} para ${company}. Acesse as etapas, materiais, contextos e entregas deste projeto.`;
  let html = await response.text();
  const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;");
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  html = html.replace(/<title>[^<]*<\/title>/i, `<title>${safeTitle}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/>/i, `<meta name="description" content="${safeDescription}" />`)
    .replace(/<meta property="og:title" content="[^"]*"\s*\/>/i, `<meta property="og:title" content="${safeTitle}" />`)
    .replace(/<meta property="og:description" content="[^"]*"\s*\/>/i, `<meta property="og:description" content="${safeDescription}" />`)
    .replace(/<meta name="twitter:title" content="[^"]*"\s*\/>/i, `<meta name="twitter:title" content="${safeTitle}" />`)
    .replace(/<meta name="twitter:description" content="[^"]*"\s*\/>/i, `<meta name="twitter:description" content="${safeDescription}" />`);
  const headers = new Headers(response.headers);
  headers.set("content-type", "text/html; charset=UTF-8");
  headers.set("cache-control", "no-store");
  return new Response(html, { status: response.status, headers });
}

async function handleTableRequest(request: Request, env: Env, tableName = "", id = "", url: URL) {
  const columns = tableColumns[tableName];

  if (!columns) {
    return jsonError("Tabela nao permitida.", 400);
  }

  if (request.method === "GET") {
    const query = buildTableReadQuery(tableName, columns, url);
    if (!query) return jsonError("Consulta invalida.", 400);
    const statement = env.DB.prepare(query.sql);
    const { results } = await (query.bindings.length ? statement.bind(...query.bindings) : statement).all();
    return json({ data: normalizeRows(results ?? []) });
  }

  if (request.method === "POST") {
    const body = await request.json();
    const rows = Array.isArray(body) ? body : [body];
    const inserted = [];
    if (tableName === "projects" && rows.some((row) => (row as DataRecord)?.status === "concluido")) {
      return jsonError("Organize a Etapa 0 antes de concluir o projeto.", 409);
    }

    for (const row of rows) {
      const normalized = normalizeRecord(row as DataRecord, columns, true);
      if (tableName === "clients" && typeof normalized.name === "string") {
        const duplicate = await findDuplicateClient(env.DB, normalized.name);
        if (duplicate) return jsonError(`Ja existe um cliente chamado ${duplicate.name}. Abra o cadastro existente.`, 409);
      }
      await insertRecord(env.DB, tableName, normalized);
      inserted.push(await getById(env.DB, tableName, String(normalized.id)));
    }

    return json({ data: normalizeRows(inserted.filter(Boolean)) });
  }

  if (request.method === "PATCH" && id) {
    const body = (await request.json()) as DataRecord;
    const normalized = normalizeRecord(body, columns, false);
    if (tableName === "clients" && typeof normalized.name === "string") {
      const duplicate = await findDuplicateClient(env.DB, normalized.name, id);
      if (duplicate) return jsonError(`Ja existe um cliente chamado ${duplicate.name}. Unifique os cadastros antes de renomear.`, 409);
    }
    if (tableName === "projects" && normalized.status === "concluido" && !(await isProjectWorkspaceOrganized(env.DB, id))) {
      return jsonError("Organize a Etapa 0 antes de concluir o projeto.", 409);
    }
    const stepClosure = tableName === "projects"
      ? await applyProjectStatusTransition(env.DB, id, normalized, await readProjectStatus(env.DB, id))
      : null;
    await updateRecord(env.DB, tableName, id, normalized);
    return json({ data: normalizeRows([await getById(env.DB, tableName, id)].filter(Boolean)), ...(stepClosure ? { stepClosure } : {}) });
  }

  if (request.method === "DELETE" && id) {
    await env.DB.prepare(`delete from ${tableName} where id = ?`).bind(id).run();
    return json({ data: [] });
  }

  return jsonError("Metodo nao permitido.", 405);
}

async function handleClientLogoUpload(request: Request, env: Env) {
  if (!env.FILES) return jsonError("R2 nao esta habilitado.", 503);
  const body = (await request.json()) as { contentBase64?: string; contentType?: string };
  const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
  const extension = extensions[body.contentType ?? ""];
  if (!extension || !body.contentBase64 || body.contentBase64.length > 4_100_000) {
    return jsonError("Envie uma imagem PNG, JPEG, WebP ou GIF de ate 3 MB.", 400);
  }
  const bytes = decodeBase64(body.contentBase64);
  if (bytes.byteLength > 3_000_000) return jsonError("A logo deve ter ate 3 MB.", 400);
  const key = `client-logos/${crypto.randomUUID()}.${extension}`;
  await env.FILES.put(key, bytes.buffer, { httpMetadata: { contentType: body.contentType } });
  return json({ data: { url: `/api/files/${encodeURIComponent(key)}` } });
}

async function handleFileRequest(request: Request, env: Env, pathParts: string[], url: URL) {
  if (!env.FILES) {
    return jsonError("R2 ainda nao esta habilitado nesta conta Cloudflare.", 503);
  }

  if (request.method === "GET" && pathParts.length === 0) {
    const prefix = url.searchParams.get("prefix") ?? "";
    const listed = await env.FILES.list({ prefix });
    return json({ data: listed.objects.map((object) => ({ key: object.key, size: object.size, uploaded: object.uploaded })) });
  }

  const key = decodeURIComponent(pathParts.join("/"));

  if (request.method === "POST" && pathParts.length === 0) {
    const body = (await request.json()) as { name?: string; contentBase64?: string; contentType?: string };
    const fileKey = `${crypto.randomUUID()}-${sanitizeFileName(body.name ?? "arquivo")}`;
    const bytes = decodeBase64(body.contentBase64 ?? "");
    await env.FILES.put(fileKey, bytes.buffer, { httpMetadata: { contentType: body.contentType ?? "application/octet-stream" } });
    return json({ data: { key: fileKey, url: `/api/files/${encodeURIComponent(fileKey)}` } });
  }

  if (request.method === "GET" && key) {
    const object = await env.FILES.get(key);

    if (!object) {
      return jsonError("Arquivo nao encontrado.", 404);
    }

    return new Response(object.body, {
      headers: {
        ...corsHeaders,
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
      },
    });
  }

  if (request.method === "DELETE" && key) {
    await env.FILES.delete(key);
    return json({ data: [] });
  }

  return jsonError("Metodo nao permitido.", 405);
}

function normalizeRecord(record: DataRecord, columns: string[], includeId: boolean) {
  const normalized: DataRecord = {};

  if (includeId) {
    normalized.id = typeof record.id === "string" && record.id ? record.id : crypto.randomUUID();
  }

  for (const [key, value] of Object.entries(record)) {
    if (!columns.includes(key) || key === "id" || value === undefined) {
      continue;
    }

    normalized[key] = booleanColumns.has(key) ? (value ? 1 : 0) : value;
  }

  return normalized;
}

function normalizeRows(rows: unknown[]) {
  return rows.map((row) => {
    const next = { ...(row as Record<string, unknown>) };

    for (const column of booleanColumns) {
      if (column in next) {
        next[column] = Boolean(next[column]);
      }
    }

    return next;
  });
}

async function insertRecord(db: D1Database, tableName: string, record: DataRecord) {
  const keys = Object.keys(record);
  const placeholders = keys.map(() => "?").join(", ");
  await db.prepare(`insert into ${tableName} (${keys.join(", ")}) values (${placeholders})`).bind(...keys.map((key) => record[key] ?? null)).run();
}

async function updateRecord(db: D1Database, tableName: string, id: string, record: DataRecord) {
  const keys = Object.keys(record);

  if (keys.length === 0) {
    return;
  }

  await db.prepare(`update ${tableName} set ${keys.map((key) => `${key} = ?`).join(", ")} where id = ?`).bind(...keys.map((key) => record[key] ?? null), id).run();
}

async function getById(db: D1Database, tableName: string, id: string) {
  return db.prepare(`select * from ${tableName} where id = ?`).bind(id).first();
}

async function findDuplicateClient(db: D1Database, name: string, excludedId = "") {
  const trimmed = name.trim();
  if (!trimmed) return null;
  return db.prepare("select id, name from clients where lower(trim(name)) = lower(trim(?)) and id != ? limit 1")
    .bind(trimmed, excludedId).first<{ id: string; name: string }>();
}

function sanitizeFileName(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "arquivo";
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      "content-type": "application/json",
    },
  });
}

function jsonError(error: string, status = 400) {
  return json({ data: null, error }, status);
}

