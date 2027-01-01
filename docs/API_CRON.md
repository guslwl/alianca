# API de cron e transactional outbox

O agendamento usa um Cloudflare Worker Cron Trigger (`workers/cron-trigger/`) disparado uma vez por hora contra `POST /api/v1/cron/tick`. A rota não depende de cookies de sessão nem do cabeçalho `Origin`.

## Endpoint

| Método e rota            | Resultado                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/cron/tick` | Adquire lease distribuído em `cron_locks`, executa a Fase A (SQL) e drena a `notification_outbox` dentro do limite de 20s. |

### Autenticação

Envie `Authorization: Bearer <CRON_SECRET>`. A validação usa `timingSafeEqual` sobre os hashes SHA-256 e não possui bypass para localhost.

- `503` quando `CRON_SECRET` não está configurado.
- `401` (com `WWW-Authenticate: Bearer`) quando o cabeçalho está ausente, malformado ou inválido.
- `200` com `Cache-Control: no-store` contendo apenas contagens operacionais (ou `{ "ok": true, "skipped": true }` quando outro tick detém o lease ativo).
- `500` em erro inesperado (sem expor segredos ou dados pessoais).

### Resposta de sucesso

```json
{
  "ok": true,
  "skipped": false,
  "enqueued": {
    "cycle_open": 4,
    "cycle_grace": 1,
    "cycle_missed_digest": 0,
    "cycle_zero_submissions": 0
  },
  "cycles_closed": 0,
  "cycles_scheduled": 0,
  "cleaned": {
    "sessions": 2,
    "magic_links": 5,
    "rate_limits": 1
  },
  "outbox": {
    "claimed": 5,
    "sent": 5,
    "retried": 0,
    "failed": 0
  }
}
```

## Execução do tick

1. **Lease distribuído (`cron_locks`)**: grava `lock_name = 'cron_tick'` com expiração de 4 minutos via `ON CONFLICT ... WHERE locked_until <= statement_timestamp()` e libera apenas se `owner_id` coincidir. Compatível com PgBouncer em transaction pooling.
2. **Fase A (SQL puro, sem I/O externo, teto de 10s para fechamentos)**:
   - Encerra até 100 grupos com `ends_at <= statement_timestamp()` por execução e arquiva seus vínculos atuais na mesma transação. Grupos bloqueados ficam para outra execução. O encerramento independe do processamento do último ciclo.
   - Reaproveita uma única conexão não transacional para o lease, as consultas de enfileiramento e a limpeza.
   - `cycle_open`: enfileira avisos para integrantes ativos elegíveis enquanto `opens_at <= NOW() < closes_at` e o grupo está ativo antes de `ends_at` (`dedupe_key = "open:{cycle_id}:{user_id}"`).
   - `cycle_grace`: enfileira o aviso final para elegíveis sem check-in enquanto `closes_at <= NOW() < grace_ends_at` (`dedupe_key = "grace:{cycle_id}:{user_id}"`).
   - Fechamento de graça (`grace_ends_at <= NOW() AND closed_processed_at IS NULL`): processa até 100 ciclos em transações isoladas (travando `groups` `FOR SHARE` antes de `check_in_cycles` `FOR UPDATE`), grava `closed_processed_at`, valida `ends_at > NOW()` antes de chamar `scheduleNextCycle` e evita cascata pós-queda (só envia avisos de fechamento se o ciclo encerrou nas últimas 48h e a próxima janela ainda estiver no futuro):
     - Com `0` check-ins no ciclo, enfileira `cycle_zero_submissions` para os elegíveis e suprime o digest de faltas.
     - Com ao menos `1` check-in e faltas entre elegíveis, enfileira `cycle_missed_digest` apenas para os integrantes elegíveis que não faltaram.
   - Limpeza: remove linhas expiradas há mais de 7 dias em `sessions`, `magic_links` e `rate_limits` em um único CTE gravável; falhas de limpeza são registradas sem bloquear a Fase B.
3. **Fase B (dispatcher da outbox, budget restante até 20s)**:
   - Utiliza índices parciais separados (`idx_outbox_pending` e `idx_outbox_processing`) e um token de fencing `lock_owner` (UUID) em todas as atualizações de `processing`.
   - Antes do claim, marca como `failed` (`max_attempts_exceeded`) linhas `processing` com lease vencido que já atingiram 5 tentativas (proteção contra poison pills).
   - Faz claim em autocommit (sem transação aberta) de até 25 linhas com `FOR UPDATE SKIP LOCKED`, lease de 2 minutos (`status = 'processing'`) e incremento atômico `attempts = attempts + 1`.
   - Antes de enviar, descarta como `failed` (`expired_before_send`) avisos `cycle_open` após `closes_at` e `cycle_grace` após `grace_ends_at`.
   - Revalida o vínculo ativo do destinatário com o grupo do ciclo e o endereço de e-mail. Registros sem vínculo válido, incluindo os criados antes da migração de contexto, recebem `recipient_ineligible_before_send`. Se já houver check-in, o lembrete `cycle_grace` recebe `check_in_submitted_before_send`.
   - Reutiliza uma conexão não transacional durante o lote e envia cada e-mail individualmente via `infra/email.ts` usando `dedupe_key` como `Idempotency-Key` no Resend (sem API de batch, garantindo isolamento de falha e idempotência por linha).
   - Separa o envio da atualização de status no banco: se o envio concluir e o `UPDATE` falhar, registra apenas `{ name, code }` e segue o lote sem marcar o e-mail como `failed`.
   - Em `429`, respeita o header `Retry-After` numérico (limitado entre 60s e 3600s), devolve o restante do lote para `pending` (`attempts = GREATEST(0, attempts - 1)`) e encerra o tick.
   - Demais falhas transitórias (SMTP, rede, timeout, HTTP `408` ou `>= 500`) sofrem backoff exponencial (`min(60, 2^tentativas)` minutos) até 5 tentativas; erros permanentes (`4xx`) marcam `status = 'failed'`.

## Privacidade e pedidos de apoio

- Nenhum template de e-mail da outbox aceita ou inclui `goal.title`.
- Todos os textos dinâmicos (`group_name`, `requester_name`, `missed_names`) têm caracteres de controle/BiDi sanitizados e recebem escape HTML junto com as URLs.
- Pedidos de apoio (`help_request`) gerados em `POST`/`PATCH /api/v1/groups/:id/cycles/:cycleId/check-in` são inseridos na `notification_outbox` dentro da mesma transação do check-in e despachados após o commit em modo best-effort (orçamento de 8s). Falhas temporárias permanecem `pending` para o próximo tick.

## Reprocessamento manual (incidentes 401/403 no Resend)

Se uma chave `RESEND_API_KEY` inválida ou domínio não verificado marcar envios como `failed` com `EmailDeliveryError: resend_http_401` ou `EmailDeliveryError: resend_http_403`, corrija a configuração e reenfileire manualmente:

```sql
UPDATE notification_outbox
SET status = 'pending',
    attempts = 0,
    next_retry_at = NOW(),
    lock_owner = NULL,
    locked_until = NULL,
    last_error = NULL
WHERE status = 'failed'
  AND last_error IN (
    'EmailDeliveryError: resend_http_401',
    'EmailDeliveryError: resend_http_403'
  );
```

## Operação do Worker (Cloudflare)

O diretório `workers/cron-trigger/` não possui dependências npm externas.

1. Configure os segredos no Cloudflare Workers:
   - `APP_URL`: origem HTTPS pública da aplicação sem caminho, query ou credenciais (ex.: `https://alianca.app`). O worker usa `redirect: "manual"` e falha em respostas `3xx`.
   - `CRON_SECRET`: mesmo segredo configurado na aplicação Next.js.
2. Publique o worker com `wrangler deploy` a partir de `workers/cron-trigger/`.
3. A variável `CRON_SECRET` também deve estar configurada no ambiente de servidor da Vercel/Next.js (por exemplo, 32 bytes aleatórios em hexadecimal).
4. Se a resposta `200` indicar `outbox.failed > 0`, o worker registra um `console.warn` com a contagem para acompanhamento operacional.
