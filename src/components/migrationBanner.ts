import { store } from "../state/store";
import type { BackupImportMode } from "../types/models";
import { icon } from "../utils/icons";
import { showToast } from "../utils/toast";
import { openConfirm } from "./confirmModal";

let busy = false;
let initialized = false;

function formatCounts(games: number, tags: number, lists: number): string {
  const parts: string[] = [];
  if (games > 0) parts.push(`${games} jogo${games !== 1 ? "s" : ""}`);
  if (tags > 0) parts.push(`${tags} tag${tags !== 1 ? "s" : ""}`);
  if (lists > 0) parts.push(`${lists} lista${lists !== 1 ? "s" : ""}`);
  return parts.join(", ");
}

async function runMigration(mode: BackupImportMode | "ignore"): Promise<void> {
  if (busy) return;
  if (mode === "replace") {
    const confirmed = await openConfirm({
      title: "Substituir dados da nuvem?",
      message:
        "Os dados locais deste navegador vão substituir completamente os dados atuais na nuvem.",
      confirmLabel: "Substituir na nuvem",
      cancelLabel: "Cancelar",
      tone: "danger",
    });
    if (!confirmed) return;
  }

  busy = true;
  renderMigrationBanner();
  try {
    const counts = await store.migrateLegacyData(mode);
    if (mode === "ignore") {
      showToast("Dados locais ignorados. Mantendo biblioteca da nuvem.", {
        tone: "info",
      });
    } else if (counts) {
      showToast(
        `Migração concluída! ${counts.games} jogos, ${counts.tags} tags e ${counts.lists} listas na nuvem.`,
        { tone: "success" },
      );
    }
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao migrar dados locais.",
      { tone: "error" },
    );
  } finally {
    busy = false;
    renderMigrationBanner();
  }
}

export function renderMigrationBanner(): void {
  const mount = document.getElementById("migration-banner-mount");
  if (!mount) return;

  const { legacyData, syncMode, authRequired } = store.getState();
  if (!legacyData || syncMode !== "cloud" || authRequired) {
    mount.innerHTML = "";
    return;
  }

  const summary = formatCounts(
    legacyData.games.length,
    legacyData.tags.length,
    legacyData.lists.length,
  );

  mount.innerHTML = `
    <aside class="migration-banner" aria-label="Migração de dados locais para a nuvem">
      <div class="migration-banner-info">
        <div class="migration-banner-icon">${icon("upload", "", 18)}</div>
        <div>
          <div class="migration-banner-title">Dados locais encontrados neste navegador</div>
          <p class="migration-banner-desc">
            Encontramos <strong>${summary}</strong> salvos localmente. Deseja enviar para sua conta na nuvem?
          </p>
        </div>
      </div>
      <div class="migration-banner-actions">
        <button type="button" class="btn-primary btn-sm" data-mig="merge" ${busy ? "disabled" : ""}>
          ${busy ? '<progress class="gv-spinner" aria-label="Migrando"></progress>' : icon("cloud", "", 15)}
          Mesclar na nuvem
        </button>
        <button type="button" class="btn-ghost btn-sm" data-mig="replace" ${busy ? "disabled" : ""}>
          Substituir nuvem
        </button>
        <button type="button" class="btn-ghost btn-sm" data-mig="ignore" ${busy ? "disabled" : ""}>
          Ignorar
        </button>
      </div>
    </aside>
  `;
}

export function initMigrationBanner(): void {
  if (initialized) return;
  initialized = true;

  const mount = document.getElementById("migration-banner-mount");
  mount?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-mig]",
    );
    if (!btn) return;
    const mode = btn.dataset.mig as BackupImportMode | "ignore" | undefined;
    if (mode) void runMigration(mode);
  });

  store.subscribe(() => renderMigrationBanner());
  renderMigrationBanner();
}
