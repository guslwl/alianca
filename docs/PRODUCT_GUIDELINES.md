# Aliança — Diretrizes de Produto e Desenvolvimento

> [!IMPORTANT]
> Este documento é a referência central de produto para decisões de UX, modelagem de domínio, copywriting e escopo do **Aliança**. Esta versão já incorpora as **20 resoluções de casos de borda e 5 colisões** levantadas na auditoria adversarial .

---

## 1. Visão e Posicionamento

**Aliança** é um aplicativo web (PWA) de responsabilidade compartilhada para pequenos grupos acompanharem suas metas anuais (no modelo **SMART**) por meio de **check-ins quinzenais sincronizados**.

### Proposta de Valor

- **O que resolve:** A distância entre definir metas em janeiro e sustentar execução real ao longo do ano — transformando objetivos anuais em ciclos curtos de 14 dias com acompanhamento mensurável e testemunho social.
- **Onde se posiciona:** Um espaço **calmo, assíncrono e adulto** para metas de médio/longo prazo. Não é um _habit tracker_ diário ruidoso, não é um RPG gamificado e não usa punições financeiras.

### Princípios Comportamentais (Base Científica)

As regras do Aliança se apoiam em evidências de psicologia comportamental aplicadas a metas:

1. **Registro escrito + reporte social (_Harkin et al., 2016_; _Matthews, 2007_):** Monitorar progresso gera muito mais resultado quando é escrito e reportado a outras pessoas. O motor do check-in é confrontar _o que eu prometi há 14 dias_ com _o que eu realmente fiz_.
2. **Accountability de apoio, não de vigilância (_Supportive Accountability_, _Mohr et al., 2011_):** A cobrança entre pares só sustenta adesão quando há **acordo explícito prévio**, **reciprocidade** e **tom benevolente**. Cobrança punitiva ou humilhante dispara a **espiral de vergonha** — o usuário que atrasou sente desconforto ao abrir o app e dá _ghosting_.
3. **Ações concretas > declarações de identidade (_Gollwitzer et al., 2009_):** Anunciar intenções vagas ("vou virar maratonista") gera gratificação prematura e reduz esforço. O Aliança prioriza metas **SMART** com métrica clara (**M**) e passos concretos de 14 dias.
4. **Foco radical (_Dalton & Spiller, 2012_):** Excesso de metas simultâneas dilui energia e aumenta procrastinação. Limitar o número de metas protege a execução.
5. **Realismo sem abandono (_What-the-hell effect_):** Quando uma meta anual se torna irreal no meio do ano, impedir qualquer ajuste leva ao abandono total; por outro lado, ajustar sem critério esvazia o compromisso. A **recalibração mensal do M com histórico público** equilibra flexibilidade com responsabilidade.
6. **Continuidade com o eu do futuro e proteção contra a lacuna de empatia (_Hershfield_; _Loewenstein_):** Registrar uma mensagem pessoal no pico de clareza inicial (Carta Lacrada + Nota de Esperança) cria uma âncora emocional para o encerramento do ciclo e resgata sentido nos dias em que o usuário trava.
7. **Resgate rápido sem fadiga de alarme:** Quem falta 1 check-in ainda pode ser resgatado; após 2 faltas seguidas (~1 mês), o sistema pausa alertas automaticamente para proteger o grupo e a saúde dos canais.

---

## 2. Regras de Domínio e Mecânicas Core

### 2.1 Grupos, Ciclo de Vida, Governança e Saída Limpa

- **Participação (MVP):** Cada usuário participa de **1 grupo ativo por vez** (mantém o foco; a modelagem de banco deve manter tabela de associação preparada para múltiplos grupos no futuro).
- **Tamanho do grupo:** Recomendado de **2 a 6 membros** (limite rígido de **8 membros**) para preservar intimidade, leitura mútua e evitar o _efeito espectador_.
- **Data de encerramento (`ends_at`):** Definida na criação do grupo — padrão **31 de dezembro do ano corrente** (ou 12 meses corridos se criado perto do fim do ano).
  - **Imutabilidade:** `ends_at` torna-se **estritamente imutável no backend** assim que o grupo inicia (ou a 1ª carta é lacrada), impedindo qualquer antecipação para espiar cartas.
  - **Margem de fechamento:** O último ciclo quinzenal (incluindo período de graça) deve sempre encerrar **pelo menos 48 horas antes de `ends_at`**, garantindo que o Ritual de Encerramento nunca atropele o último check-in.
