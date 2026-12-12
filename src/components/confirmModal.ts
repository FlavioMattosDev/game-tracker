import { icon } from "../utils/icons";
import { ensureDialogMount, openDialog } from "./dialog";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
}

let dialogEl: HTMLDialogElement | null = null;
let activeResolve: ((confirmed: boolean) => void) | null = null;

function getConfirmDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "confirm-dialog",
    "gv-dialog gv-dialog--sm",
    "confirm-dialog-title",
    "any",
  );
  dialogEl.innerHTML = `
    <form method="dialog" id="confirm-dialog-form">
      <div class="confirm-body">
        <div class="confirm-icon" id="confirm-dialog-icon">${icon("trash", "", 22)}</div>
        <h2 class="modal-title" id="confirm-dialog-title">Confirmar</h2>
        <p class="confirm-msg" id="confirm-dialog-msg"></p>
      </div>
      <div class="modal-footer confirm-footer">
        <button type="submit" value="cancel" class="btn-ghost" id="confirm-cancel-btn" autofocus>Cancelar</button>
        <button type="submit" value="confirm" class="btn-danger" id="confirm-ok-btn">Remover</button>
      </div>
    </form>
  `;

  dialogEl.addEventListener("close", () => {
    const confirmed = dialogEl?.returnValue === "confirm";
    if (dialogEl) dialogEl.returnValue = "";
    const resolve = activeResolve;
    activeResolve = null;
    resolve?.(confirmed);
  });

  return dialogEl;
}

export function openConfirm(options: ConfirmOptions): Promise<boolean> {
  const dlg = getConfirmDialog();
  if (activeResolve) {
    activeResolve(false);
    activeResolve = null;
  }

  const titleEl = dlg.querySelector<HTMLElement>("#confirm-dialog-title");
  const msgEl = dlg.querySelector<HTMLElement>("#confirm-dialog-msg");
  const iconEl = dlg.querySelector<HTMLElement>("#confirm-dialog-icon");
  const cancelBtn = dlg.querySelector<HTMLButtonElement>("#confirm-cancel-btn");
  const okBtn = dlg.querySelector<HTMLButtonElement>("#confirm-ok-btn");

  const isDanger = (options.tone ?? "danger") === "danger";
  if (titleEl) titleEl.textContent = options.title;
  if (msgEl) msgEl.textContent = options.message;
  if (cancelBtn) cancelBtn.textContent = options.cancelLabel ?? "Cancelar";
  if (okBtn) {
    okBtn.textContent = options.confirmLabel ?? "Confirmar";
    okBtn.className = isDanger ? "btn-danger" : "btn-primary";
  }
  if (iconEl) {
    iconEl.className = isDanger ? "confirm-icon" : "confirm-icon confirm-icon--info";
    iconEl.innerHTML = icon(isDanger ? "trash" : "info", "", 22);
  }

  return new Promise<boolean>((resolve) => {
    activeResolve = resolve;
    openDialog(dlg, "#confirm-cancel-btn");
  });
}
