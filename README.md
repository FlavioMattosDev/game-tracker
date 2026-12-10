# GameVault — Rastreador de Jogos

Aplicativo web moderno para organizar sua biblioteca de jogos, listas personalizadas, estatísticas, meta anual, calendário de lançamentos (via IGDB) e Gaming Passport — pronto para hospedagem gratuita na **Netlify** com **Netlify Blobs** (consistência forte e isolamento por contexto), **Netlify Identity** e proxy seguro **IGDB**, mantendo fallback offline em `localStorage`.

---

## Arquitetura

- **Frontend**: Vite + TypeScript modular (`src/`), CSS moderno em camadas (`@layer`) com suporte a tema Escuro e Claro, acessibilidade WCAG 2.2 AA e diálogos nativos `<dialog>`.
- **Armazenamento Persistente**: **Netlify Blobs** (`@netlify/blobs`) com `consistency: "strong"`, stores isolados por contexto (`gamevault-data-<CONTEXT>` para que Deploy Previews nunca sobrescrevam produção) e escrita condicional atômica via ETag (`onlyIfMatch` / `onlyIfNew` com retry automático). Funciona no **plano Free** da Netlify, sem necessidade de banco externo ou migrações.
- **Autenticação**: **Netlify Identity** (`@netlify/identity`), com verificação server-side via `getUser()` nas Netlify Functions v2 e isolamento por chave `user:<userId>`.
- **API Serverless**: Netlify Functions v2 (`netlify/functions/`) em TypeScript (`.mts`):
  - `GET /api/bootstrap` & `PATCH /api/meta` — carga inicial única + preferências/meta anual
  - `GET/POST /api/games` & `GET/PUT/PATCH/DELETE /api/games/:id` — CRUD com controle de concorrência otimista (`version`)
  - `GET/POST /api/tags` & `DELETE /api/tags/:name` — biblioteca global de tags com deduplicação insensível a acentos/maiúsculas
  - `GET/POST /api/lists`, `PUT/PATCH/DELETE /api/lists/:id`, `POST /api/lists/:id/entries`, `DELETE /api/lists/:id/entries/:entryKey` — listas aceitando tanto jogos da biblioteca quanto da IGDB
  - `GET /api/backup` & `POST /api/backup/import` — exportação v2 e importação atômica (compatível com backups v1 e v2 nos modos `merge` e `replace`)
  - `POST /api/igdb` — proxy server-side para Twitch/IGDB com cache em `@netlify/blobs` (e fallback em memória), eliminando proxies CORS de terceiros e mantendo segredos fora do navegador

---

## Desenvolvimento Local

### Pré-requisitos
- **Node.js 20+** (recomendado Node 24) e **npm**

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
3. Inicie o servidor de desenvolvimento (o `@netlify/vite-plugin` emula Functions, Blobs e variáveis de ambiente automaticamente — sem precisar de migrações):
   ```bash
   npm run dev
   ```

> **Nota sobre autenticação local**: o Netlify Identity não executa localmente sob `vite`/`netlify dev`. Em ambiente de desenvolvimento (`NETLIFY_DEV=true` / `CONTEXT=dev`), as Functions usam automaticamente um usuário local simulado (`local-dev-user`) para que você possa testar todo o fluxo de persistência com Netlify Blobs local. Para testar login, cadastro, convites e OAuth reais, use um **Deploy Preview** ou a URL de produção na Netlify.

### Scripts disponíveis
- `npm run dev` — servidor de desenvolvimento Vite + emulação Netlify (Functions + Blobs)
- `npm run build` — build de produção em `dist/`
- `npm run preview` — prévia do build estático
- `npm run typecheck` — verificação de tipos TypeScript (`tsc --noEmit`)
- `npm test` — executa testes unitários com Vitest

---

## Deploy na Netlify

### 1. Publicar o repositório (Deploy Contínuo via Git — recomendado)
1. Suba o projeto para um repositório Git (GitHub, GitLab ou Bitbucket). Verifique que `.netlify/` e `.env` estão no `.gitignore`.
2. No painel da Netlify, crie ou conecte o projeto ao repositório. As configurações de build (`npm run build` → `dist`) e Functions (`netlify/functions`) são lidas automaticamente do `netlify.toml`.
3. O **Netlify Blobs** é habilitado automaticamente em todas as contas Netlify — zero configuração extra de banco de dados.

> **Deploy manual via CLI (alternativa)**:
> ```bash
> npx netlify-cli link
> npx netlify-cli deploy --prod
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