- **Bootstrap do grupo ("Iniciar Aliança"):**
  - O grupo nasce em estado `draft` (pré-início), sem disparar cobranças.
  - O criador dispara explicitamente **"Iniciar Aliança"** quando houver **ao menos 2 membros com onboarding completo** (Termo aceito + Meta Âncora + Carta lacrada), dando início ao ciclo `#1`.
  - Antes do início, o criador pode **cancelar o grupo** livremente.
- **Entrada tardia e estado `Em preparação`:**
  - Quem entra via convite após o início do grupo fica no status `preparing` (**Em preparação**): não vê o mural e não entra na contagem de faltas.
  - Tem **prazo de até 7 dias** para concluir o onboarding completo (Termo + Meta Âncora + Carta lacrada); caso não conclua no prazo, a vaga expira automaticamente (evitando "limbo eterno" ocupando slot).
  - Ao concluir, torna-se `active`, passa a participar **a partir do próximo ciclo completo** e **visualiza histórico somente a partir da sua data de ingresso** (protegendo a intimidade de relatos anteriores).
- **Onboarding com acordo explícito ("Termo da Aliança"):** Ao entrar, o membro aceita formalmente a cadência quinzenal, a autorização para alerta de ausência ao grupo, a publicidade de recalibrações/arquivamentos e o compromisso de apoio respeitoso.
- **Governança, Convites e Sucessão:**
  - O **link de convite** pode ser **revogado/regenerado** pelo criador a qualquer momento.
  - **Saída voluntária limpa** e **arquivamento de inativos** pelo criador fazem parte do **MVP** (impedindo cárcere lógico na trava de 1 grupo ativo).
  - **Sucessão automática:** Se o criador sair do grupo, a liderança/administração é transferida **automaticamente para o membro ativo mais antigo**.

### 2.2 Estrutura de Metas Anuais (Modelo SMART)

Cada participante ativo mantém de **1 a 5 metas ativas** no ciclo anual:

| Tipo                  | Quantidade                | Regras                                                                                                                                                                                                                                                                                                                                                            |
| :-------------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Meta Âncora**       | 1 (obrigatória no início) | **Inarquivável e indeletável.** Representa o principal compromisso do ano. Pode ser marcada como **Concluída** ou ter seu **M recalibrado** (mantendo a essência **S** intacta). Se concluída antes de `ends_at`, fica registrada como vitória e o usuário pode **promover uma secundária** ou **criar uma nova Âncora** (mantendo sempre ao menos 1 meta ativa). |
| **Metas Secundárias** | Até 4 (opcional)          | Podem ser concluídas, recalibradas no **M**, arquivadas ou substituídas ao longo do ano. **Arquivar uma meta secundária aparece como evento no mural da quinzena** (inibe "lavagem de meta").                                                                                                                                                                     |

#### Cadastro SMART Leve (3 modos de "M") e Visibilidade dos Campos

Toda meta traduz o framework **SMART** em campos enxutos, deixando explícito já na tela de criação o que fica público para o grupo e o que é privado:

- **Visível para o grupo (Obrigatórios):**
  - **S — Objetivo:** O que será alcançado, de forma clara e específica.
  - **M — Forma de medição / Alvo Mensurável:** Suporta **3 formatos**:
    1. **Numérico com valor inicial + alvo (`baseline` → `target`):** Funciona tanto para metas **crescentes** (ex.: `0 → 24 livros`, `0 → 500 km`) quanto **decrescentes / redução** (ex.: `95 kg → 80 kg`, dívida `R$ 10.000 → R$ 0`).
    2. **Etapas / Marcos:** Lista ordenada de **2 a 10 marcos verificáveis** (ex.: `5 fases` para _"Tirar certificação AWS"_ ou _"Lançar meu app"_).
    3. **Frequência por quinzena:** Alvo recorrente de ritmo (ex.: `6 treinos a cada 14 dias`, `2 aulas por quinzena`).
  - **T — Prazo:** Padrão = `ends_at` do grupo, com opção de data-alvo anterior dentro do ciclo.
