import { useEffect, useRef, useState } from "react";
import { Download, Loader2, X } from "lucide-react";
import { migrationFilename, type ProjectMigration } from "../../../shared/projectMigration";

type ExportRow = { id: string; name: string; clientName: string };

export function ProjectMigrationExport({ baseUrl, userId, projects }: { baseUrl: string; userId: string | null; projects: ExportRow[] }) {
  const [authorizedUser, setAuthorizedUser] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("filtered");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const activeUser = useRef(userId);
  activeUser.current = userId;

  useEffect(() => {
    const controller = new AbortController();
    setAuthorizedUser(null); setOpen(false);
    if (userId) void fetch(`${baseUrl}/api/migrations/projects/access?userId=${encodeURIComponent(userId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => response.ok ? response.json() as Promise<{ allowed: boolean }> : { allowed: false })
      .then((result) => { if (!controller.signal.aborted) setAuthorizedUser(result.allowed ? userId : null); })
      .catch(() => { if (!controller.signal.aborted) setAuthorizedUser(null); });
    return () => controller.abort();
  }, [baseUrl, userId]);

  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);

  const chosen = mode === "filtered" ? projects : projects.filter((project) => selected.has(project.id));
  const canExport = !!userId && authorizedUser === userId;

  async function download() {
    if (!canExport || busy || !chosen.length) return;
    const exportingUser = userId;
    const ids = chosen.map((project) => project.id);
    setBusy(true); setError("");
    try {
      const response = await fetch(`${baseUrl}/api/migrations/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: exportingUser, projectIds: ids }) });
      if (!response.ok) {
        const failure = await response.json() as { error?: string };
        throw new Error(failure.error || "Não foi possível exportar.");
      }
      const payload = await response.json() as ProjectMigration;
      if (payload.schemaVersion !== 1 || payload.source !== "central-de-projetos-mvp" || payload.tables?.projects?.length !== ids.length) throw new Error("Arquivo incompleto. Atualize a lista e tente novamente.");
      if (activeUser.current !== exportingUser) return;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = migrationFilename(new Date(payload.exportedAt));
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      setOpen(false);
      window.dispatchEvent(new CustomEvent("ramos:toast", { detail: { message: `Migração exportada: ${payload.tables.projects.length} projeto(s).` } }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha ao exportar. Tente novamente."); }
    finally { setBusy(false); }
  }

  if (!canExport) return null;
  return <>
    <button className="secondary-button migration-export-trigger" type="button" disabled={!projects.length} onClick={() => { setMode("filtered"); setSelected(new Set()); setError(""); setOpen(true); }}><Download size={17} /> Exportar migração</button>
    <dialog className="migration-export-dialog" aria-label="Exportar migração" ref={dialog} onCancel={(event) => { if (busy) event.preventDefault(); else setOpen(false); }} onClose={() => setOpen(false)}>
      <header className="modal-heading"><h2>Exportar migração</h2><button className="icon-button" type="button" title="Fechar" aria-label="Fechar exportação" disabled={busy} onClick={() => setOpen(false)}><X size={18} /></button></header>
      <fieldset disabled={busy} className="migration-export-options"><legend>Projetos para o Sisramos</legend>
        <label><input type="radio" name="migration-scope" value="filtered" checked={mode === "filtered"} onChange={() => setMode("filtered")} /> Todos os filtrados ({projects.length})</label>
        <label><input type="radio" name="migration-scope" value="selected" checked={mode === "selected"} onChange={() => setMode("selected")} /> Somente selecionados ({projects.filter((p) => selected.has(p.id)).length})</label>
      </fieldset>
      {mode === "selected" && <fieldset disabled={busy} className="migration-export-projects"><legend>Selecionar projetos</legend>
        <label><input type="checkbox" checked={projects.length > 0 && chosen.length === projects.length} onChange={(event) => setSelected(event.target.checked ? new Set(projects.map((p) => p.id)) : new Set())} /> Selecionar todos</label>
        <div>{projects.map((project) => <label key={project.id}><input type="checkbox" checked={selected.has(project.id)} onChange={(event) => setSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(project.id); else next.delete(project.id); return next; })} /><span><strong>{project.name}</strong><small>{project.clientName || "Sem cliente"}</small></span></label>)}</div>
      </fieldset>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <footer className="inline-actions"><button className="secondary-button" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button><button className="primary-button" type="button" disabled={busy || !chosen.length} onClick={() => void download()}>{busy ? <Loader2 className="spin" size={16} /> : <Download size={16} />}{busy ? "Exportando..." : `Baixar JSON (${chosen.length})`}</button></footer>
    </dialog>
  </>;
}
