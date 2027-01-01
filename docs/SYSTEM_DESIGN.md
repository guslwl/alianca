# Aliança — System Design (v1.0 Enxuta e Blindada)

> [!IMPORTANT]
> Este blueprint consolidou as descobertas das duas auditorias independentes : corrigiu **todos os bugs críticos de produção** do Technical Red-Team e aplicou os cortes **Anti-Overengineering** para lançar uma **v1.0 sólida em ~2 semanas**, mantendo a evolução para a **v1.1** rastreada em GitHub Issues.

---

## 1. Stack e Topologia (v1.0)

### Decisões Fechadas

| Camada                           | Escolha                                                                                                   | Motivo                                                                                                                                                                                  |
| :------------------------------- | :-------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App Fullstack**                | Next.js 16 (App Router) + React 19 + TypeScript (`strict: true`)                                          | Já configurado no repositório ([AGENTS.md](../AGENTS.md)); Server Components + API REST convencional em `app/api/v1/`.                                                                  |
| **Hospedagem**                   | Vercel                                                                                                    | Deploy simples, HTTPS automático, ótimo free-tier.                                                                                                                                      |
| **Banco de Dados**               | PostgreSQL gerenciado (Neon ou Supabase)                                                                  | Transações ACID, `CHECK` constraints e `UNIQUE PARTIAL INDEX`, **sem triggers PL/pgSQL** (regras centralizadas em `models/` + testes E2E contra Postgres real).                         |
| **Acesso a Dados & Migrations**  | `pg` (SQL parametrizado tipado) + `node-pg-migrate`                                                       | Sem ORM. Conexão em `infra/database.ts`; duas URLs em produção: `DATABASE_URL` (transaction pooler, `max: 3`, cache `globalThis`) para runtime e `DIRECT_DATABASE_URL` para migrations. |
| **Validação**                    | `zod`                                                                                                     | Validação estrita na borda dos Route Handlers (`app/api/v1/`), models e variáveis de ambiente.                                                                                          |
| **Autenticação (v1.0)**          | **Magic Link por e-mail (`GET -> POST`)** + tabela `sessions` (`node:crypto`)                             | Zero senha, zero `scrypt`, zero tela de reset, zero `username`. Página `GET /auth/verify` confirma via `POST /api/v1/sessions` (imune a scanners de e-mail que clicam em links).        |
| **Autorização (v1.0)**           | **Políticas centralizadas (`models/authorization.ts`) + Projeções SQL/DTO**                               | Modelo contextual por identidade, estado no grupo (`preparing`/`active`), papel (`owner`/`member`), posse e tempo (BeReal / Cápsula), sem depender de `proxy.ts` como barreira única.   |
| **Notificações & E-mail (v1.0)** | **Resend** em produção (Transactional Outbox + `Idempotency-Key`) + **Mailpit** (Docker SMTP) em dev/test | Testes E2E reais sem mocks (Vitest lê o e-mail entregue no Mailpit via API HTTP). 100% compatível com iOS/Android sem depurar Web Push na v1.0 (_Web Push fica para v1.1_).             |
| **Agendamento (Cron)**           | **Cloudflare Workers Cron Trigger (1x/hora)** → `POST /api/v1/cron/tick`                                  | Gratuito e **não auto-desativa** (ao contrário do GitHub Actions após 60 dias sem commit). Estado da janela é derivado de `NOW()` — o cron só processa e-mails e fechamento de ciclos.  |

### Acesso às migrações

`GET /api/v1/migrations` lista as pendências e `POST /api/v1/migrations` aplica as migrações. Ambos exigem `Authorization: Bearer <MIGRATIONS_SECRET>` antes de conectar ao banco. O acesso independe das contas e sessões da aplicação, inclusive na primeira instalação.

Configure `MIGRATIONS_SECRET` no servidor antes do deploy. Use um valor aleatório exclusivo por ambiente (por exemplo, 32 bytes em hexadecimal). Guarde uma cópia no gerenciador de senhas para uso via HTTPS. Sem configuração, o servidor retorna `503`. Com credencial ausente ou inválida, retorna `401`.

No PowerShell, carregue a URL do ambiente em `APP_URL` e o segredo em `MIGRATIONS_SECRET`. Confira a lista antes de executar o segundo comando de requisição.

```powershell
$headers = @{ Authorization = "Bearer $env:MIGRATIONS_SECRET" }
Invoke-RestMethod -Method Get -Uri "$env:APP_URL/api/v1/migrations" -Headers $headers
Invoke-RestMethod -Method Post -Uri "$env:APP_URL/api/v1/migrations" -Headers $headers
```

