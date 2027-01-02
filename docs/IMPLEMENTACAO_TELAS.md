# Implementação das telas do Aliança

Cada fatia entrega um fluxo utilizável nos temas claro e escuro. Os números correspondem às pranchetas da [versão C para a v1.0](https://design.penpot.app/?screen=workspace&team-id=af0d4999-2a12-80e9-8009-3016853abdf5&file-id=48990264-9594-81a5-8009-301769b67af8&page-id=478079c7-4a61-80a3-8009-301d64520a7c).

| Fatia                              | Entrega                                                                       | Critério de aceite                                                                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Metas (12 a 15, 23 a 25)        | Lista, cadastro numérico e por etapas, motivo, notas, arquivamento e promoção | Um integrante gerencia suas metas sem receber dados de colegas. A sexta meta é bloqueada. Só há promoção sem outra âncora ativa.               |
| 2. Entrada e grupo (20)            | Login, convite, criação, termo, preparação, início e saída                    | Duas contas novas chegam ao primeiro ciclo sem usar a API manualmente. O painel respeita o papel de cada integrante e o bloqueio do progresso. |
| 3. Cápsula (16 a 19)               | Carta e nota de esperança integradas à preparação                             | A carta lacrada não chega ao navegador antes do encerramento. A nota exige revelação explícita fora do check-in.                               |
| 4. Mural e check-in (01 a 11, 22)  | Janela, memória, estados por meta, envio único e edição                       | Todas as metas elegíveis entram no envio. O mural mostra apenas os pedidos de apoio até o desbloqueio.                                         |
| 5. Histórico e apoio (02 a 04, 21) | Presença, prorrogação, comentários, reações e lembrete por WhatsApp           | Cada resposta antes do desbloqueio fica vinculada ao pedido visível. O grupo pode consultar ciclos anteriores.                                 |

Na entrada, reutilizar os campos da meta âncora e da carta. O envio de preparação salva o aceite, a âncora, a carta e a nota juntos. Ativar os destinos da navegação à medida que suas rotas ficarem disponíveis. Cobrir cada rota com Next.js e PostgreSQL reais.

## v1.1

Manter as [pranchetas da v1.1](https://design.penpot.app/?screen=workspace&team-id=af0d4999-2a12-80e9-8009-3016853abdf5&file-id=48990264-9594-81a5-8009-301769b67af8&page-id=478079c7-4a61-80a3-8009-301d64533345) separadas. O roteiro em [Diretrizes de produto](PRODUCT_GUIDELINES.md) reserva para essa versão a nota pública e sua revogação, o ritual coletivo, a recalibração, a frequência quinzenal, o mapa de presença, pausas, notificações web e exclusão de conta.
