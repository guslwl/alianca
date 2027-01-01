# Aliança — System Design (v1.0 Enxuta e Blindada)

> [!IMPORTANT]
> Este blueprint consolidou as descobertas das duas auditorias independentes : corrigiu **todos os bugs críticos de produção** do Technical Red-Team e aplicou os cortes **Anti-Overengineering** para lançar uma **v1.0 sólida em ~2 semanas**, mantendo a evolução para a **v1.1** rastreada em GitHub Issues.

---

## 1. Stack e Topologia (v1.0)

### Decisões Fechadas

| Camada                          | Escolha                                                                                                       | Motivo                                                                                                                                                                                 |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App Fullstack**               | Next.js 16 (App Router) + React 19 + TypeScript (`strict: true`)                                              | Já configurado no repositório ([AGENTS.md](../AGENTS.md)); Server Components por padrão.                                                                                               |
| **Hospedagem**                  | Vercel                                                                                                        | Deploy simples, HTTPS automático, ótimo free-tier.                                                                                                                                     |
| **Banco de Dados**              | PostgreSQL gerenciado (Neon ou Supabase)                                                                      | Transações ACID, `CHECK` constraints e `UNIQUE PARTIAL INDEX`, **sem triggers PL/pgSQL** (regras centralizadas em `lib/domain/` + testes contra Postgres real).                        |
| **Acesso a Dados & Migrations** | `pg` (SQL parametrizado tipado) + `node-pg-migrate`                                                           | Sem ORM. Duas URLs separadas: `DATABASE_URL` (transaction pooler, `max: 3`, cache `globalThis`) para runtime e `DIRECT_DATABASE_URL` para `node-pg-migrate`.                           |
| **Validação**                   | `zod`                                                                                                         | Validação estrita na borda de Server Actions, Route Handlers e variáveis de ambiente.                                                                                                  |
| **Autenticação (v1.0)**         | **Magic Link por e-mail via Resend** + tabela `sessions` (`node:crypto`)                                      | Zero senha, zero `scrypt`, zero tela de reset, zero `username`. Resolve cadastro, login e verificação de e-mail em um único fluxo com baixíssimo atrito no celular.                    |
| **Notificações (v1.0)**         | **Resend** (E-mail transacional com **Transactional Outbox** + `Idempotency-Key`) + atalho de WhatsApp no app | 100% compatível com iOS/Android sem depurar Service Worker/VAPID na v1.0 (_Web Push fica para v1.1_).                                                                                  |
| **Agendamento (Cron)**          | **Cloudflare Workers Cron Trigger (1x/hora)** → `POST /api/cron/tick`                                         | Gratuito e **não auto-desativa** (ao contrário do GitHub Actions após 60 dias sem commit). Estado da janela é derivado de `NOW()` — o cron só processa e-mails e fechamento de ciclos. |

### Diagrama de Arquitetura

```mermaid
flowchart TB
    User["Usuario Mobile / Browser"] -->|HTTPS / Server Actions| Next["Next.js App Router (Vercel)"]
    Cron["Cloudflare Cron Trigger (1x/hora)"] -->|"POST /api/cron/tick (Bearer CRON_SECRET)"| Next

    subgraph AppCore["Camada de Aplicacao (Next.js)"]
      Next --> Auth["lib/auth (Magic Link + Cookie __Host- HttpOnly)"]
      Next --> Domain["lib/domain (Regras, BeReal, Outbox, Cron Tick)"]
      Domain --> Repo["lib/db (pg Pool max=3 + SQL Tipado)"]
    end

    Repo --> PG[("PostgreSQL (Neon / Supabase Pooled)")]
    Domain -->|"Batch + Idempotency-Key"| Resend["Resend (Magic Link, Lembretes, Faltas, Apoio)"]
```

---

## 2. Schema Relacional Enxuto (`node-pg-migrate`, 12 tabelas)

Reduzido de 18 para **12 tabelas diretas**, mantendo integridade referencial, `CHECK` constraints contra erros matemáticos e índices compostos para todas as queries quentes.

### 2.1 Usuários, Magic Link, Sessões e Rate Limit