- **Por que importa (`A + R`) — Opcional e opcionalmente público:** Por que essa meta importa neste ano e o que a torna realista. **Privado por padrão**, com controle explícito para o usuário escolher _"Compartilhar com o grupo"_ (editável e alterável na visibilidade).
- **Notas pessoais — Sempre privado, opcional e editável a qualquer tempo:** Espaço livre exclusivo do autor (estratégias, links, rascunhos e anotações de apoio). Nunca é exibido a outros membros nem gera eventos no histórico público da meta.
- **Transparência em edições públicas:** Editar `S`, `T` ou unidade da meta gera registro discreto no histórico público da meta; editar `Notas pessoais` ou `Por que importa` privado não gera log público.

### 2.3 Cápsula do Tempo: Carta para o Eu do Futuro & Nota de Esperança

Parte do onboarding emocional do Aliança, simples e sem frescura (estilo _FutureMe_):

| Elemento                      | Obrigatoriedade               | Privacidade                              | Ciclo de Vida e Gatilho                                                                                                                                                                                                                                                                                    |
| :---------------------------- | :---------------------------- | :--------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Carta para o Eu do Futuro** | **Obrigatória** no onboarding | **100% privada** (somente o autor)       | Pode ficar em rascunho durante `Em preparação` (prazo de 7 dias), mas **precisa ser lacrada** para ativar a participação. Após o lacre, é imutável e permanece fechada no backend até `ends_at`.                                                                                                           |
| **Nota de Rodapé Pública**    | Opcional (junto à carta)      | **Pública para o grupo** no encerramento | Recado curto opcional ao grupo, também lacrado até `ends_at`. **Pode ser revogada/apagada pelo autor a qualquer momento antes de `ends_at` mediante confirmação explícita** (ação irreversível, sem reabrir para leitura). **Descartada automaticamente** se o membro sair do grupo antes do encerramento. |
| **Nota de Esperança**         | Opcional (abaixo da carta)    | **100% privada** (somente o autor)       | Fica **oculta no dia a dia**; aparece automaticamente quando o usuário marca **"Travado"** ou ativa **"Pedir apoio ao grupo"**, e **também é exibida no Ritual de Encerramento** (para quem nunca travou). Editável nas configurações atrás de um clique explícito **"Revelar para editar"**.              |

- **Redução de atrito no onboarding:** A tela da carta oferece **2–3 perguntas-guia sutis** e mínimo curto de texto, evitando "síndrome da página em branco".
- **Encerramento e LGPD:**
  - No último dia do grupo (`ends_at`), o app notifica cada membro (PWA + e-mail) para abrir sua carta pessoal, rever sua Nota de Esperança e ler as Notas de Rodapé Públicas dos membros que permaneceram até o fim. Mesmo se um membro tiver saído antes, sua carta pessoal permanece vinculada a ele e abre em `ends_at`.
  - **Exclusão de conta (LGPD):** Apaga definitivamente carta pessoal, nota de esperança e nota de rodapé, e anonimiza registros históricos compartilhados no grupo.

### 2.4 Mecânica de Recalibração (Focada no "M" de SMART)

