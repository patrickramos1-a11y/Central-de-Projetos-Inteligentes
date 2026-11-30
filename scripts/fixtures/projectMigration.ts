import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";

export function migrationFixture(optionalMatchFields = false) {
  const sqlite = new Database(":memory:");
  for (const file of readdirSync("cloudflare/migrations").filter((file) => file.endsWith(".sql")).sort()) sqlite.exec(readFileSync(`cloudflare/migrations/${file}`, "utf8"));
  sqlite.exec(`
    insert into clients (id, name, company) values ('export-client', '  Açai & Ramos  ', 'Comércio São João LTDA');
    insert into app_users (id, name) values ('export-manager', 'Gestora Teste'), ('export-member', 'Operador Teste');
    insert into project_types (id,name) values ('export-type','Projetos Teste');
    insert into project_modalities (id,name,project_type_id) values ('export-modality','Memorial Teste','export-type');
    insert into journey_templates (id,name) values ('export-template','Template Teste');
    insert into projects (id,name,company,client_id,responsible_user_id,project_type_id,project_modality_id,journey_template_id,status,notes)
      values ('export-p1','Projeto completo','NOME ANTIGO','export-client','export-manager','export-type','export-modality','export-template','em_andamento','Texto integral com acentos: água.');
    insert into projects (id,name,status) values ('export-p2','Sem cliente','planejado'), ('export-p3','Arquivado','arquivado');
    insert into project_steps (id,project_id,name,step_order,status,is_not_applicable,objective,execution_instructions)
      values ('export-step2','export-p1','Etapa não aplicável',9,'bloqueado',1,'Objetivo preservado','Instruções integrais'),
      ('export-step1','export-p1','Etapa principal',2,'em_andamento',0,null,null),
      ('export-legacy','export-p2','Etapa legada',4,'pendente',0,null,null);
    insert into prompts (id,title,content) values ('export-prompt','Prompt integral','Conteúdo atual e completo da biblioteca.');
    insert into project_step_prompts (id,project_step_id,prompt_id,title,content,prompt_order) values ('export-old-prompt','export-step1','export-prompt','Repetido','Snapshot antigo',1);
    insert into project_step_checklist_items (id,project_step_id,label,is_done,item_order) values ('export-old-check','export-step1','Repetido',0,1), ('export-legacy-check','export-legacy','Legado concluído',1,2);
    insert into project_step_links (id,project_step_id,title,url,link_order) values ('export-link','export-legacy','Arquivo','https://example.test/file.pdf',3);
    update project_workspaces set conversation_not_applicable = 1 where project_id = 'export-p1';
    insert into project_workspace_references (id,project_id,kind,title,target,sort_order,created_at,updated_at) values
      ('export-ref1','export-p1','directory','Pasta','R:\\Projetos\\Teste',3,'2026-01-01','2026-01-01'),
      ('export-ref2','export-p1','support','Apoio','https://example.test/chat',4,'2026-01-01','2026-01-01');
    insert into project_workspace_checklist_items (id,project_id,label,is_done,item_order,created_at,updated_at) values ('export-wcheck','export-p1','Tudo pronto',1,7,'2026-01-01','2026-01-01');
    insert into project_workspace_contexts (id,project_id,title,content,category,context_order,created_at,updated_at) values ('export-context','export-p1','Contexto completo','Texto integral do contexto.','Operação',5,'2026-01-01','2026-01-01');
  `);
  const blocks = [
    { id: "mvp-text", type: "long_text", title: "Orientação", order: 1, config: { content: "Descrição completa.", token: "DO-NOT-EXPORT", image: "data:image/png;base64,AAAA" } },
    { id: "mvp-check", type: "checklist", title: "Checklist", order: 2, config: { items: [{ id: "mvp-item-a", label: "Repetido", order: 1 }, { id: "mvp-item-b", label: "Repetido", order: 2 }] } },
    { id: "mvp-prompt-a", type: "prompt", title: "Repetido", order: 3, config: { promptId: "export-prompt", contentSnapshot: "Antigo" } },
    { id: "mvp-prompt-b", type: "prompt", title: "Repetido", order: 4, config: { contentSnapshot: "Texto personalizado e diferente." } },
    { id: "mvp-materials", type: "materials", title: "Links", order: 5, config: { links: [{ title: "Modelo", url: "https://example.test/model" }] } },
    { id: "mvp-context", type: "context", title: "Contextos", order: 6, config: { contexts: [{ id: "mvp-context-fixed", title: "Fixo", content: "Texto fixo" }] } },
  ];
  sqlite.prepare("insert into journey_step_documents (id,owner_type,owner_id,step_id,state,document_json) values ('export-document','project','export-p1','export-step1','draft',?)").run(JSON.stringify({ blocks, completionRules: [] }));
  sqlite.prepare("insert into journey_step_values (id,owner_type,owner_step_id,document_id,block_id,value_json,completion_state) values ('export-value','project','export-step1','export-document','mvp-check',?,'partial')").run(JSON.stringify({ checked: { "mvp-item-a": true, "mvp-item-b": false } }));
  sqlite.prepare("insert into journey_step_values (id,owner_type,owner_step_id,document_id,block_id,value_json) values ('export-value2','project','export-step1','export-document','mvp-context',?)").run(JSON.stringify({ contexts: [{ id: "mvp-context-runtime", title: "Projeto", content: "Contexto digitado no projeto." }] }));
  sqlite.exec("insert into journey_step_files (id,owner_type,owner_step_id,document_id,block_id,r2_key,name) values ('export-file','project','export-step1','export-document','mvp-prompt-a','NEVER-EXPORT-R2-KEY','Documento.pdf')");
  if (optionalMatchFields) sqlite.exec("alter table clients add column cnpj text; alter table app_users add column email text; update clients set cnpj = '12.345.678/0001-90' where id = 'export-client'; update app_users set email = 'gestora@example.test' where id = 'export-manager'");
  const prepare = (sql: string, bindings: unknown[] = []): D1PreparedStatement => ({
    bind: (...args: unknown[]) => prepare(sql, args),
    first: async () => sqlite.prepare(sql).get(...bindings as never[]),
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...bindings as never[]) }),
    run: async () => { const info = sqlite.prepare(sql).run(...bindings as never[]); return { success: true, meta: { changes: info.changes } }; },
  }) as unknown as D1PreparedStatement;
  const db = { prepare, batch: async (statements: D1PreparedStatement[]) => {
    sqlite.exec("BEGIN");
    try { const results = []; for (const statement of statements) results.push(await statement.all()); sqlite.exec("COMMIT"); return results; }
    catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  } } as unknown as D1Database;
  return { db, sqlite };
}