O comando `npm run dev` restringe o servidor a `127.0.0.1`. Não exponha esse servidor por túneis ou proxies sem configurar o segredo. Em desenvolvimento fora da Vercel, sem segredo configurado, o acesso aceita apenas um Host local e, quando presente, uma origem correspondente. `npm test` gera uma credencial temporária por execução.

### Diagrama de Arquitetura

```mermaid
flowchart TB
    User["Usuario Mobile / Browser"] -->|HTTPS / REST /api/v1| Next["Next.js App Router (Vercel)"]
    Cron["Cloudflare Cron Trigger (1x/hora)"] -->|"POST /api/v1/cron/tick (Bearer CRON_SECRET)"| Next

    subgraph AppCore["Camada de Aplicacao (Next.js)"]
      Next --> Controller["infra/controller.ts + infra/errors.ts"]
      Controller --> Auth["models/magic-link.ts + session.ts + authorization.ts"]
      Auth --> Domain["models/ (groups, goals, checkins, cycles, cron)"]
      Domain --> Infra["infra/database.ts (pg) + infra/email.ts"]
    end

    Infra --> PG[("PostgreSQL (Docker local / Neon-Supabase prod)")]
    Infra -->|"SMTP (dev/test) ou Batch + Idempotency-Key (prod)"| Mail["Mailpit (dev/test) / Resend (prod)"]
```

---

## 2. Schema Relacional Enxuto (`node-pg-migrate`, 12 tabelas)

Reduzido de 18 para **12 tabelas diretas**, mantendo integridade referencial, `CHECK` constraints contra erros matemáticos e índices compostos para todas as queries quentes.

### 2.1 Usuários, Magic Link, Sessões e Rate Limit

```sql
CREATE TABLE users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
  name        TEXT CHECK (name IS NULL OR char_length(trim(name)) BETWEEN 1 AND 80), -- NULL no 1o login; obrigatorio no onboarding/criacao de grupo
  timezone    TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE magic_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT NOT NULL CHECK (email = lower(trim(email))),
  token_hash  TEXT NOT NULL UNIQUE,                 -- SHA-256 do token de 32 bytes
  redirect_to TEXT,                                 -- caminho interno normalizado e validado na emissão e no consumo
  expires_at  TIMESTAMPTZ NOT NULL,                 -- expira em 15 minutos
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_magic_links_email_created ON magic_links (email, created_at DESC);

CREATE TABLE sessions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,                 -- SHA-256 do cookie __Host-alianca_session
  expires_at  TIMESTAMPTZ NOT NULL,                 -- 30 dias (renova apenas se faltar < 15d)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);
CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

-- Rate limit persistente em Postgres (funciona em Vercel Serverless)
CREATE TABLE rate_limits (
  key       TEXT PRIMARY KEY,                       -- ex: "magic:ip:<ip>" ou "magic:email:<email>"
  count     INTEGER NOT NULL DEFAULT 1,
  reset_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_rate_limits_reset_at ON rate_limits (reset_at);
```

### 2.2 Grupos e Membros (com Cápsula 1:1 e Convite embutidos)

```sql
CREATE TABLE groups (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                   TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 60),
  status                 TEXT NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft', 'active', 'completed', 'canceled')),
  invite_code            TEXT NOT NULL UNIQUE,      -- regeneravel pelo criador em 1 UPDATE
  timezone               TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  window_start_dow       SMALLINT NOT NULL DEFAULT 5 CHECK (window_start_dow BETWEEN 0 AND 6), -- 5 = Sexta
  window_start_hour      SMALLINT NOT NULL DEFAULT 18 CHECK (window_start_hour BETWEEN 0 AND 23),
  ends_at                TIMESTAMPTZ NOT NULL,      -- 09:00 local do ultimo dia (imutavel em models/ apos active)
  started_at             TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE group_members (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id                    UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status                      TEXT NOT NULL DEFAULT 'preparing'
                                CHECK (status IN ('preparing', 'active', 'left', 'archived')),
  terms_accepted_at           TIMESTAMPTZ,
  first_eligible_cycle_number INTEGER,              -- evita cobrar entrante tardio no ciclo em andamento
  activated_at                TIMESTAMPTZ,
  -- Capsula do Tempo (1:1 com o membro — evita tabela extra e JOIN desnecessario)
  letter_content              TEXT,                 -- privado; bloqueado na query ate NOW() >= groups.ends_at
  letter_sealed_at            TIMESTAMPTZ,
  hope_note                   TEXT,                 -- privado; exibido ao marcar Travado
  joined_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at                     TIMESTAMPTZ,
  CHECK (letter_sealed_at IS NULL OR char_length(trim(COALESCE(letter_content, ''))) >= 20)
);

-- Invariante MVP: no maximo 1 grupo ativo/em preparacao por usuario
CREATE UNIQUE INDEX uq_user_one_active_group
  ON group_members (user_id)
  WHERE status IN ('preparing', 'active');

-- Exatamente 1 owner vigente por grupo
CREATE UNIQUE INDEX uq_group_single_owner
  ON group_members (group_id)
  WHERE role = 'owner' AND status IN ('preparing', 'active');

CREATE INDEX idx_group_members_group_status ON group_members (group_id, status);
```