- **Cadência fixa e simples:** Liberada estritamente nos **ciclos pares do grupo** (`#2, #4, #6...`, ou seja, mensalmente), sem acúmulo de créditos.
- **Escopo restrito ao "M":** Ajusta alvo numérico (crescente ou decrescente), frequência quinzenal ou lista de marcos — tanto para cima quanto para baixo. A essência **S** da Meta Âncora permanece intacta.
- **Travas anti-gaming:**
  - Em metas numéricas, o novo alvo **não pode ser igual ou inferior ao progresso já alcançado** (ou superior, no caso de metas decrescentes), impedindo conclusão artificial no ato da recalibração.
  - Em metas por **marcos**, marcos já concluídos são **imutáveis** — a recalibração permite **adicionar, renomear, reordenar e remover marcos pendentes** (exigindo ao menos 1 marco pendente), registrando o diff legível no histórico público.
- **Justificativa obrigatória + Publicização integral:** Exige motivo curto; fica gravada permanentemente no **histórico público da meta** e aparece como **evento destacado no mural da quinzena**.

### 2.5 O Ritual Quinzenal (Core Loop)

- **Ritmo sincronizado e janela padrão:** Ciclos fixos de **14 dias**, com janela padrão de **sexta-feira 18h até domingo 23h59** (cobre fim de expediente útil no e-mail + fim de semana inteiro; a graça de +24h cobre toda a segunda-feira até 23h59). Datas são sempre exibidas no **fuso horário local** do usuário.
- **Adoção no celular (iOS + WhatsApp):** O onboarding inclui um **guia rápido de instalação do PWA/Web Push no iOS** (já que links do WhatsApp abrem em in-app browser e o iOS exige "Adicionar à Tela de Início"). O mural oferece ainda um **atalho opcional para enviar link de lembrete/cobrança no WhatsApp** do grupo.
- **Memória do compromisso anterior:** O formulário exibe lado a lado o que o usuário prometeu para os próximos 14 dias no check-in anterior. Se o ciclo anterior foi _Passe de Respiro_ ou _Travado_ sem novos passos, **herda o último compromisso válido** (sinalizando _"Prometido em [data]"_).
- **Atualização do "M" e estados por meta no check-in:**
  1. **Avancei / Em andamento:** Atualiza o progresso do **M**, registra passos dos últimos 14 dias e define os próximos 14 dias.
  2. **Travado:** Exibe automaticamente a **Nota de Esperança** privada (se preenchida); registra o bloqueio, micro-passo opcional e opção explícita **"Pedir ajuda / puxão de orelha ao grupo"**. Se um pedido de ajuda ficar **24h sem nenhum comentário ou reação**, o sistema envia **1 único lembrete gentil** ao grupo (previne rejeição silenciosa).
  3. **Passe de Respiro:** Consome **1 dos 3 passes fixos anuais** daquela meta (mantém o usuário presente no ritual sem culpa; usar em várias metas de uma vez fica visível no mural como freio social natural).
  4. **Concluída:** Finaliza a meta com relato de celebração.
- **Validação e edição pós-envio:**
  - Campos de texto exigem **mínimo leve (~15 caracteres)** para evitar check-in lixo (`"."`) usado apenas para desbloquear o mural.
  - Edições são permitidas com **selo visível `"Editado"`**: textos podem ser ajustados em uma janela curta (até **15 minutos** após envio), e erros numéricos do **M** podem ser corrigidos a qualquer momento com registro no histórico.

### 2.6 Desbloqueio Mútuo e Interação Social

- **Regra de desbloqueio (estilo BeReal):** Durante a janela aberta, o mural mostra **quem já enviou** e **quem está pendente**, mas os relatos dos colegas só são liberados após o usuário enviar o próprio check-in.
- **Exceção seletiva para pedido de ajuda:** Um card marcado como **"Travado + Pedir ajuda ao grupo"** **fura seletivamente o bloqueio do mural** — apenas o pedido de ajuda daquela meta fica visível imediatamente para que o grupo possa acolher na hora; o restante do check-in continua bloqueado até o leitor enviar o seu.
- **Selo de prorrogação e proteção anti-lurker:**
  - Entregas feitas no período de graça (+24h) exibem um selo discreto (**`"Enviado na prorrogação"`**).
  - Encerrada a graça, **quem participou** vê o mural completo (incluindo destaque de faltas); **quem faltou ao ciclo** vê apenas o **resumo de presença** (quem participou/faltou), mantendo os textos dos colegas fechados naquela quinzena.
