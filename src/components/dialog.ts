const wiredDialogs = new WeakSet<HTMLDialogElement>();
const invokerMap = new WeakMap<HTMLDialogElement, HTMLElement | null>();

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
 * Ensures light-dismiss works on Safari/browsers without native `closedby="any"`
 * and restores focus cleanly if the browser does not return it.
 */
export function wireDialog(dialog: HTMLDialogElement): HTMLDialogElement {
  if (wiredDialogs.has(dialog)) return dialog;
  wiredDialogs.add(dialog);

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
        dialog.close("");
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