### 2.3 Metas SMART e Etapas / Marcos

```sql
CREATE TABLE goals (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_member_id   UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  is_anchor         BOOLEAN NOT NULL DEFAULT FALSE,
  status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'completed', 'archived')),
  title             TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 140),
  measurement_type  TEXT NOT NULL CHECK (measurement_type IN ('numeric', 'milestones')),
  direction         TEXT CHECK (direction IN ('increase', 'decrease')),
  baseline_value    NUMERIC(12,2),
  target_value      NUMERIC(12,2),
  current_value     NUMERIC(12,2),
  unit              TEXT,
  deadline_at       TIMESTAMPTZ NOT NULL,
  why_context       TEXT,
  why_is_public     BOOLEAN NOT NULL DEFAULT FALSE,
  private_notes     TEXT,                           -- NUNCA selecionado para terceiros
  passes_remaining  SMALLINT NOT NULL DEFAULT 3 CHECK (passes_remaining BETWEEN 0 AND 3),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at      TIMESTAMPTZ,
  archived_at       TIMESTAMPTZ,
  -- Meta ancora inarquivavel
  CHECK (NOT (is_anchor = TRUE AND status = 'archived')),
  -- Evita divisao por zero (NaN%) e metas numericas invalidas
  CHECK (
    measurement_type <> 'numeric' OR (
      direction IS NOT NULL AND
      baseline_value IS NOT NULL AND
      target_value IS NOT NULL AND
      current_value IS NOT NULL AND
      unit IS NOT NULL AND
      ((direction = 'increase' AND target_value > baseline_value) OR
       (direction = 'decrease' AND target_value < baseline_value))
    )
  )
);

CREATE UNIQUE INDEX uq_member_single_active_anchor
  ON goals (group_member_id)
  WHERE is_anchor = TRUE AND status = 'active';

CREATE INDEX idx_goals_member_status ON goals (group_member_id, status);

CREATE TABLE goal_milestones (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id                UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  title                  TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 140),
  position               SMALLINT NOT NULL CHECK (position >= 0),
  completed_at           TIMESTAMPTZ,
  completed_in_cycle_id  UUID,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (goal_id, position) DEFERRABLE INITIALLY DEFERRED
);
```

### 2.4 Ciclos Quinzenais, Check-ins, Comentários (com `check_in_entry_id`) e Outbox