- **Interação focada:** Reações rápidas e comentários curtos ancorados em cada check-in, sem chat paralelo ao WhatsApp.

### 2.7 Lembretes, Escalonamento de Falta e Pausa por Inatividade (_Stale_)

Canais oficiais: **PWA (Web Push) + E-mail**, com **agrupamento em digest** (evitando enxurrada em grupos de até 8 pessoas) e **privacidade na tela bloqueada** (**nunca incluir o título específico da meta** em pushes ou assuntos de e-mail).

```mermaid
flowchart LR
    A["Abertura (Sex 18h)"] --> B["Lembrete Individual (PWA + E-mail)"]
    B --> C{"Enviou ate Dom 23h59?"}
    C -- "Sim" --> D["Desbloqueia mural"]
    D --> E{"Marcou Travado + Pedir Ajuda?"}
    E -- "Sim" --> F["Exibe Nota de Esperanca + Fura bloqueio do card + Alerta grupo (lembrete 24h se sem resposta)"]
    C -- "Não" --> G["Graca 24h (Seg): Aviso final individual"]
    G --> H{"Enviou na graca?"}
    H -- "Sim" --> I["Desbloqueia mural (selo: Enviado na prorrogacao)"]
    H -- "Não" --> J{"2a falta consecutiva?"}
    J -- "Não (1a falta)" --> K["Destaque no mural + Digest de falta ao grupo (suprimido se 0 envios no grupo)"]
    J -- "Sim (2 faltas)" --> L["Status Stale (Pausado): 1 aviso final ao grupo + 1 convite de retomada ao membro; silencia alertas futuros"]
```

- **Escalonamento em 4 estágios + proteção contra espiral de inatividade:**
  1. **Abertura da janela (sexta 18h):** Lembrete individual (PWA + e-mail); em ciclos pares, sinaliza que a recalibração do **M** está disponível.
  2. **Reta final (domingo manhã/tarde):** Lembrete individual apenas para pendentes.
  3. **Período de graça (segunda-feira, +24h):** Último aviso individual antes de avisar o grupo.
  4. **Falta confirmada:**
     - **Caso geral (1ª falta):** Destaque evidente no mural + notificação agrupada (digest) ao grupo via PWA e e-mail.
     - **Falta total do grupo (0 envios no ciclo):** Suprime alertas individuais cruzados e envia **1 único aviso coletivo leve** convidando todos a retomar na próxima quinzena.
     - **2 faltas consecutivas (_Membro Stale_):** Entra automaticamente em **`Pausado por inatividade`**, dispara **1 único aviso ao grupo** informando a pausa automática e envia **1 convite gentil de retomada** ao membro, silenciando alertas futuros até que ele volte a fazer check-in (reativação imediata) ou seja arquivado pelo criador.

### 2.8 Visão de Progresso do Grupo como um Todo (Aba Grupo)

Para reforçar o senso de jornada compartilhada **sem violar o princípio anti-ranking**, a aba dedicada **Grupo** reúne o panorama coletivo e a governança da mesa em 4 blocos:

1. **Pulso Coletivo do Ano:** Linha do tempo do ciclo (`Quinzena #X de N` até `ends_at`) acompanhada de indicadores agregados do **nós** (presença coletiva geral, total de metas concluídas pelo grupo e recalibrações transparentes) — nunca comparando quem está "em 1º lugar".
2. **Mapa Visual de Presença das Quinzenas:** Matriz calma (`Membros em ordem neutra × Q1..Qn`) usando a paleta semântica (presente, prorrogação, ausência, pausa automática ou anterior ao ingresso), sem pontuação competitiva.
3. **Metas da Mesa (Ordem Neutra):** Cartão de cada integrante em ordem neutra (alfabética ou de ingresso — nunca ordenada por `%`), destacando sua **Meta Âncora** + progresso do **M** e permitindo expandir suas metas secundárias.
   - **Consistência com o desbloqueio mútuo:** Enquanto o usuário ainda não enviou o check-in da quinzena aberta, a aba **Grupo** exibe o progresso consolidado até o último ciclo encerrado (e marca a coluna atual como velada), evitando vazar atualizações da quinzena atual antes do desbloqueio.
