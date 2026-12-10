# GameVault — Rastreador de Jogos

Aplicativo web moderno para organizar sua biblioteca de jogos, listas personalizadas, estatísticas, meta anual, calendário de lançamentos (via IGDB) e Gaming Passport — pronto para hospedagem na **Netlify** com **Netlify Database (Postgres)**, **Netlify Identity** e proxy seguro **IGDB**, mantendo fallback offline em `localStorage`.

---

## Arquitetura

- **Frontend**: Vite + TypeScript modular (`src/`), CSS moderno em camadas (`@layer`) com suporte a tema Escuro e Claro, acessibilidade WCAG 2.2 AA e diálogos nativos `<dialog>`.
- **Banco de Dados**: **Netlify Database** (Postgres gerenciado via `@netlify/database`), com migrações automáticas em `netlify/database/migrations/`.
- **Autenticação**: **Netlify Identity** (`@netlify/identity`), com verificação server-side via `getUser()` nas Netlify Functions v2 e isolamento por `user_id` em todas as tabelas.
- **API Serverless**: Netlify Functions v2 (`netlify/functions/`) em TypeScript (`.mts`):
  - `GET /api/bootstrap` & `PATCH /api/meta` — carga inicial única + preferências/meta anual
  - `GET/POST /api/games` & `GET/PUT/PATCH/DELETE /api/games/:id` — CRUD com controle de concorrência otimista (`version`)
  - `GET/POST /api/tags` & `DELETE /api/tags/:name` — biblioteca global de tags com deduplicação insensível a acentos/maiúsculas
  - `GET/POST /api/lists`, `PUT/PATCH/DELETE /api/lists/:id`, `POST /api/lists/:id/entries`, `DELETE /api/lists/:id/entries/:entryKey` — listas aceitando tanto jogos da biblioteca quanto da IGDB
  - `GET /api/backup` & `POST /api/backup/import` — exportação v2 e importação transacional (compatível com backups v1 e v2 nos modos `merge` e `replace`)
  - `POST /api/igdb` — proxy server-side para Twitch/IGDB com cache em `@netlify/blobs` (e fallback em memória), eliminando proxies CORS de terceiros e mantendo segredos fora do navegador

---

## Desenvolvimento Local

### Pré-requisitos
- **Node.js 20.12.2+** (recomendado Node 24) e **npm**

> **Windows**: se `node`/`npm` não estiverem no `PATH` padrão do PowerShell, adicione-os na sessão:
> ```powershell
> $env:PATH = "C:\Program Files\nodejs;$env:PATH"
> ```

### Passos
1. Instale as dependências:
   ```bash
   npm install
   ```
2. (Opcional, para busca/calendário IGDB local) Copie `.env.example` para `.env` e preencha suas credenciais Twitch:
   ```bash
   cp .env.example .env
   ```
   > Nunca faça commit do arquivo `.env` (já está no `.gitignore`).
3. Aplique as migrações no banco Postgres local (antes do primeiro `npm run dev`):
   ```bash
   npm run db:migrate
   # ou, com a Netlify CLI:
   npx netlify-cli database migrations apply
   ```
4. Inicie o servidor de desenvolvimento (o `@netlify/vite-plugin` emula Functions, Banco de Dados, Blobs e variáveis de ambiente automaticamente):
   ```bash
   npm run dev
   ```

> **Nota sobre autenticação local**: o Netlify Identity não executa localmente sob `vite`/`netlify dev`. Em ambiente de desenvolvimento (`NETLIFY_DEV=true` / `CONTEXT=dev`), as Functions usam automaticamente um usuário local simulado (`local-dev-user`) para que você possa testar todo o fluxo de persistência. Para testar login, cadastro, convites e OAuth reais, use um **Deploy Preview** na Netlify.

### Scripts disponíveis
- `npm run dev` — servidor de desenvolvimento Vite + emulação Netlify
- `npm run build` — build de produção em `dist/`
- `npm run preview` — prévia do build estático
- `npm run typecheck` — verificação de tipos TypeScript (`tsc --noEmit`)
- `npm test` — executa testes unitários com Vitest

---

## Deploy na Netlify

### 1. Publicar o repositório (Deploy Contínuo via Git — recomendado)
1. Suba o projeto para um repositório Git (GitHub, GitLab ou Bitbucket). Verifique que `.netlify/` e `.env` estão no `.gitignore`.
2. No painel da Netlify, crie um novo projeto conectando o repositório. As configurações de build (`npm run build` → `dist`) e Functions (`netlify/functions`) são lidas automaticamente do `netlify.toml`.
3. A presença de `@netlify/database` no `package.json` provisiona o Postgres automaticamente (requer um **plano baseado em créditos** da Netlify) e aplica `netlify/database/migrations/` antes de publicar.

> **Deploy manual via CLI (alternativa)**:
> ```bash
> npx netlify-cli link
> npx netlify-cli deploy        # primeiro faça um preview deploy para provisionar o banco
> npx netlify-cli deploy --prod # publique em produção
> ```
> *Aviso*: em sites com Deploy Contínuo via Git conectado, o próximo push na branch principal substituirá um deploy manual `--prod`.

### 2. Configurar Netlify Identity (obrigatório para login em produção)
A configuração do Identity é feita exclusivamente pelo painel da Netlify:
1. Acesse `https://app.netlify.com/projects/<seu-site>/identity` e clique em **Enable Identity**.
2. Em **Settings > Registration**, escolha:
   - **Invite only** — recomendado para uso pessoal ou com amigos convidados; ou
   - **Open** — permite que qualquer visitante crie sua própria conta isolada.
3. (Opcional) Em **External providers**, ative login com Google, GitHub, GitLab ou Bitbucket.
4. Após habilitar o Identity, faça um novo deploy (ou teste em um Deploy Preview).

### 3. Configurar credenciais Twitch/IGDB (opcional, ativa busca e calendário)
1. Crie uma aplicação em [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps) (categoria **Application Integration**, URL de redirecionamento `http://localhost`).
2. Defina as variáveis de ambiente **no painel da Netlify** (Project configuration > Environment variables, escopo **Functions**) ou via CLI — **nunca** coloque segredos em `netlify.toml` (além de ser público, variáveis do `netlify.toml` não ficam disponíveis para Functions em runtime):
   ```bash
   npx netlify-cli env:set TWITCH_CLIENT_ID "seu_client_id"
   npx netlify-cli env:set TWITCH_CLIENT_SECRET "seu_client_secret" --secret
   ```
3. Faça um **redeploy** para que as Functions passem a ler os novos valores.

---

## Migração de dados antigos (`localStorage`)

Se você já utilizava a versão anterior em arquivo único (`index.html`), seus dados permanecem salvos no navegador (`gamevault_games`, `gv_tags`, `gv_lists`). Ao entrar pela primeira vez na versão na nuvem, o GameVault detectará automaticamente esses dados e exibirá um banner para **Mesclar** ou **Substituir** sua biblioteca na nuvem sem perda de informações.