```sql
CREATE TABLE check_in_cycles (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id             UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  cycle_number         INTEGER NOT NULL CHECK (cycle_number >= 1),
  opens_at             TIMESTAMPTZ NOT NULL,        -- wall-clock Sex 18:00 no fuso do grupo
  closes_at            TIMESTAMPTZ NOT NULL,        -- wall-clock Seg 00:00 no fuso do grupo
  grace_ends_at        TIMESTAMPTZ NOT NULL,        -- wall-clock Ter 00:00 no fuso do grupo
  closed_processed_at  TIMESTAMPTZ,                 -- NULL ate o cron fechar e gerar digest
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, cycle_number),
  CHECK (opens_at < closes_at AND closes_at < grace_ends_at)
);

ALTER TABLE goal_milestones
  ADD CONSTRAINT fk_milestone_cycle
  FOREIGN KEY (completed_in_cycle_id) REFERENCES check_in_cycles(id);

CREATE INDEX idx_cycles_open_close ON check_in_cycles (group_id, cycle_number DESC);
CREATE INDEX idx_cycles_unclosed ON check_in_cycles (grace_ends_at) WHERE closed_processed_at IS NULL;

CREATE TABLE check_ins (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id            UUID NOT NULL REFERENCES check_in_cycles(id) ON DELETE CASCADE,
  group_member_id     UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  submitted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_in_grace  BOOLEAN NOT NULL DEFAULT FALSE,
  edited_at           TIMESTAMPTZ,
  UNIQUE (cycle_id, group_member_id)
);

CREATE TABLE check_in_entries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_in_id     UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
  goal_id         UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  status          TEXT NOT NULL CHECK (status IN ('on_track', 'stuck', 'breather', 'completed')),
  reported_value  NUMERIC(12,2),
  past_14_days    TEXT,
  next_14_days    TEXT,
  requested_help  BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (check_in_id, goal_id),
  CHECK (NOT requested_help OR status = 'stuck')
);

CREATE TABLE check_in_reactions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_in_id      UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
  group_member_id  UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('apoio', 'forca', 'olho')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (check_in_id, group_member_id, kind)
);

CREATE TABLE check_in_comments (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  check_in_id        UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
  check_in_entry_id  UUID REFERENCES check_in_entries(id) ON DELETE CASCADE, -- preenchido em respostas a pedido de ajuda (previne vazamento BeReal!)
  group_member_id    UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
  body               TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 600),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_comments_checkin ON check_in_comments (check_in_id, created_at);

-- Lease distribuido do cron (compativel com PgBouncer / Neon transaction pooling)
CREATE TABLE cron_locks (
  lock_name     TEXT PRIMARY KEY,
  owner_id      UUID NOT NULL,
  locked_until  TIMESTAMPTZ NOT NULL
);

-- Transactional Outbox para e-mails (idempotente + retries seguros)
CREATE TABLE notification_outbox (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key     TEXT NOT NULL UNIQUE,              -- usado tambem como Idempotency-Key no Resend
  to_email       TEXT NOT NULL,
  event_type     TEXT NOT NULL,
  payload        JSONB NOT NULL,                    -- NUNCA inclui goal.title em subject/preview
  status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  attempts       SMALLINT NOT NULL DEFAULT 0,
  next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until   TIMESTAMPTZ,
  last_error     TEXT,
  sent_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_outbox_pending ON notification_outbox (next_retry_at)
  WHERE status IN ('pending', 'processing');
```

---

## 3. Autenticação, Autorização e Regras Críticas em `models/` (Sem Triggers PL/pgSQL)

### 3.1 Camada de Autenticação (Magic Link `GET -> POST` + Sessão)

Fluxo desenhado para baixo atrito no celular, sem senhas e imune a scanners de e-mail (como Outlook Safe Links) que disparam `GET` automático e invalidariam tokens antes do clique humano:

As mutações de autenticação exigem `Origin` igual à origem de `APP_URL` (403 se ausente ou divergente). O controller exige `Content-Type: application/json` nos endpoints com corpo JSON (415 para outro formato).

1. **`POST /api/v1/magic-links`**:
   - Valida `{ email, redirect_to? }` com `zod` (`email` normalizado via `lower(trim(email))`; `redirect_to` interno de até 500 caracteres, validado contra a origem de `APP_URL` após normalização, sem caracteres de controle, barras invertidas ou prefixo `//`).
   - Antes de consumir a cota, valida o endereço ASCII normalizado (até 254 caracteres, 64 antes de `@` e 63 por componente do domínio). Os formulários ficam desabilitados até o React assumir o envio por POST.
   - Na Vercel, usa um único IP válido de `x-vercel-forwarded-for`, normalizando IPv6 e agrupando valores ausentes ou inválidos em `unknown`. Sem a borda da Vercel, ignora todos os cabeçalhos encaminhados e compartilha a cota `direct`. Outra topologia de produção precisa definir seu proxy confiável antes de habilitar cotas individuais.
   - Consome cota atômica em `models/rate-limit.ts` (por IP e por e-mail na tabela `rate_limits`); excedendo o limite, retorna `429`.
   - Gera token criptográfico de 32 bytes (`node:crypto`), persiste **somente o hash SHA-256** em `magic_links` (`expires_at = NOW() + INTERVAL '15 minutes'`) e envia `${APP_URL}/auth/verify?token=<raw>` via `infra/email.ts`.
   - Em caso de sucesso, responde `202` com mensagem genérica e grava em cookie HttpOnly, SameSite=Lax, por 15 minutos, o UUID aleatório da solicitação. Esse identificador não autentica e não contém o token ou o e-mail.
2. **`GET /auth/verify?token=...`** _(não muta estado)_:
   - Só exibe o e-mail se o cookie corresponder ao link válido. Em outro navegador, a pessoa informa o e-mail que recebeu o link. A confirmação envia `{ token, email }` por POST.