4. **Governança da Aliança:** Centraliza o link de convite revogável/regenerável, vagas (`X/8`), consulta ao **Termo da Aliança**, arquivamento de inativos (criador) e **saída voluntária limpa**.

---

## 3. O Que NÃO Construir (Non-Goals)

- **Chat geral / mensageiro em tempo real:** Toda conversa permanece ancorada em um check-in específico.
- **Check-ins diários ou _streaks_ punitivos:** A unidade do Aliança é a **presença quinzenal**.
- **Rankings competitivos ou placar de "quem é melhor":** Metas pessoais não são comparáveis entre si.
- **Recalibração silenciosa, fora de ciclo par ou com sistema de créditos:** Mantém simplicidade e integridade.
- **Abertura antecipada da carta pessoal ou exposição de metas sensíveis na tela bloqueada.**
- **Apostas financeiras ou punições automáticas.**
- **Fórmulas complexas de proporcionalidade de Passes no MVP:** Mantém 3 passes fixos por meta pela clareza.

---

## 4. Diretrizes de UX e Tom de Voz

| Situação                            | Evitar (tom punitivo / vaza privacidade)                              | Preferir (tom Aliança / apoio firme + privado)                                                                                              |
| :---------------------------------- | :-------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **Aviso na graça**                  | _"Você falhou no check-in! Seus amigos vão saber."_                   | _"A janela fechou, mas ainda dá tempo até hoje às 23h59. Mesmo sem avanço, vale aparecer ou usar um Passe de Respiro."_                     |
| **Alerta ao grupo (1ª falta)**      | _"Fulano abandonou o grupo e não fez nada."_                          | _"Fulano não apareceu no check-in desta quinzena. Que tal mandar uma mensagem para saber como ele está e puxar de volta pro ritmo?"_        |
| **Pausa automática (_Stale_)**      | Silêncio misterioso ou alertas eternos toda quinzena.                 | _"Fulano entrou em pausa automática após 2 quinzenas ausente. Silenciamos os alertas até ele voltar — mas um oi fora do app sempre ajuda."_ |
| **Falta total do grupo (0 envios)** | E-mails cruzados acusando cada membro.                                | _"A quinzena passou batida para todo mundo desta vez. Sem peso — a próxima janela abre dia [data] para vocês retomarem juntos."_            |
| **Push / Assunto (Travado)**        | _"Fulano travou em 'Parar de beber'!"_ (expõe meta na tela bloqueada) | _"Fulano pediu apoio do grupo em uma meta. Abra o Aliança para deixar uma ideia ou um puxão de orelha."_                                    |
| **Exibição da Nota de Esperança**   | Frase motivacional genérica do sistema.                               | _"Um recado que você deixou para si mesmo para dias assim:"_ seguido exatamente do texto da Nota de Esperança do usuário.                   |
| **Evento de Recalibração (M)**      | _"Fulano desistiu da meta original e diminuiu o alvo."_               | _"Fulano recalibrou o alvo de [Meta] de 24 → 18 livros. Motivo: 'Mudei de projeto no trabalho e ajustei para manter constância'."_          |
| **Abertura das Cartas (`ends_at`)** | E-mail frio de "ciclo encerrado".                                     | _"Chegou o último dia da sua Aliança. Sua carta lacrada está pronta para ser aberta — e as notas de rodapé do grupo já foram reveladas."_   |

### Princípios de Interface

- **Check-in em menos de 3 minutos:** Compromisso anterior visível → atualizar progresso do **M** → escolher status → escrever passos → enviar.
- **Transparência sem exposição prematura:** Antes de enviar, mostrar indicadores de progresso do grupo (_"3 de 5 já enviaram"_) sem revelar textos (exceto cards marcados como _Travado + Pedir ajuda_).
- **Histórico legível:** Linha do tempo da meta exibindo evolução do **M**, recalibrações públicas, edições de S/T, arquivamentos e usos de Passe de Respiro.

