const wiredDialogs = new WeakSet<HTMLDialogElement>();
const invokerMap = new WeakMap<HTMLDialogElement, HTMLElement | null>();
const closeGuardMap = new WeakMap<
  HTMLDialogElement,
  () => boolean | Promise<boolean>
>();

function isPointerOutside(e: PointerEvent, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  );
}

/**
 * Registers an optional async/sync guard checked when the user attempts to dismiss
 * a dialog via Escape, backdrop click, or `requestCloseDialog()`.
 * Return `true` to allow closing, `false` to keep the dialog open.
 */
export function setDialogCloseGuard(
  dialog: HTMLDialogElement,
  guard: (() => boolean | Promise<boolean>) | null,
): void {
  if (guard) {
    closeGuardMap.set(dialog, guard);
  } else {
    closeGuardMap.delete(dialog);
  }
}

export async function requestCloseDialog(
  dialog: HTMLDialogElement,
  returnValue = "",
): Promise<boolean> {
  if (!dialog.open) return true;
  const guard = closeGuardMap.get(dialog);
  if (guard) {
    const ok = await guard();
    if (!ok) return false;
  }
  closeDialog(dialog, returnValue);
  return true;
}

/**
 * Ensures light-dismiss works on Safari/browsers without native `closedby="any"`,
 * honors registered close guards on Escape/backdrop dismiss,
 * and restores focus cleanly if the browser does not return it.
 */
export function wireDialog(dialog: HTMLDialogElement): HTMLDialogElement {
  if (wiredDialogs.has(dialog)) return dialog;
  wiredDialogs.add(dialog);

  // Intercept native cancel (Escape or native closedby="any" backdrop dismiss)
  dialog.addEventListener("cancel", (e) => {
    const guard = closeGuardMap.get(dialog);
    if (!guard) return;
    e.preventDefault();
    void Promise.resolve(guard()).then((ok) => {
      if (ok && dialog.open) {
        dialog.close("");
      }
    });
  });

  const supportsClosedBy = "closedBy" in HTMLDialogElement.prototype;
  if (!supportsClosedBy) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      if (dialog.getAttribute("closedby") !== "any") {
        pressedOutside = false;
        return;
      }
      pressedOutside = isPointerOutside(e, dialog);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (
        dialog.getAttribute("closedby") === "any" &&
        pressedOutside &&
        isPointerOutside(e, dialog)
      ) {
        pressedOutside = false;
        void requestCloseDialog(dialog, "");
      }
    });
  }

  dialog.addEventListener("close", () => {
    const invoker = invokerMap.get(dialog);
    invokerMap.delete(dialog);
    // Only manually restore focus if focus fell back to document.body
    if (
      invoker &&
      invoker.isConnected &&
      (document.activeElement === document.body || !document.activeElement)
    ) {
      invoker.focus();
    }
  });

  return dialog;
}

export function openDialog(
  dialog: HTMLDialogElement,
  focusSelector?: string,
): void {
  wireDialog(dialog);
  if (dialog.open) return;

  const active = document.activeElement;
  invokerMap.set(
    dialog,
    active instanceof HTMLElement && active !== document.body ? active : null,
  );

  dialog.returnValue = "";
  dialog.showModal();

  if (focusSelector) {
    const target = dialog.querySelector<HTMLElement>(focusSelector);
    if (target) {
      requestAnimationFrame(() => target.focus());
    }
  }
}

export function closeDialog(dialog: HTMLDialogElement, returnValue = ""): void {
  if (!dialog.open) return;
  dialog.close(returnValue);
}

export function ensureDialogMount(
  id: string,
  className: string,
  ariaLabelledBy?: string,
  closedBy: "any" | "closerequest" | "none" = "any",
): HTMLDialogElement {
  let el = document.getElementById(id) as HTMLDialogElement | null;
  if (!el) {
    el = document.createElement("dialog");
    el.id = id;
    const host = document.getElementById("dialog-mounts") || document.body;
    host.appendChild(el);
  }
  el.className = className;
  el.setAttribute("closedby", closedBy);
  if (ariaLabelledBy) {
    el.setAttribute("aria-labelledby", ariaLabelledBy);
  }
  return wireDialog(el);
}
