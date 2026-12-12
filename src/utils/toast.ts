import { icon, type IconName } from "./icons";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export type ToastDismissReason = "timeout" | "close" | "action" | "manual" | "overflow";

export interface ToastOptions {
  tone?: ToastTone;
  duration?: number;
  action?: ToastAction;
  onPause?: () => void;
  onResume?: (remainingMs: number) => void;
  onDismiss?: (reason: ToastDismissReason) => void;
}

const TONE_ICONS: Record<ToastTone, IconName> = {
  info: "info",
  success: "check-circle",
  warning: "alert",
  error: "alert",
};

let stackEl: HTMLElement | null = null;
let liveRegionEl: HTMLElement | null = null;

function ensureToastContainers(): { stack: HTMLElement; live: HTMLElement } {
  if (!stackEl) {
    stackEl = document.getElementById("toast-stack");
    if (!stackEl) {
      stackEl = document.createElement("div");
      stackEl.id = "toast-stack";
      stackEl.className = "gv-toast-stack";
      stackEl.setAttribute("popover", "manual");
      stackEl.setAttribute("role", "region");
      stackEl.setAttribute("aria-label", "Notificações");
      document.body.appendChild(stackEl);
    }
  }
  if (!liveRegionEl) {
    liveRegionEl = document.getElementById("toast-live-region");
    if (!liveRegionEl) {
      liveRegionEl = document.createElement("div");
      liveRegionEl.id = "toast-live-region";
      liveRegionEl.className = "sr-only";
      liveRegionEl.setAttribute("role", "status");
      liveRegionEl.setAttribute("aria-live", "polite");
      liveRegionEl.setAttribute("aria-atomic", "true");
      document.body.appendChild(liveRegionEl);
    }
  }
  return { stack: stackEl, live: liveRegionEl };
}

function showStackPopover(stack: HTMLElement): void {
  try {
    if (typeof stack.showPopover === "function") {
      if (!stack.matches(":popover-open")) {
        stack.showPopover();
      }
    } else {
      stack.classList.add(":popover-open");
    }
  } catch {
    stack.classList.add(":popover-open");
  }
}

function hideStackPopoverIfEmpty(stack: HTMLElement): void {
  if (stack.childElementCount > 0) return;
  try {
    if (typeof stack.hidePopover === "function" && stack.matches(":popover-open")) {
      stack.hidePopover();
    }
  } catch {
    /* ignore */
  }
  stack.classList.remove(":popover-open");
}

function announce(text: string): void {
  const { live } = ensureToastContainers();
  const navWithNotify = document as Document & {
    ariaNotify?: (msg: string, opts?: { priority?: string }) => void;
  };
  if (typeof navWithNotify.ariaNotify === "function") {
    try {
      navWithNotify.ariaNotify(text);
      return;
    } catch {
      /* fallback to live region */
    }
  }
  live.textContent = "";
  requestAnimationFrame(() => {
    live.textContent = text;
  });
}

export function showToast(message: string, options: ToastOptions = {}): () => void {
  const { stack } = ensureToastContainers();
  const tone: ToastTone = options.tone ?? "info";
  const duration = options.duration ?? (options.action ? 5500 : 3400);

  const toast = document.createElement("div");
  toast.className = "gv-toast";
  toast.dataset.tone = tone;

  const iconWrap = document.createElement("span");
  iconWrap.className = "gv-toast-icon";
  iconWrap.innerHTML = icon(TONE_ICONS[tone], "", 17);

  const msgEl = document.createElement("span");
  msgEl.className = "gv-toast-msg";
  msgEl.textContent = message;

  toast.append(iconWrap, msgEl);

  let timer: number | undefined;
  let remaining = duration;
  let startedAt = Date.now();
  let dismissed = false;

  const dismiss = (reason: ToastDismissReason = "manual", restoreFocus = false) => {
    if (dismissed) return;
    dismissed = true;
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    const nextSibling = toast.nextElementSibling as HTMLElement | null;
    const prevSibling = toast.previousElementSibling as HTMLElement | null;
    toast.remove();
    hideStackPopoverIfEmpty(stack);
    if (restoreFocus) {
      const nextBtn = (nextSibling ?? prevSibling)?.querySelector<HTMLButtonElement>(
        "button",
      );
      nextBtn?.focus();
    }
    options.onDismiss?.(reason);
  };

  (toast as HTMLElement & { __gvDismiss?: (r: ToastDismissReason) => void }).__gvDismiss =
    (r) => dismiss(r, false);

  if (options.action) {
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "gv-toast-action";
    actionBtn.textContent = options.action.label;
    actionBtn.addEventListener("click", async () => {
      dismiss("action", false);
      await options.action?.onClick();
    });
    toast.appendChild(actionBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "gv-toast-close";
  closeBtn.setAttribute("aria-label", "Fechar notificação");
  closeBtn.innerHTML = icon("close", "", 15);
  closeBtn.addEventListener("click", () => dismiss("close", true));
  toast.appendChild(closeBtn);

  const startTimer = (isResume = false) => {
    if (dismissed || remaining <= 0 || timer !== undefined) return;
    startedAt = Date.now();
    timer = window.setTimeout(() => dismiss("timeout", false), remaining);
    if (isResume) {
      options.onResume?.(remaining);
    }
  };

  const pauseTimer = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(800, remaining - (Date.now() - startedAt));
      options.onPause?.();
    }
  };

  toast.addEventListener("mouseenter", pauseTimer);
  toast.addEventListener("mouseleave", () => startTimer(true));
  toast.addEventListener("focusin", pauseTimer);
  toast.addEventListener("focusout", () => {
    if (!toast.contains(document.activeElement)) startTimer(true);
  });

  // Cap stack at 4 simultaneous toasts, properly cleaning up evicted timers
  while (stack.childElementCount >= 4) {
    const oldest = stack.firstElementChild as
      | (HTMLElement & { __gvDismiss?: (r: ToastDismissReason) => void })
      | null;
    if (oldest?.__gvDismiss) {
      oldest.__gvDismiss("overflow");
    } else {
      oldest?.remove();
    }
  }

  stack.appendChild(toast);
  showStackPopover(stack);
  startTimer(false);

  const announcement = options.action
    ? `${message}. Ação disponível.`
    : message;
  announce(announcement);

  return () => dismiss("manual", false);
}
