# Operação da v1.0

## Ambiente local

Use Node 26, npm e Docker Desktop. Com as dependências instaladas, rode `npm run services:up` e `npm run dev`. Abra [Aliança](http://127.0.0.1:3000) e consulte os links de acesso no [Mailpit](http://127.0.0.1:8025). Use duas janelas com sessões independentes para testar convites. O e-mail de desenvolvimento fica no Mailpit.

Em uma instalação nova, confira as migrações no ambiente local com `GET /api/v1/migrations` e aplique as pendências com `POST /api/v1/migrations`. O servidor deve incluir as migrações do cron antes de aplicar as de histórico e exclusão. O [desenho do sistema](SYSTEM_DESIGN.md) explica o acesso autenticado em outros ambientes.

## Administração de grupo

O responsável pode arquivar manualmente um integrante que não enviou os dois últimos check-ins elegíveis encerrados, desde que não tenha voltado a participar depois disso. Uma preparação pendente por pelo menos sete dias também permite a liberação manual da vaga. A operação revalida as condições na transação, arquiva o vínculo e troca o convite. O antigo integrante conserva a carta pessoal, com abertura na data original. Distribua o novo convite apenas a quem deve entrar.

## Solicitações de exclusão

Em Grupo, abra Minha conta. A solicitação exige uma sessão autenticada e confirmação. O pedido não encerra a sessão nem apaga informações automaticamente. O titular pode cancelar enquanto aguarda análise.

A pessoa responsável pela operação deve consultar regularmente a fila no banco com acesso restrito. A consulta contém dados de contato. Não copie os resultados para logs ou canais públicos.

```sql
SELECT r.user_id, r.requested_at, u.email
FROM deletion_requests r JOIN users u ON u.id = r.user_id
ORDER BY r.requested_at;
```

1. Confirme a identidade e o escopo com o titular pelo endereço cadastrado. Explique a perda das cartas e notas.
2. Confira novamente se o mesmo pedido continua pendente antes de executar qualquer alteração. Respeite o cancelamento. Considere a transferência de liderança de grupos antes da retirada da conta.
3. Encaminhe para tratamento manual restrito, incluindo revogação das sessões, remoção dos dados pessoais e anonimização dos registros compartilhados. Revise as dependências do banco antes de qualquer exclusão em cascata.
4. Confira o resultado e comunique o titular. O vínculo da fila é removido automaticamente se a linha do usuário for excluída. Não há processamento automático de exclusão na v1.0.

## Verificação de lançamento

- Executar o build, lint, formatação e testes contra a árvore integrada.
- Conferir as migrações, o domínio do remetente, a origem HTTPS da aplicação e a entrega de um link de acesso em ambiente de homologação.
- Configurar o Worker de hora em hora e conferir a fila de notificações conforme a documentação de cron do backend. Não compartilhar credenciais entre ambientes.
- Validar o fluxo de convite, check-in e abertura da carta em dispositivos reais antes de liberar ao público.
