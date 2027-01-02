# API de metas, cápsula, ciclos e check-ins

Todas as rotas usam o prefixo `/api/v1` e exigem o cookie de sessão. Envie `Origin` igual à origem de `APP_URL` nas mutações e `Content-Type: application/json` quando houver corpo. O limite do corpo JSON é 128 KiB.

| Método e rota                                             | Resultado                                                                                                                                                                                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /groups/:id/goals`                                   | Lista as metas dos integrantes ativos em ordem neutra (opcional `?member_id=`). Aplica projeção de privacidade (`private_notes`, `why_is_public`) e véu BeReal durante ciclos abertos/graça.   |
| `POST /groups/:id/goals`                                  | Cria meta secundária (ou nova âncora quando não houver âncora ativa), respeitando o teto de 5 metas ativas. Retorna `201` com `goal`.                                                          |
| `GET /groups/:id/goals/:goalId`                           | Consulta uma meta do grupo com a mesma projeção de privacidade e véu BeReal.                                                                                                                   |
| `PATCH /groups/:id/goals/:goalId`                         | Atualiza a própria meta (`title`, `deadline_at`, `unit`, `why_context`, `why_is_public`, `private_notes`, `status: "archived" \| "completed"`, ou `is_anchor: true` para promoção).            |
| `GET /groups/:id/capsule`                                 | Retorna o estado da Cápsula do Tempo do próprio integrante (`letter_sealed_at`, `ends_at`, `letter_unlocked`, `letter_content` só após `ends_at`, `has_hope_note`; `?reveal_hope_note=true`).  |
| `PATCH /groups/:id/capsule`                               | Atualiza ou limpa (`null`) a `hope_note` do próprio integrante ativo antes de `ends_at`. Rejeita qualquer tentativa de alterar a carta lacrada.                                                |
| `GET /groups/:id/cycles`                                  | Lista os ciclos quinzenais do grupo com fase derivada de `NOW()` (`scheduled`, `open`, `grace`, `closed`) e `viewer_submitted`.                                                                |
| `GET /groups/:id/cycles/:cycleId/check-in`                | Devolve o formulário da quinzena: metas elegíveis, marcos, último compromisso válido (`previous_commitment`) e check-in já enviado (se houver).                                                |
| `POST /groups/:id/cycles/:cycleId/check-in`               | Envia o check-in da quinzena durante `open` ou `grace` (`201`). Atualiza progresso numérico, marcos concluídos, passes de respiro e envia e-mail de apoio sem `goal.title`.                    |
| `PATCH /groups/:id/cycles/:cycleId/check-in`              | Edita o próprio check-in enquanto `open` ou `grace`, marcando `edited_at` e reconciliando passes, valores numéricos, marcos e conclusões (respeitando o teto de 5 metas ativas).               |
| `GET /groups/:id/cycles/:cycleId/mural`                   | Retorna o mural da quinzena com presença neutra, trava BeReal, exceção seletiva para `stuck` com `requested_help: true` e comentários isolados por `check_in_entry_id`.                        |
| `POST /groups/:id/check-ins/:checkInId/reactions`         | Adiciona reação (`apoio`, `forca`, `olho`) respeitando a trava BeReal e o encerramento do grupo (`201`).                                                                                       |
| `DELETE /groups/:id/check-ins/:checkInId/reactions/:kind` | Remove a própria reação do check-in enquanto o grupo estiver ativo.                                                                                                                            |
| `POST /groups/:id/check-ins/:checkInId/comments`          | Publica comentário curto (1 a 600 caracteres, até 200 por check-in). Enquanto o mural estiver velado, exige `check_in_entry_id` de uma entrada com `status: "stuck"` e `requested_help: true`. |

## Regras e privacidade

- **Meta âncora**. Na v1.0, após o início do grupo, mudar `title`, `deadline_at` ou `unit` retorna `409`, inclusive no pedido de promoção de uma secundária. Reenviar os mesmos valores é permitido. Notas e visibilidade continuam editáveis.

- **`private_notes`**: nunca sai da query SQL para terceiros, nem para o responsável pelo grupo.
- **`why_context`**: só é retornado para colegas quando `why_is_public` é `true` e o mural/meta não está velado.
- **Véu BeReal**: enquanto houver um ciclo em `open` ou `grace` sem envio do leitor (priorizado sobre eventuais ciclos futuros agendados), as metas de colegas retornam apenas `{ id, group_member_id, is_anchor, title, veiled: true }` e o mural retorna apenas cabeçalhos de presença + entradas `stuck` com `requested_help: true` + comentários criados como resposta àquele pedido de apoio (`is_help_reply`).
- **Edição de check-in e metas em janela aberta**:
  - Arquivar ou concluir via `PATCH /groups/:id/goals/:goalId` uma meta já incluída no check-in de uma janela `open`/`grace` retorna `409` (a alteração de conclusão deve ser feita no próprio `PATCH /check-in`).
  - No `PATCH /check-in`, omitir `completed_milestone_ids` preserva os marcos já marcados nesta quinzena; enviar um array (inclusive `[]`) substitui os marcos marcados nesta quinzena sem alterar marcos de ciclos anteriores.
- **Cápsula do Tempo**: `letter_content` só sai da query quando `NOW() >= groups.ends_at`. Ex-integrantes que saíram após lacrar a carta mantêm acesso à própria carta após `ends_at`.
- **E-mail de pedido de apoio**: enviado aos demais integrantes ativos uma única vez por entrada (`help_notified_at`) ao marcar `status: "stuck"` com `requested_help: true`, sempre omitindo o título específico da meta no assunto e no corpo.