3. **`POST /api/v1/sessions`**:
   - Dentro de transação:
     - Consome o token atomicamente (`UPDATE magic_links SET used_at = NOW() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING email, redirect_to`). Se `0` linhas, responde `401`.
     - Confere o endereço normalizado com o do link. Em caso de divergência responde `401` e desfaz o consumo.
     - Executa `user.findOrCreateByEmail(email)` (`users.name` inicia `NULL` no primeiro acesso e se torna obrigatório no onboarding ou criação de grupo antes de o membro virar `active`).
     - Se houver sessão válida de outra conta no navegador, devolve `409` com `current_user_id` e desfaz a transação. A troca exige confirmação explícita com `replace_user_id` igual ao usuário atual. Se o cookie anterior já não corresponder a uma sessão válida, exige nova confirmação com `replace_user_id: null` e reavalia o cookie recebido. Em caso de sucesso, revoga somente a sessão anterior deste navegador.
     - Cria sessão em `sessions` (token opaco de 32 bytes → persiste apenas o **SHA-256**, validade de 30 dias).
   - Define cookie `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000`, `Secure` em produção (`__Host-alianca_session` em HTTPS; `alianca_session` em dev/test HTTP para compatibilidade com `http://127.0.0.1` no Vitest).
   - Responde `201` com `{ user, redirect_to }`.
4. **`DELETE /api/v1/sessions`** e **`GET /api/v1/user`**:
   - `DELETE /api/v1/sessions` remove a sessão pelo hash do cookie e expira o cookie (`Max-Age=0`).
   - A renovação confere a validade e o limiar de 15 dias no PostgreSQL depois de adquirir o bloqueio da linha. Se nenhuma linha for atualizada, consulta novamente a sessão para distinguir renovação concorrente de expiração ou revogação.
   - `GET /api/v1/user` valida o cookie via `session.findOneValidByToken()` (com renovação deslizante barata apenas quando faltar `< 15 dias`), carrega o `Actor` e responde `200` (ou `401`).
5. **Infra de E-mail Real para Dev e Testes E2E (`infra/email.ts`)**:
   - Em **dev/test**, envia via SMTP para o **Mailpit** rodando no Docker (`compose.yaml`, SMTP `:1025`, Web UI + REST API `:8025`). Os testes E2E no Vitest leem o e-mail real via `GET /api/v1/messages` do Mailpit (zero mocks).
   - `npm test` cria um projeto Compose por execução, com banco, volume, Mailpit e portas locais exclusivos. O runner remove somente esse projeto ao terminar. Os helpers recusam a configuração de desenvolvimento.
   - Em **produção**, troca apenas o transporte para **Resend** com `Idempotency-Key`.

### 3.2 Camada de Autorização (`models/authorization.ts`)

No Next.js 16, `proxy.ts` atua apenas como conveniência de UX (redirects otimistas). Toda verificação real de segurança acontece no servidor via `infra/controller.ts` + `models/authorization.ts`, com erros tipados em `infra/errors.ts` (`UnauthorizedError` `401`, `ForbiddenError` `403`, `NotFoundError` `404`, `ValidationError` `400`, `ConflictError` `409`, `TooManyRequestsError` `429`).

Como RBAC puro (`owner`/`member`) não cobre as regras do Aliança, a autorização usa um **`Actor`** (`{ user, membership }` ou anônimo `{ user: null, membership: null }`) em dois pilares:

1. **Políticas explícitas (`can(actor, feature, resource)` / `assertCan(...)`):**
   - **Identidade:** `create:group` e `accept:invite` exigem usuário autenticado sem vínculo `preparing | active` em outro grupo.
   - **Contexto:** cada recurso de grupo exige `groupId` do vínculo. Criar e editar check-ins exige ciclo elegível e fase aberta ou em prorrogação. A exceção de ajuda permite `read:peer_entry` somente para a entrada solicitada e não concede `read:peer_checkin`.
   - **Estado no grupo:** `read:mural`, `create:checkin` e `read:group` exigem `membership.status === 'active'` (membro `preparing` fica restrito ao onboarding e **não** acessa mural, metas de terceiros nem pedidos de ajuda).
   - **Papel (`owner`):** `start:group` e `rotate:invite_code` exigem `membership.role === 'owner'`.
   - **Posse e tempo:** `update:goal`, `read:goal_private_notes` e `edit:hope_note` exigem `resource.group_member_id === actor.membership.id`; `read:letter` exige posse **e** `now >= group.ends_at`; `edit:checkin` exige posse **e** `phase ∈ {'open', 'grace'}`.