---

## 5. Modelo de Domínio Conceitual e Implicações Técnicas

```mermaid
erDiagram
    User ||--o{ GroupMember : "participa (1 ativo no MVP)"
    Group ||--o{ GroupMember : "possui (2 a 8)"
    Group ||--o{ GroupInvite : "links revogaveis"
    Group ||--o{ CheckInCycle : "agenda quinzenal (cycle_number)"
    GroupMember ||--|| TimeCapsule : "carta + rodape revogavel + nota"
    GroupMember ||--o{ Goal : "define (1 ancora + ate 4 sec)"
    Goal ||--o{ GoalMilestone : "etapas se M por marcos"
    Goal ||--o{ GoalRecalibration : "historico publico do M"
    Goal ||--o{ GoalAuditEvent : "edicoes S/T e arquivamentos"
    CheckInCycle ||--o{ GoalRecalibration : "somente ciclos pares"
    CheckInCycle ||--o{ CheckIn : "coleta"
    GroupMember ||--o{ CheckIn : "submete"
    CheckIn ||--o{ CheckInEntry : "1 por meta ativa"
    Goal ||--o{ CheckInEntry : "atualiza M e passos"
    CheckIn ||--o{ Reaction : "recebe"
    CheckIn ||--o{ Comment : "recebe"
```

### Invariantes de Backend (Validação Obrigatória no Servidor)

1. **Estados de Grupo e Membro:**
   - `Group.status`: `draft | active | completed | canceled`. `ends_at` é **imutável** após `status === active` (ou 1ª carta lacrada). Último `CheckInCycle` sempre termina (com graça) `≥ 48h` antes de `ends_at`.
   - `GroupMember.status`: `preparing | active | stale | left | archived`. Prazo máximo de 7 dias em `preparing`. Ao sair o criador (`role === owner`), promove automaticamente o membro `active` mais antigo.
   - Máximo 1 `GroupMember` em `preparing | active | stale` por `User` no MVP.
2. **Integridade de Metas SMART e Recalibração:**
   - Suporte a `measurement_type`: `numeric` (com `baseline_value`, `target_value`, `current_value`, `unit`), `milestones` e `biweekly_frequency`.
   - Ao menos 1 meta ativa; Meta Âncora inarquivável (pode concluir e promover/criar nova).
   - `GoalRecalibration`: permitida apenas quando `cycle_number % 2 === 0`, com justificativa obrigatória; proíbe alvo já atingido/ultrapassado; em marcos, proíbe alterar/remover marcos já concluídos e exige `≥ 1` pendente.
   - Saldo máximo de 3 Passes de Respiro por meta; edições de `S`/`T`/unidade e arquivamentos de secundárias gravam `GoalAuditEvent` visível ao grupo.
   - **Privacidade em metas:** `Goal.private_notes` pertence exclusivamente ao autor (jamais retornado a terceiros, nem ao criador do grupo); `Goal.why_context` só é exposto a outros membros quando `why_is_public === true`.
3. **Integridade do Check-in e Desbloqueio Mútuo:**
   - Mínimo leve de texto (~15 chars); **edição livre enquanto a janela ou prorrogação estiverem abertas** (com selo `"Editado"`), travando definitivamente após o fechamento.
   - Entregas na graça gravam flag `submitted_in_grace = true`.
   - Bloqueio de leitura dos relatos dos colegas no backend até envio do próprio check-in — com **exceção estrita** apenas para a `CheckInEntry` marcada com `status === stuck && requested_help === true` e comentários vinculados diretamente a essa `check_in_entry_id`.
   - Pós-graça (v1.1), membros sem check-in no ciclo recebem apenas o resumo de presença (sem textos dos colegas).
