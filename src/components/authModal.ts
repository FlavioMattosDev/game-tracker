import * as authService from "../services/auth";
import { store } from "../state/store";
import { icon } from "../utils/icons";
import { esc } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

export type AuthModalMode = "login" | "signup" | "recovery" | "invite" | "reset";

let dialogEl: HTMLDialogElement | null = null;
let mode: AuthModalMode = "login";
let inviteToken: string | null = null;
let submitting = false;
let preservedEmail = "";

function getDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "auth-dialog",
    "gv-dialog gv-dialog--sm",
    "auth-dialog-title",
    "any",
  );
  dialogEl.addEventListener("close", () => {
    preservedEmail = "";
  });
  return dialogEl;
}

function setBanner(
  text: string,
  tone: "error" | "ok" | "info" = "error",
): void {
  const box = dialogEl?.querySelector<HTMLElement>("#auth-banner");
  if (!box) return;
  if (!text) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.className = `inline-banner inline-banner--${tone}`;
  box.innerHTML = `${icon(tone === "ok" ? "check-circle" : tone === "info" ? "info" : "alert", "", 16)}<span>${esc(text)}</span>`;
}

function renderDialog(focusSelector?: string): void {
  if (!dialogEl) return;

  // Preserve typed email before re-rendering when switching modes/tabs
  const existingEmail = dialogEl.querySelector<HTMLInputElement>("#auth-email")?.value;
  if (typeof existingEmail === "string") {
    preservedEmail = existingEmail;
  }

  const settings = authService.getCachedIdentitySettings();
  const allowSignup = settings ? !settings.disableSignup : true;
  const oauthProviders: authService.AuthProvider[] = [
    "google",
    "github",
    "gitlab",
    "bitbucket",
  ];
  const providers = oauthProviders.filter(
    (p) => Boolean(settings?.providers?.[p]),
  );

  const titleText: Record<AuthModalMode, string> = {
    login: "Entrar no GameVault",
    signup: "Criar Conta",
    recovery: "Recuperar Senha",
    invite: "Aceitar Convite",
    reset: "Definir Nova Senha",
  };

  const showModeTabs = mode === "login" || mode === "signup";
  const showEmail = mode === "login" || mode === "signup" || mode === "recovery";
  const showName = mode === "signup";
  const showPassword =
    mode === "login" || mode === "signup" || mode === "invite" || mode === "reset";

  const submitLabel: Record<AuthModalMode, string> = {
    login: "Entrar",
    signup: "Criar conta",
    recovery: "Enviar link de recuperação",
    invite: "Ativar conta",
    reset: "Atualizar senha",
  };

  dialogEl.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title" id="auth-dialog-title">
        ${icon("user", "", 20)}
        <span>${esc(titleText[mode])}</span>
      </h2>
      <button type="button" class="modal-close" id="auth-close-btn" aria-label="Fechar janela de conta">
        ${icon("close", "", 17)}
      </button>
    </div>

    <form id="auth-form" class="modal-body" novalidate>
      ${
        showModeTabs
          ? `<div class="auth-tabs" role="tablist" aria-label="Tipo de acesso">
              <button type="button" role="tab" class="auth-tab" data-auth-tab="login" aria-selected="${mode === "login"}" tabindex="${mode === "login" ? "0" : "-1"}">Entrar</button>
              <button type="button" role="tab" class="auth-tab" data-auth-tab="signup" aria-selected="${mode === "signup"}" tabindex="${mode === "signup" ? "0" : "-1"}" ${allowSignup ? "" : "disabled title='Cadastro apenas por convite'"}>Criar Conta</button>
            </div>`
          : ""
      }

      ${
        !authService.isIdentityAvailable()
          ? `<div class="inline-banner inline-banner--info">
              ${icon("info", "", 16)}
              <span>Netlify Identity não está ativo neste ambiente local. Seus dados continuam funcionando normalmente no modo local.</span>
            </div>`
          : ""
      }

      <div id="auth-banner" role="alert" hidden></div>

      ${
        showName
          ? `<div class="form-field">
              <label for="auth-name">Nome <span class="muted">(opcional)</span></label>
              <input id="auth-name" name="fullName" type="text" class="form-input" autocomplete="name" maxlength="60" placeholder="Seu nome de jogador" />
            </div>`
          : ""
      }

      ${
        showEmail
          ? `<div class="form-field">
              <label for="auth-email">E-mail <span class="req-mark" aria-hidden="true">*</span></label>
              <input id="auth-email" name="email" type="email" inputmode="email" class="form-input" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required placeholder="voce@exemplo.com" value="${esc(preservedEmail)}" />
              <span class="field-error" id="auth-email-err"></span>
            </div>`
          : ""
      }

      ${
        showPassword
          ? `<div class="form-field">
              <label for="auth-password">
                ${mode === "reset" || mode === "invite" ? "Nova Senha" : "Senha"}
                <span class="req-mark" aria-hidden="true">*</span>
              </label>
              <div class="password-wrap">
                <input
                  id="auth-password"
                  name="password"
                  type="password"
                  class="form-input"
                  autocomplete="${mode === "login" ? "current-password" : "new-password"}"
                  minlength="6"
                  required
                  placeholder="Mínimo 6 caracteres"
                />
                <button type="button" class="password-toggle" id="auth-pw-toggle" aria-pressed="false" aria-label="Mostrar senha">
                  ${icon("eye", "", 17)}
                </button>
              </div>
              <span class="field-error" id="auth-pw-err"></span>
            </div>`
          : ""
      }

      <button type="submit" class="btn-primary" id="auth-submit-btn" ${submitting || !authService.isIdentityAvailable() ? "disabled" : ""}>
        ${submitting ? '<progress class="gv-spinner" aria-label="Processando"></progress>' : ""}
        <span>${esc(submitLabel[mode])}</span>
      </button>

      ${
        mode === "login" && authService.isIdentityAvailable()
          ? `<button type="button" class="btn-ghost btn-sm" id="auth-forgot-btn">Esqueci minha senha</button>`
          : ""
      }

      ${
        mode === "recovery"
          ? `<button type="button" class="btn-ghost btn-sm" id="auth-back-login">Voltar para login</button>`
          : ""
      }

      ${
        showModeTabs && providers.length > 0 && authService.isIdentityAvailable()
          ? `<div class="auth-divider">ou continue com</div>
             <div class="oauth-row">
               ${providers
                 .map(
                   (p) =>
                     `<button type="button" class="btn-ghost" data-oauth="${esc(p)}">Continuar com ${esc(p.charAt(0).toUpperCase() + p.slice(1))}</button>`,
                 )
                 .join("")}
             </div>`
          : ""
      }
    </form>
  `;

  bindEvents();

  if (focusSelector) {
    const el = dialogEl.querySelector<HTMLElement>(focusSelector);
    el?.focus();
  }
}

function bindEvents(): void {
  if (!dialogEl) return;

  dialogEl.querySelector("#auth-close-btn")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });

  dialogEl.querySelectorAll<HTMLButtonElement>("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.authTab as AuthModalMode;
      if (next && next !== mode) {
        mode = next;
        renderDialog(`[data-auth-tab="${next}"]`);
      }
    });

    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const next: AuthModalMode = mode === "login" ? "signup" : "login";
        const targetTab = dialogEl?.querySelector<HTMLButtonElement>(
          `[data-auth-tab="${next}"]`,
        );
        if (targetTab && !targetTab.disabled) {
          mode = next;
          renderDialog(`[data-auth-tab="${next}"]`);
        }
      }
    });
  });

  dialogEl.querySelector("#auth-forgot-btn")?.addEventListener("click", () => {
    mode = "recovery";
    renderDialog("#auth-email");
  });

  dialogEl.querySelector("#auth-back-login")?.addEventListener("click", () => {
    mode = "login";
    renderDialog("#auth-email");
  });

  dialogEl.querySelector("#auth-pw-toggle")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const input = dialogEl?.querySelector<HTMLInputElement>("#auth-password");
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.setAttribute("aria-pressed", String(!showing));
    btn.setAttribute("aria-label", showing ? "Mostrar senha" : "Ocultar senha");
    btn.innerHTML = icon(showing ? "eye" : "eye-off", "", 17);
  });

  dialogEl.querySelectorAll<HTMLButtonElement>("[data-oauth]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const provider = btn.dataset.oauth as authService.AuthProvider;
      if (provider) authService.oauthLogin(provider);
    });
  });

  const form = dialogEl.querySelector<HTMLFormElement>("#auth-form");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting || !dialogEl) return;

    const emailEl = dialogEl.querySelector<HTMLInputElement>("#auth-email");
    const pwEl = dialogEl.querySelector<HTMLInputElement>("#auth-password");
    const nameEl = dialogEl.querySelector<HTMLInputElement>("#auth-name");
    const emailErr = dialogEl.querySelector<HTMLElement>("#auth-email-err");
    const pwErr = dialogEl.querySelector<HTMLElement>("#auth-pw-err");

    if (emailErr) emailErr.textContent = "";
    if (pwErr) pwErr.textContent = "";
    setBanner("");

    let firstInvalid: HTMLElement | null = null;
    if (emailEl) {
      const v = emailEl.value.trim();
      if (!v || !emailEl.checkValidity()) {
        emailEl.setAttribute("aria-invalid", "true");
        if (emailErr) emailErr.textContent = "Informe um e-mail válido.";
        firstInvalid ??= emailEl;
      } else {
        emailEl.removeAttribute("aria-invalid");
      }
    }

    if (pwEl) {
      const v = pwEl.value;
      if (v.length < 6) {
        pwEl.setAttribute("aria-invalid", "true");
        if (pwErr) pwErr.textContent = "A senha deve ter no mínimo 6 caracteres.";
        firstInvalid ??= pwEl;
      } else {
        pwEl.removeAttribute("aria-invalid");
      }
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    submitting = true;
    const submitBtn = dialogEl.querySelector<HTMLButtonElement>("#auth-submit-btn");
    if (submitBtn) submitBtn.disabled = true;

    try {
      if (mode === "login" && emailEl && pwEl) {
        await authService.login(emailEl.value, pwEl.value);
        closeDialog(dialogEl);
        showToast("Login realizado! Carregando sua biblioteca…", { tone: "success" });
        await store.refreshFromStorage();
      } else if (mode === "signup" && emailEl && pwEl) {
        const res = await authService.signup(emailEl.value, pwEl.value, nameEl?.value);
        if (res.needsConfirmation) {
          setBanner(
            "Conta criada! Verifique seu e-mail para confirmar o cadastro antes de entrar.",
            "ok",
          );
        } else {
          closeDialog(dialogEl);
          showToast("Conta criada com sucesso!", { tone: "success" });
          await store.refreshFromStorage();
        }
      } else if (mode === "recovery" && emailEl) {
        await authService.requestPasswordRecovery(emailEl.value);
        setBanner(
          "Link de recuperação enviado! Verifique sua caixa de entrada.",
          "ok",
        );
      } else if (mode === "invite" && inviteToken && pwEl) {
        await authService.acceptInvite(inviteToken, pwEl.value);
        inviteToken = null;
        store.clearAuthFlags();
        closeDialog(dialogEl);
        showToast("Convite aceito! Bem-vindo ao GameVault.", { tone: "success" });
        await store.refreshFromStorage();
      } else if (mode === "reset" && pwEl) {
        await authService.updatePassword(pwEl.value);
        store.clearAuthFlags();
        closeDialog(dialogEl);
        showToast("Senha atualizada com sucesso!", { tone: "success" });
      }
    } catch (err) {
      setBanner(
        err instanceof Error ? err.message : "Erro ao autenticar. Tente novamente.",
        "error",
      );
    } finally {
      submitting = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

export function openAuthModal(
  initialMode: AuthModalMode = "login",
  token?: string | null,
): void {
  mode = initialMode;
  inviteToken = token ?? null;
  const dlg = getDialog();
  renderDialog();
  openDialog(dlg, "#auth-email, #auth-password");
}