2. **Projeção explícita na saída (SQL + DTO — Anti-Vazamento):**
   - **Nunca usar `SELECT *`** em queries que alimentam rotas ou Client Components.
   - `filterGoalOutput` admite o autor ou um membro ativo do mesmo grupo. Para colegas, devolve somente identificação e título (`VeiledGoalDTO`) se faltar contexto do ciclo ou se o check-in estiver pendente na janela ou na prorrogação.
   - DTOs separados (`OwnerGoalDTO` vs. `PublicGoalDTO`, `MuralVeiledDTO` vs. `MuralFullDTO`) garantem que `private_notes`, `hope_note`, `letter_content` (antes de `ends_at`) e `why_context` (quando `why_is_public = false`) sequer saiam da query SQL quando o `actor` não tem permissão.

### 3.3 Estado do Ciclo Derivado de `NOW()` (Zero atraso na abertura)

O estado efetivo de um ciclo é sempre uma função pura (`getCyclePhase(cycle, now)`):

- `now < opens_at` → `'scheduled'`
- `opens_at <= now < closes_at` → `'open'`
- `closes_at <= now < grace_ends_at` → `'grace'`
- `now >= grace_ends_at` → `'closed'`

O cron **não precisa** rodar às 18:00 exatas para o usuário conseguir enviar seu check-in — a janela abre no segundo exato pelo relógio, e as fronteiras `opens_at` / `closes_at` / `grace_ends_at` são calculadas ancoradas no _wall-clock_ do fuso IANA validado (`Intl.supportedValuesOf('timeZone')`), imunes a Horário de Verão (DST).

### 3.4 Blindagem de BeReal, Edição e Concorrência

1. **Projeção do Mural (`getCycleMural`) — Correção da Colisão C4:**
   - Se o ciclo está `open` ou `grace` e o viewer ainda **não** enviou check-in:
     - Retorna cabeçalhos de presença + **somente** `check_in_entries` onde `status = 'stuck' AND requested_help = TRUE`;
     - Comentários visíveis no estado velado são filtrados estritamente por **`check_in_entry_id = helpEntry.id`** — comentários feitos sobre outras metas do mesmo check-in jamais vazam.
   - Se o viewer já enviou (ou o ciclo fechou): retorna o mural completo.
2. **Projeção da Aba Grupo (`getGroupOverview`) — Zero Snapshot Complexo:**
   - Membros sempre ordenados por `joined_at ASC`.
   - Se existe ciclo `open | grace` no qual o viewer (elegível) ainda não enviou check-in, a aba Grupo exibe a Meta Âncora de cada amigo **sem os números/barras atualizados**, mostrando _"Atualizado após seu check-in"_ — eliminando qualquer vazamento pré-desbloqueio sem criar tabelas temporais.
3. **Edição Pós-Envio Simplificada:**
   - O usuário pode editar livremente seu check-in (textos, valores e marcos recém-marcados) **enquanto o ciclo estiver em `open` ou `grace`**, gravando `check_ins.edited_at = NOW()` (selo `"Editado"`). Quando `now >= grace_ends_at`, o check-in congela definitivamente.
4. **Serialização contra Race Conditions (`FOR UPDATE`):**
   - Aceitar convite (`<= 8` membros em `preparing | active`), iniciar grupo e sair do grupo adquirem `SELECT id FROM groups WHERE id = $1 FOR UPDATE`.
   - Criar meta (`<= 5` metas ativas) adquire `SELECT id FROM group_members WHERE id = $1 FOR UPDATE`.
   - Em `leaveGroup`: marca o membro como `left` **primeiro** e, se era `owner`, promove o membro `active` mais antigo (evitando colisão em `uq_group_single_owner`).

---

## 4. Cron 1x/hora + Transactional Outbox (`/api/v1/cron/tick`)

### Fluxo Seguro em Serverless (Neon/Supabase Pooled + Vercel)