4. **Blindagem da Cápsula do Tempo & LGPD:**
   - `letter_content` e `hope_note` pertencem exclusivamente ao autor (nunca acessíveis por terceiros).
   - `letter_content` e `public_footnote` nunca retornam em APIs/Server Components antes de `now >= group.ends_at`.
   - `public_footnote` (v1.1) aceita revogação (`revoked_at`) antes de `ends_at` mediante confirmação explícita (sem reabrir leitura) e é descartada automaticamente se `GroupMember.status` virar `left | archived`.
   - Fluxo automatizado de exclusão de conta (LGPD) entra na v1.1 (na v1.0, saída limpa + solicitação manual).
5. **Notificações, Cron Idempotente & Conformidade:**
   - E-mail em digest via Transactional Outbox (Web Push entra na v1.1), sempre omitindo o título específico da meta em assuntos/previews; supressão de faltas cruzadas quando 0 membros respondem.
   - Conformidade com [AGENTS.md](../AGENTS.md): Next.js App Router (`app/`), TypeScript `strict: true`, Server Components por padrão, `node-pg-migrate` sem ORM, validação via `npm run build` / `npx tsc --noEmit`.

---

## 6. Faseamento Oficial (v1.0 Enxuta → v1.1 Issues → Fase 2)

- **v1.0 — MVP Enxuto (~2 semanas para validação real com grupos de amigos):**
  - Autenticação via **Magic Link por e-mail** (Resend) + criação de grupo (`draft`, `ends_at` às `09:00` local) + link de convite regenerável + botão **"Iniciar Aliança"** (≥2 prontos) + **Termo da Aliança** + **saída voluntária limpa** com sucessão automática de liderança.
  - Onboarding com **Carta para o Eu do Futuro lacrada** + **Nota de Esperança** privada + **1 Meta Âncora (inarquivável) + até 4 Secundárias** no formato **SMART** (Numérico crescente/decrescente + Etapas/Marcos 2–10 + `private_notes` sempre privado + `why_context` opcionalmente público).
  - Motor de ciclos quinzenais sincronizados com estado derivado de `NOW()` (sex 18h → dom 23h59 + graça seg 24h) + check-in com memória do compromisso anterior, 4 estados (_Avancei_, _Travado_ revelando Nota de Esperança e pedido de ajuda com e-mail imediato, _Passe de Respiro_ 3/meta, _Concluída_) e edição livre na janela aberta (selo `"Editado"`).
  - Mural com **desbloqueio mútuo** (exceção seletiva de pedido de ajuda isolada por `check_in_entry_id`), reações, comentários curtos e atalho para cobrar no WhatsApp.
  - Aba **Grupo** enxuta (integrantes em ordem neutra, Meta Âncora com progresso velado enquanto o check-in atual estiver pendente, convite e saída limpa) e Aba **Cápsula** (selo da carta lacrada + edição protegida da Nota de Esperança).
  - Cron 1x/hora (Cloudflare Cron Trigger) + Transactional Outbox (Resend): lembrete de abertura, aviso de prorrogação e digest de falta ao grupo (suprimido se 0 envios).
- **v1.1 — Evolução Pós-Validação (rastreada em GitHub Issues):**
  1. Recalibração mensal do `M` (ciclos pares, marcos pendentes editáveis/reordenáveis, histórico público) + modo `biweekly_frequency`;
  2. Web Push nativo (PWA VAPID + Service Worker + guia iOS);
  3. Status `stale` automático (2 faltas) + timeout de 7 dias em `preparing` + lembrete 24h de pedido de ajuda sem resposta;
  4. Mapa visual de presença (`Q1..Qn`) + proteção anti-lurker pós-graça + recorte de histórico para entrantes tardios;
  5. Ritual de Encerramento em `ends_at` (abertura das cartas + Nota de Rodapé Pública com confirmação inline de revogação);
  6. Exclusão automatizada de conta (LGPD) em cascata e anonimização.
- **Fase 2 — Retenção e Escala:**
  - Gráficos de evolução do `M` e "Retrospectiva do Ano da Aliança".
  - Renovação assistida para novo ciclo anual com o mesmo grupo.
  - Suporte a múltiplos grupos ativos por usuário (se validado com usuários reais).
