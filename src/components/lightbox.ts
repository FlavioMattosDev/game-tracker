import { icon } from "../utils/icons";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

let dialogEl: HTMLDialogElement | null = null;
let images: string[] = [];
let currentIndex = 0;

function renderImage(): void {
  if (!dialogEl || !images.length) return;
  const img = dialogEl.querySelector<HTMLImageElement>("#lb-img");
  const prevBtn = dialogEl.querySelector<HTMLButtonElement>("#lb-prev");
  const nextBtn = dialogEl.querySelector<HTMLButtonElement>("#lb-next");
  const counter = dialogEl.querySelector<HTMLElement>("#lb-counter");

  if (img) {
    img.src = images[currentIndex];
    img.alt = `Captura de tela ${currentIndex + 1} de ${images.length}`;
  }
  const hasMultiple = images.length > 1;
  if (prevBtn) prevBtn.hidden = !hasMultiple;
  if (nextBtn) nextBtn.hidden = !hasMultiple;
  if (counter) {
    counter.hidden = !hasMultiple;
    counter.textContent = `${currentIndex + 1} / ${images.length}`;
  }
}

function step(delta: number): void {
  if (images.length <= 1) return;
  currentIndex = (currentIndex + delta + images.length) % images.length;
  renderImage();
}

function getLightbox(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "lightbox-dialog",
    "gv-dialog gv-dialog--lightbox",
    undefined,
    "any",
  );
  dialogEl.setAttribute("aria-label", "Visualizador de captura de tela");
  dialogEl.innerHTML = `
    <div class="lightbox-frame" id="lb-frame">
      <button type="button" class="lightbox-nav" id="lb-prev" aria-label="Captura anterior">
        ${icon("chevron-left", "", 20)}
      </button>
      <img class="lightbox-img" id="lb-img" src="" alt="" />
      <button type="button" class="lightbox-nav" id="lb-next" aria-label="Próxima captura">
        ${icon("chevron-right", "", 20)}
      </button>
      <button type="button" class="lightbox-close" id="lb-close" aria-label="Fechar visualizador">
        ${icon("close", "", 20)}
      </button>
      <div class="lightbox-counter" id="lb-counter" aria-live="polite" hidden></div>
    </div>
  `;

  dialogEl.querySelector("#lb-close")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });
  dialogEl.querySelector("#lb-prev")?.addEventListener("click", () => step(-1));
  dialogEl.querySelector("#lb-next")?.addEventListener("click", () => step(1));

  dialogEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      step(1);
    }
  });

  // Touch swipe navigation (left = next, right = prev)
  const frame = dialogEl.querySelector<HTMLElement>("#lb-frame");
  let touchStartX: number | null = null;
  let touchStartY: number | null = null;

  frame?.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true },
  );

  frame?.addEventListener(
    "touchend",
    (e) => {
      if (touchStartX === null || touchStartY === null || !e.changedTouches.length) {
        return;
      }
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;

      // Require clear horizontal swipe >= 44px and dominant X axis
      if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        step(dx < 0 ? 1 : -1);
      }
    },
    { passive: true },
  );

  dialogEl.addEventListener("close", () => {
    const img = dialogEl?.querySelector<HTMLImageElement>("#lb-img");
    if (img) img.removeAttribute("src");
  });

  return dialogEl;
}

export function openLightbox(urls: string | string[], startIndex = 0): void {
  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  if (!list.length) return;
  images = list;
  currentIndex = Math.max(0, Math.min(startIndex, list.length - 1));
  const dlg = getLightbox();
  renderImage();
  openDialog(dlg, "#lb-close");
}