1. Valida `Authorization: Bearer $CRON_SECRET` via `crypto.timingSafeEqual`.
2. Adquire **lease distribuído** em `cron_locks` (`locked_until = NOW() + INTERVAL '4 minutes'`) — compatível com PgBouncer e auto-recuperável em caso de crash.
3. **Fase A (SQL puro, rápido, zero I/O externo) — 3 tarefas na v1.0:**
   - **Tarefa 1 — Abertura da janela:** para ciclos onde `opens_at <= NOW() AND NOW() < closes_at` (teto temporal impede cascata pós-queda!), enfileira e-mails `pending` em `notification_outbox` (`dedupe_key = "open:{cycle_id}:{user_id}"`) para membros `active` com `first_eligible_cycle_number <= cycle_number`.
   - **Tarefa 2 — Início da prorrogação (graça):** para ciclos onde `closes_at <= NOW() AND NOW() < grace_ends_at`, enfileira e-mail final apenas para elegíveis sem `check_in` (`dedupe_key = "grace:{cycle_id}:{user_id}"`).
   - **Tarefa 3 — Fechamento da graça:** para ciclos onde `grace_ends_at <= NOW() AND closed_processed_at IS NULL`:
     - Marca `closed_processed_at = NOW()` atomicamente;
     - Se **0 membros elegíveis enviaram**, enfileira 1 aviso coletivo leve de retomada; caso contrário, se houver faltosos, enfileira **1 digest de falta** para os demais membros ativos (`dedupe_key = "missed:{cycle_id}:{recipient_id}"`);
     - Agenda `cycle_number + 1` (calculado em _wall-clock_ local) **somente se** houver ao menos 1 membro `active | preparing` e `next_grace_ends_at <= group.ends_at - INTERVAL '48 hours'`.
   - **Limpeza leve:** apaga linhas expiradas há >7 dias em `sessions`, `magic_links` e `rate_limits`.
4. **Fase B (Dispatcher Outbox com budget de tempo de 20s):**
   - Faz claim em lote (`LIMIT 25 FOR UPDATE SKIP LOCKED`, `status = 'processing'`, `locked_until = NOW() + 2 min`).
   - Envia via **Resend Batch API** (ou SMTP Mailpit em dev/test) passando `Idempotency-Key: dedupe_key` (zero duplicidade mesmo em timeout de rede).
   - Em erro `429`/`5xx`, incrementa `attempts` com backoff exponencial (até 5 tentativas); em sucesso, marca `status = 'sent', sent_at = NOW()`.
   - **Privacidade nos templates:** nenhum assunto ou preview de e-mail recebe `goal.title`.

---

## 5. Estrutura de Pastas (Padrão Convencional do Repositório)

```text
.
├── app/
│   ├── layout.tsx                        # Newsreader + Plus Jakarta Sans (next/font), Light/Dark automático
│   ├── globals.css                       # Tokens CSS ("Caderno de Confiança")
│   ├── manifest.ts                       # Web App Manifest (PWA instalável básico)
│   ├── (auth)/
│   │   ├── login/page.tsx                # Formulário de e-mail (1 campo) -> POST /api/v1/magic-links
│   │   ├── auth/verify/page.tsx          # GET seguro: confirmação -> POST /api/v1/sessions
│   │   └── convite/[token]/page.tsx      # OG metadata genérica (sem PII) + aceite + Termo da Aliança
│   ├── (app)/
│   │   ├── layout.tsx                    # Shell autenticado + navegação inferior (4 abas)
│   │   ├── onboarding/page.tsx           # Nome (se NULL) + Termo + Meta Âncora + Carta Lacrada + Nota de Esperança
│   │   ├── mural/page.tsx                # Quinzena atual + BeReal + pedido de apoio + sheet de Check-in
│   │   ├── metas/page.tsx                # Metas SMART + Notas pessoais inline + criação
│   │   ├── grupo/page.tsx                # Integrantes + Meta Âncora + convite regenerável + saída limpa
│   │   └── capsula/page.tsx              # Selo da carta lacrada + Nota de Esperança ("Revelar para editar")
│   └── api/
│       └── v1/
│           ├── status/route.ts           # Healthcheck do banco (já existente)
│           ├── migrations/route.ts       # Camada de migrations (dry-run / apply)
│           ├── magic-links/route.ts      # POST: gera token + rate limit + envia e-mail (202 genérico)
│           ├── sessions/route.ts         # POST: consome token -> cookie | DELETE: logout
│           ├── user/route.ts             # GET: usuário autenticado + membership atual (ou 401)
│           └── cron/tick/route.ts        # Worker 1x/hora (lease + outbox)
├── components/                           # Componentes compartilhados do Design System (unslop-ui)
├── infra/
│   ├── database.ts                       # Conexão pg + withTransaction()
│   ├── errors.ts                         # Erros HTTP/domínio (400, 401, 403, 404, 409, 429, 500)
│   ├── controller.ts                     # Wrapper de Route Handler: onErrorHandler + auth/can guards
│   ├── email.ts                          # Transporte SMTP (Mailpit em dev/test) + Resend (prod) + templates sem goal.title
│   ├── env.ts                            # Validação Zod das variáveis de ambiente
│   └── migrations/                       # Migrations TypeScript UP-only do node-pg-migrate
├── models/
│   ├── user.ts                           # findOneById, findOneByEmail, findOrCreateByEmail, updateName
│   ├── rate-limit.ts                     # consume(key, limit, windowSec) atômico em Postgres
│   ├── magic-link.ts                     # create() -> envia e-mail | consume(rawToken) atômico
│   ├── session.ts                        # create(), findOneValidByToken() (sliding renewal), expire(), cookies
│   ├── authorization.ts                  # Actor + can(actor, feature, resource?) + assertCan() + projeções DTO
│   ├── group.ts                          # Ciclo de vida do grupo, convite regenerável, saída + sucessão
│   ├── goal.ts                           # Metas SMART (numérico + marcos), private_notes, why_is_public
│   ├── cycle.ts                          # getCyclePhase(cycle, now), wall-clock IANA
│   ├── checkin.ts                        # Check-in quinzenal, BeReal, edição na janela, comentários isolados
│   └── cron.ts                           # Lease distribuído + outbox + 3 tarefas v1.0
├── tests/                                # Testes unitários e E2E reais (Next.js + Postgres + Mailpit)
└── docs/                                 # PRODUCT_GUIDELINES.md, DESIGN_SYSTEM.md, SYSTEM_DESIGN.md
```

