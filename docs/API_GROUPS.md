# API de grupos e onboarding

Todas as rotas usam o prefixo `/api/v1` e exigem o cookie de sessão. Envie `Origin` igual à origem de `APP_URL` nas mutações e `Content-Type: application/json` quando houver corpo. O limite do corpo JSON é 128 KiB. Apenas a criação de grupo e a conclusão do onboarding recebem corpo.

`GET /user` devolve `user` e `membership`. O vínculo é `null` ou contém `id`, `group_id`, `role`, `status` e `first_eligible_cycle_number`. Use `group_id` no lugar de `:id`. O identificador do vínculo é diferente do identificador do usuário.

| Método e rota                   | Resultado                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /groups`                  | Cria o grupo em `draft` e o criador como `owner` em `preparing`. Retorna `201` com `group`, `membership` e `invite_code`.                                                                                                            |
| `GET /groups/:id/invite`        | Retorna `invite_code` ao responsável pelo grupo.                                                                                                                                                                                     |
| `POST /groups/:id/invite`       | Gera outro `invite_code` e invalida o anterior. Exclusivo do responsável.                                                                                                                                                            |
| `GET /invites/:token`           | Consulta o grupo sem entrar. Use o `invite_code` no lugar de `:token`. A resposta omite a lista de integrantes.                                                                                                                      |
| `POST /invites/:token`          | Entra em preparação. Retorna `201` com `group` e `membership`.                                                                                                                                                                       |
| `GET /groups/:id/onboarding`    | Devolve `group`, `name` e `membership` para o próprio integrante em preparação.                                                                                                                                                      |
| `POST /groups/:id/onboarding`   | Ativa o integrante. Retorna `membership` e `anchor_goal_id`.                                                                                                                                                                         |
| `GET /groups/:id`               | Integrantes ativos recebem `group` e `members` por ordem de ingresso. Cada integrante aparece com o ID do vínculo, nome, papel e estado.                                                                                             |
| `POST /groups/:id/start`        | O responsável inicia o grupo com pelo menos dois integrantes prontos. Retorna `group` com `status: "active"` e `started_at`.                                                                                                         |
| `DELETE /groups/:id`            | O responsável cancela o grupo em rascunho e libera todos os vínculos.                                                                                                                                                                |
| `DELETE /groups/:id/membership` | O integrante sai. Se o responsável sair, o integrante ativo mais antigo assume e o convite muda. Sem ativos, assume o mais antigo em preparação. Um grupo vazio é cancelado se ainda era rascunho ou encerrado se já havia iniciado. |

A prévia e o aceite do convite exigem uma conta sem vínculo vigente. Em rascunhos sem tempo para a primeira janela, a API bloqueia a consulta e a renovação do código, a prévia, o ingresso e o lacre. A saída e o cancelamento continuam disponíveis.

## Criar um grupo

```json
{
  "name": "Leituras do ano",
  "user_name": "Ana",
  "timezone": "America/Sao_Paulo",
  "ends_at": "2027-12-31"
}
```

O nome do grupo tem de 2 a 60 caracteres. Informe `user_name` se a conta ainda estiver sem nome. O fuso padrão é `America/Sao_Paulo`. As datas de entrada usam `AAAA-MM-DD` às 9h locais e as respostas trazem instantes em UTC. Sem `ends_at`, o grupo termina em 31 de dezembro do ano local corrente. Em dezembro, o padrão passa a ser a mesma data do ano seguinte.

A criação e o início verificam se cabe uma janela de check-in com prorrogação e mais 48 horas até o encerramento. Essas rotas não alteram o prazo após a criação.

A partir de `ends_at`, `GET /user` deixa de retornar o vínculo como atual. Integrantes ativos ou em preparação podem criar outro grupo ou aceitar um convite imediatamente, mesmo antes do cron. A primeira dessas operações ou o cron marca o grupo iniciado como `completed` e o rascunho vencido como `canceled`. Os vínculos restantes passam a `archived` sem registrar saída voluntária. Cada autor mantém acesso à própria carta pela rota da cápsula do grupo anterior.

## Concluir o onboarding

Ao abrir o formulário, guarde o `membership.id` recebido de `GET /groups/:id/onboarding`. Envie esse mesmo valor como `membership_id` ao concluir. Se o vínculo mudar, descarte o formulário antigo e solicite nova confirmação antes de enviar dados privados.

```json
{
  "membership_id": "dd7a817f-4359-44ac-8137-64ae0c412b34",
  "name": "Bia",
  "terms_accepted": true,
  "anchor_goal": {
    "title": "Ler doze livros",
    "measurement_type": "numeric",
    "direction": "increase",
    "baseline_value": 0,
    "target_value": 12,
    "unit": "livros",
    "why_context": "Voltar a ler por prazer",
    "why_is_public": false,
    "private_notes": "Reservar meia hora depois do jantar."
  },
  "letter_content": "Quero lembrar dos livros que me fizeram mudar de ideia.",
  "hope_note": "Comece com uma página."
}
```

O nome é obrigatório se ausente no perfil. A carta exige de 20 a 10.000 caracteres. A nota de esperança é opcional e aceita até 2.000 caracteres. A unidade aceita até 40 caracteres, o motivo até 2.000 e as notas pessoais até 5.000. Uma única transação salva o aceite, cria a meta, lacra a carta e ativa o vínculo. Não há consulta da carta nem da nota nessas rotas.

Metas numéricas aceitam `increase` ou `decrease` e até duas casas decimais. O valor atual começa no valor inicial. Para uma meta por etapas, substitua `anchor_goal` pelo objeto a seguir, com 2 a 10 marcos na ordem desejada.

```json
{
  "title": "Publicar um livro",
  "measurement_type": "milestones",
  "milestones": ["Escrever", "Revisar", "Publicar"]
}
```

Ambos os formatos admitem `deadline_at` futuro até o encerramento do grupo, `why_context`, `why_is_public` (padrão `false`) e `private_notes`. O prazo padrão é o do grupo.

O vínculo em preparação ainda não tem quinzena elegível. Quem conclui em rascunho entra na primeira. Para quem conclui depois do início, a API calcula a próxima quinzena completa em períodos de 14 dias no horário local a partir de `started_at`. As fronteiras locais são convertidas em instantes antes da comparação. Em uma hora repetida, vale o horário padrão. A rota de início registra o instante de início e agenda o primeiro ciclo em `check_in_cycles`.

## Erros

- `400` para dados inválidos ou ausência de `membership_id` no onboarding.
- `401` para sessão ausente ou inválida.
- `403` para origem ou permissão incompatível, inclusive quando a sessão já tem vínculo vigente ao consultar ou aceitar um convite.
- `404` para convite inválido, revogado, vencido ou de rascunho sem janela viável.
- `409` para grupo cheio, colisão de vínculos durante entradas simultâneas, vínculo diferente do formulário, início sem dois integrantes prontos ou tentativa de lacre ou gestão de convite em rascunho sem janela viável.
- `413` para corpo JSON acima de 128 KiB, inclusive em envios sem `Content-Length`.
- `415` para formato diferente de JSON nas rotas que recebem dados.
