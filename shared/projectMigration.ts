export type MigrationRecord = Record<string, unknown>;
export type MigrationProject = {
  source_id: string;
  name: string;
  status: string;
  notes: string | null;
  client_name: string;
  client_company: string | null;
  client_cnpj: string | null;
  responsible_name: string | null;
  responsible_email: string | null;
  project_type_name: string | null;
  project_modality_name: string | null;
  journey_template_name: string | null;
  steps: MigrationRecord[];
  workspace: MigrationRecord;
};
export type ProjectMigration = {
  schemaVersion: 1;
  exportedAt: string;
  source: "central-de-projetos-mvp";
  tables: { projects: MigrationProject[] };
};

export function migrationFilename(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `sisramos-migracao-projetos-${part("year")}-${part("month")}-${part("day")}.json`;
}

// Structured credentials and embedded binaries must never enter the portable document.
const privateKey = /^(?:password|senha|token|accessToken|refreshToken|access_token|refresh_token|apiKey|api_key|secret|authorization|auth|users|companies|empresas|blob|binary|base64|r2_key|created_by|updated_by|createdBy|updatedBy|responsibleId|responsible_user_id|userId|user_id|promptId|toolId|summaryId|sourceContextId|sourceVersion|source_client_context_id|source_version)$/i;
export function portableValue(value: unknown): unknown {
  if (typeof value === "string") {
    if (/^(?:data:|blob:)/i.test(value.trim())) return null;
    // Keep destinations, but remove credentials from signed URLs.
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        url.username = ""; url.password = "";
        for (const key of [...url.searchParams.keys()]) {
          if (/token|secret|signature|credential|authorization|api[-_]?key|^x-amz-|^x-goog-|^sig$|^password$/i.test(key)) url.searchParams.delete(key);
        }
        return url.toString();
      } catch { return value; }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(portableValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !privateKey.test(key)).map(([key, item]) => [key, portableValue(item)]));
  return value;
}

export function portableDocument(document: MigrationRecord): MigrationRecord {
  const localIds = new Map<string, string>();
  const collect = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
      if (key === "id" && typeof item === "string" && !localIds.has(item)) localIds.set(item, `local-${localIds.size + 1}`);
      collect(item);
    }
  };
  collect(document);
  // References between blocks/items remain valid, without requiring MVP UUIDs at import.
  const remap = (value: unknown): unknown => {
    if (typeof value === "string") return localIds.get(value) ?? value;
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [localIds.get(key) ?? key, remap(item)]));
    return value;
  };
  return portableValue(remap(document)) as MigrationRecord;
}