---

## 6. Escopo v1.0 vs. Backlog v1.1 (GitHub Issues)

- **v1.0 (Lançamento Enxuto — ~2 semanas):** Magic Link (`GET -> POST`) + Autorização (`models/authorization.ts`) + Grupo (`draft → active`, convite regenerável, saída limpa + sucessão) + Onboarding (Nome, Termo, Meta Âncora, Carta Lacrada, Nota de Esperança) + Metas SMART (Numérico sobe/desce + Marcos 2–10 + `private_notes` + `why_is_public`) + Check-in Quinzenal (`NOW()`, memória 14d, 4 estados, edição livre na janela) + Mural (BeReal + exceção de ajuda isolada por `check_in_entry_id`, reações, comentários, WhatsApp) + Aba Grupo enxuta + Aba Cápsula (lacrada + Nota de Esperança) + Cron 1x/hora com Outbox/Resend + Testes Vitest contra Postgres e Mailpit reais.
- **v1.1 (Registrado em GitHub Issues após validar 2 quinzenas com grupos reais):**
  1. Recalibração mensal do `M` (ciclos pares, marcos pendentes editáveis/reordenáveis, `goal_events`) + modo `biweekly_frequency`;
  2. Web Push nativo (VAPID + Service Worker + allowlist de endpoints + guia iOS);
  3. Status `stale` automático (2 faltas) + timeout de 7 dias em `preparing` + lembrete 24h de pedido de ajuda sem resposta;
  4. Mapa visual de presença (`Q1..Qn`) + anti-lurker pós-graça + recorte de histórico para entrantes tardios;
  5. Ritual de Encerramento em `ends_at` (abertura das cartas + Nota de Rodapé Pública com confirmação inline de revogação);
  6. Exclusão automatizada de conta (LGPD) em cascata e anonimização.

### Variáveis de Ambiente

**Desenvolvimento / Testes (`.env.development` — defaults locais não secretos):**

```bash
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_USER=local_user
POSTGRES_DB=local_db
POSTGRES_PASSWORD=local_password
DATABASE_URL=postgresql://local_user:local_password@localhost:5432/local_db
APP_URL=http://127.0.0.1:3000
EMAIL_SMTP_HOST=localhost
EMAIL_SMTP_PORT=1025
EMAIL_FROM="Aliança <avisos@alianca.local>"
MAILPIT_API_URL=http://localhost:8025
```

O runner define `APP_ENV=test` e um `TEST_RUN_ID` aleatório para o servidor de produção local usado nos E2E. Somente esse perfil e o desenvolvimento local permitem HTTP e SMTP em loopback. Na Vercel e em produção, use a origem HTTPS da implantação em `APP_URL`, configure o Resend e deixe `EMAIL_SMTP_HOST` e `EMAIL_SMTP_PORT` ausentes. Cada rota de autenticação valida a configuração em `infra/env.ts` antes de processar a requisição.

**Produção (`.env.local` / Vercel — nunca commitar):**

```bash
DATABASE_URL="postgresql://...pooler..."          # Runtime Serverless (max: 3)
DIRECT_DATABASE_URL="postgresql://...direct..."   # Exclusivo para node-pg-migrate
APP_URL="https://alianca.app"
RESEND_API_KEY="..."
EMAIL_FROM="Aliança <avisos@alianca.app>"
MIGRATIONS_SECRET="..."
CRON_SECRET="..."
```