```sql
CREATE TABLE users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
  name        TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  timezone    TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE magic_links (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT NOT NULL CHECK (email = lower(trim(email))),
  token_hash  TEXT NOT NULL UNIQUE,                 -- SHA-256 do token de 32 bytes
  redirect_to TEXT,                                 -- validado como caminho relativo /^\/(?!\/)/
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
  ends_at                TIMESTAMPTZ NOT NULL,      -- 09:00 local do ultimo dia (imutavel em lib/domain apos active)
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

## 3. Regras Críticas em `lib/domain/` (Sem Triggers PL/pgSQL)

### 3.1 Estado do Ciclo Derivado de `NOW()` (Zero atraso na abertura)

O estado efetivo de um ciclo é sempre uma função pura (`getCyclePhase(cycle, now)`):

- `now < opens_at` → `'scheduled'`
- `opens_at <= now < closes_at` → `'open'`
- `closes_at <= now < grace_ends_at` → `'grace'`
- `now >= grace_ends_at` → `'closed'`

O cron **não precisa** rodar às 18:00 exatas para o usuário conseguir enviar seu check-in — a janela abre no segundo exato pelo relógio, e as fronteiras `opens_at` / `closes_at` / `grace_ends_at` são calculadas ancoradas no _wall-clock_ do fuso IANA validado (`Intl.supportedValuesOf('timeZone')`), imunes a Horário de Verão (DST).

### 3.2 Blindagem de Privacidade, BeReal e Autorização

1. **Guardas explícitos por recurso:**
   - `requireActiveMember(userId)`: exige `group_members.status = 'active'` (membro `preparing` **não** acessa mural, metas nem pedidos de ajuda).
   - `requireGoalOwner(memberId, goalId)`: garante que `submitCheckIn` e edições só alteram metas ativas do próprio usuário.
   - **Nunca usar `SELECT *` em Server Components:** DTOs separados (`OwnerGoalDTO` vs `PublicGoalDTO`) evitam serialização acidental de `private_notes`, `hope_note` ou `letter_content` no payload RSC (`__next_f`).
2. **Projeção do Mural (`getCycleMural`) — Correção da Colisão C4:**
   - Se o ciclo está `open` ou `grace` e o viewer ainda **não** enviou check-in:
     - Retorna cabeçalhos de presença + **somente** `check_in_entries` onde `status = 'stuck' AND requested_help = TRUE`;
     - Comentários visíveis no estado velado são filtrados estritamente por **`check_in_entry_id = helpEntry.id`** — comentários feitos sobre outras metas do mesmo check-in jamais vazam.
   - Se o viewer já enviou (ou o ciclo fechou): retorna o mural completo.
3. **Projeção da Aba Grupo (`getGroupOverview`) — Zero Snapshot Complexo:**
   - Membros sempre ordenados por `joined_at ASC`.
   - Se existe ciclo `open | grace` no qual o viewer (elegível) ainda não enviou check-in, a aba Grupo exibe a Meta Âncora de cada amigo **sem os números/barras atualizados**, mostrando _"Atualizado após seu check-in"_ — eliminando qualquer vazamento pré-desbloqueio sem criar tabelas temporais.
4. **Edição Pós-Envio Simplificada:**
   - O usuário pode editar livremente seu check-in (textos, valores e marcos recém-marcados) **enquanto o ciclo estiver em `open` ou `grace`**, gravando `check_ins.edited_at = NOW()` (selo `"Editado"`). Quando `now >= grace_ends_at`, o check-in congela definitivamente.
5. **Serialização contra Race Conditions (`FOR UPDATE`):**
   - Aceitar convite (`<= 8` membros em `preparing | active`), iniciar grupo e sair do grupo adquirem `SELECT id FROM groups WHERE id = $1 FOR UPDATE`.
   - Criar meta (`<= 5` metas ativas) adquire `SELECT id FROM group_members WHERE id = $1 FOR UPDATE`.
   - Em `leaveGroup`: marca o membro como `left` **primeiro** e, se era `owner`, promove o membro `active` mais antigo (evitando colisão em `uq_group_single_owner`).

---

## 4. Cron 1x/hora + Transactional Outbox (`/api/cron/tick`)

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
   - Envia via **Resend Batch API** passando `Idempotency-Key: dedupe_key` (zero duplicidade mesmo em timeout de rede).
   - Em erro `429`/`5xx`, incrementa `attempts` com backoff exponencial (até 5 tentativas); em sucesso, marca `status = 'sent', sent_at = NOW()`.
   - **Privacidade nos templates:** nenhum assunto ou preview de e-mail recebe `goal.title`.

---

## 5. Estrutura de Pastas (Next.js App Router)

```text
.
├── app/
│   ├── layout.tsx                   # Newsreader + Plus Jakarta Sans (next/font), Light/Dark automático
│   ├── globals.css                  # Tokens CSS ("Caderno de Confiança")
│   ├── manifest.ts                  # Web App Manifest (PWA instalável básico)
│   ├── (auth)/
│   │   ├── login/page.tsx           # Entrada por Magic Link (e-mail)
│   │   ├── auth/verify/route.ts     # Consome token Magic Link -> seta cookie __Host-alianca_session
│   │   └── convite/[token]/page.tsx # OG metadata genérica (sem PII) + aceite + Termo da Aliança
│   ├── (app)/
│   │   ├── layout.tsx               # Shell autenticado + navegação inferior (4 abas)
│   │   ├── onboarding/page.tsx      # Termo + Meta Âncora + Carta Lacrada + Nota de Esperança
│   │   ├── mural/page.tsx           # Quinzena atual + BeReal + pedido de apoio + sheet de Check-in
│   │   ├── metas/page.tsx           # Metas SMART + Notas pessoais inline + criação
│   │   ├── grupo/page.tsx           # Integrantes + Meta Âncora + convite regenerável + saída limpa
│   │   └── capsula/page.tsx         # Selo da carta lacrada + Nota de Esperança ("Revelar para editar")
│   └── api/
│       └── cron/tick/route.ts       # Worker 1x/hora (lease + outbox)
├── components/                      # Componentes compartilhados do Design System (unslop-ui)
├── infra/
│   └── migrations/                  # Migrations SQL do node-pg-migrate
├── lib/
│   ├── db/                          # Pool pg (max: 3, globalThis) + withTransaction()
│   ├── auth/                        # magic-link.ts, session.ts (__Host- cookie), rate-limit.ts
│   ├── domain/                      # groups.ts, goals.ts, checkins.ts, cycles.ts, cron.ts
│   ├── notifications/               # Resend outbox + templates tipados sem título de meta
│   └── env.ts                       # Validação Zod (DATABASE_URL, DIRECT_DATABASE_URL, RESEND_API_KEY, CRON_SECRET, APP_URL)
└── docs/                            # PRODUCT_GUIDELINES.md, DESIGN_SYSTEM.md, SYSTEM_DESIGN.md
```

---

## 6. Escopo v1.0 vs. Backlog v1.1 (GitHub Issues)

- **v1.0 (Lançamento Enxuto — ~2 semanas):** Magic Link + Grupo (`draft → active`, convite regenerável, saída limpa + sucessão) + Onboarding (Termo, Meta Âncora, Carta Lacrada, Nota de Esperança) + Metas SMART (Numérico sobe/desce + Marcos 2–10 + `private_notes` + `why_is_public`) + Check-in Quinzenal (`NOW()`, memória 14d, 4 estados, edição livre na janela) + Mural (BeReal + exceção de ajuda isolada por `check_in_entry_id`, reações, comentários, WhatsApp) + Aba Grupo enxuta + Aba Cápsula (lacrada + Nota de Esperança) + Cron 1x/hora com Outbox/Resend + Testes Vitest contra Postgres real.
- **v1.1 (Registrado em GitHub Issues após validar 2 quinzenas com grupos reais):**
  1. Recalibração mensal do `M` (ciclos pares, marcos pendentes editáveis/reordenáveis, `goal_events`) + modo `biweekly_frequency`;
  2. Web Push nativo (VAPID + Service Worker + allowlist de endpoints + guia iOS);
  3. Status `stale` automático (2 faltas) + timeout de 7 dias em `preparing` + lembrete 24h de pedido de ajuda sem resposta;
  4. Mapa visual de presença (`Q1..Qn`) + anti-lurker pós-graça + recorte de histórico para entrantes tardios;
  5. Ritual de Encerramento em `ends_at` (abertura das cartas + Nota de Rodapé Pública com confirmação inline de revogação);
  6. Exclusão automatizada de conta (LGPD) em cascata e anonimização.

### Variáveis de Ambiente (`.env.local` — nunca commitar)

```bash
DATABASE_URL="postgresql://...pooler..."          # Runtime Serverless (max: 3)
DIRECT_DATABASE_URL="postgresql://...direct..."   # Exclusivo para node-pg-migrate
APP_URL="https://alianca.app"
RESEND_API_KEY="..."
EMAIL_FROM="Aliança <avisos@alianca.app>"
CRON_SECRET="..."
```
