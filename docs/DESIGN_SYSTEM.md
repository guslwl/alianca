# Aliança — Design System ("Caderno de Confiança")

> [!IMPORTANT]
> Este documento define a identidade visual, tokens de cor (Light e Dark mode), tipografia, componentes e padrões de interação do **Aliança**. Ele traduz diretamente os princípios comportamentais de [PRODUCT_GUIDELINES.md](./PRODUCT_GUIDELINES.md) em linguagem visual.

---

## 1. Direção Estética: Editorial Quente & Papel

O **Aliança** não deve parecer um painel corporativo de OKRs nem um app gamificado de _streaks_. Ele deve transmitir a sensação de **um caderno de confiança compartilhado numa mesa de amigos**:

- **Calmo e tátil:** Superfícies em papel quente (Light) ou carvão espresso suave (Dark), separadas por fios finos (_hairlines_ de `1px`) em vez de sombras pesadas ou caixas aninhadas.
- **Adulto e editorial:** Contraste tipográfico entre uma **serifa orgânica** (títulos de seção, cabeçalhos do ciclo e cartas da Cápsula do Tempo) e uma **sans-serif limpa** (formulários, metas e controles).
- **Semântica sem ansiedade:** Cores terrosas e sóbrias indicam estado com clareza imediata — **sem vermelho-alarme agressivo**, sem confete infantil e sem emojis obrigatórios na interface.

---

## 2. Tokens de Cor (Light + Dark Mode Automático)

Todos os pares texto/superfície atendem no mínimo **WCAG AA (4.5:1)** para texto normal e **3:1** para ícones e bordas de controle.

### 2.1 Superfícies, Tinta e Bordas

| Token CSS           | Light Mode ("Papel Quente") | Dark Mode ("Carvão Espresso") | Uso                                                              |
| :------------------ | :-------------------------- | :---------------------------- | :--------------------------------------------------------------- |
| `--bg-canvas`       | `#FAF7F2`                   | `#151412`                     | Fundo principal da página                                        |
| `--bg-surface`      | `#FFFFFF`                   | `#1E1C19`                     | Cards principais (check-ins, metas, modais)                      |
| `--bg-subtle`       | `#F2ECE2`                   | `#282521`                     | Blocos de referência (_"Prometido há 14 dias"_), inputs inativos |
| `--bg-capsule`      | `#F5EFE4`                   | `#231F1B`                     | Superfície dedicada da Cápsula do Tempo e Nota de Esperança      |
| `--ink-primary`     | `#1F1D19`                   | `#F3EFE7`                     | Texto principal, títulos e números-chave                         |
| `--ink-secondary`   | `#5C564C`                   | `#B0A89B`                     | Subtítulos, descrições, corpo secundário                         |
| `--ink-muted`       | `#7A7266`                   | `#8C8477`                     | Metadados, timestamps, placeholders (≥ 4.5:1)                    |
| `--border-hairline` | `#E6DDD0`                   | `#302C26`                     | Divisores, contornos sutis de cards                              |
| `--border-strong`   | `#CFC3B1`                   | `#474138`                     | Bordas de inputs em foco neutro, botões secundários              |

### 2.2 Acento Primário (Verde-Musgo Aliança)

| Token CSS                | Light Mode | Dark Mode | Uso                                                          |
| :----------------------- | :--------- | :-------- | :----------------------------------------------------------- |
| `--accent-primary`       | `#2B5240`  | `#6FA88B` | CTA primário (_"Fazer meu check-in"_, _"Enviar"_), aba ativa |
| `--accent-primary-hover` | `#203F31`  | `#84BAA0` | Estado hover/pressed do CTA primário                         |
| `--accent-primary-ink`   | `#FAF7F2`  | `#121C16` | Texto sobre `--accent-primary`                               |
| `--accent-primary-soft`  | `#EAF2ED`  | `#1C2E25` | Fundo suave de badges da Meta Âncora e confirmações          |

### 2.3 Paleta Semântica Terrosa (Estados do Produto)

| Estado / Conceito               | Token Texto / Ícone (Light / Dark) | Token Fundo Suave (Light / Dark) | Token Borda Sutil (Light / Dark) | Aplicação                                                                          |
| :------------------------------ | :--------------------------------- | :------------------------------- | :------------------------------- | :--------------------------------------------------------------------------------- |
| **Avancei / Concluída**         | `#2B5E46` / `#74B092`              | `#EAF3EE` / `#1B2D24`            | `#C7DFD1` / `#2D4B3B`            | Progresso positivo, barras do **M**, meta concluída                                |
| **Travado / Pedir Apoio**       | `#9E5814` / `#E5A45C`              | `#FDF3E6` / `#2F2316`            | `#F0D5B2` / `#523B22`            | Status _Travado_, card de apoio que fura o bloqueio, destaque da Nota de Esperança |
| **Passe de Respiro**            | `#3B5B73` / `#85ABC7`              | `#ECF3F7` / `#1C2730`            | `#C9DCE9` / `#2E4252`            | Uso de Passe de Respiro e contador `X/3`                                           |
| **Falta / Prorrogação / Lacre** | `#9E4435` / `#DF8272`              | `#FAECE9` / `#301E1B`            | `#ECC9C2` / `#54322C`            | Selo de falta no mural, selo _Enviado na prorrogação_, lacre de cera da Carta      |
| **Recalibração (M)**            | `#66503B` / `#C4AB92`              | `#F3EDE5` / `#2A231C`            | `#DFD3C3` / `#493D31`            | Evento público de recalibração (`24 → 18`) e histórico SMART                       |

---

## 3. Sistema Tipográfico

### Famílias (Next.js via `next/font/google` — self-hosted)

- **Editorial / Display (`--font-serif`):** `Newsreader` (fallback: `"Iowan Old Style", Georgia, serif`) — usada em títulos de tela, nome do grupo, texto da **Carta para o Eu do Futuro**, **Nota de Esperança** e **Notas de Rodapé Públicas**. O itálico de `Newsreader` marca citações e memórias afetivas.
- **Interface & Corpo (`--font-sans`):** `Plus Jakarta Sans` (fallback: `system-ui, -apple-system, sans-serif`) — usada em formulários, relatos de check-in, botões, tabs e labels.
- **Métricas & Datas (`--font-mono` / `tabular-nums`):** `font-variant-numeric: tabular-nums` obrigatório em todo valor do **M** (`142 / 500 km`, `95 → 80 kg`, `24 → 18 livros`, `2/3 passes`), contadores de ciclo (`#4`) e prazos.

### Escala Mobile-First (Mínimo absoluto: `12px`)

| Estilo          | Família | Tamanho / Altura | Peso | Tracking   | Uso                                                                   |
| :-------------- | :------ | :--------------- | :--- | :--------- | :-------------------------------------------------------------------- |
| `display-page`  | Serif   | `28px / 34px`    | 500  | `-0.02em`  | Título principal da tela (_"Quinzena #4"_, _"Cápsula do Tempo"_)      |
| `title-card`    | Serif   | `20px / 26px`    | 500  | `-0.015em` | Nome da Meta Âncora, abertura de carta, títulos de modal              |
| `title-section` | Sans    | `16px / 22px`    | 600  | `-0.01em`  | Nome de membro no mural, título de meta secundária                    |
| `body`          | Sans    | `15px / 23px`    | 400  | `0`        | Relatos dos últimos/próximos 14 dias, comentários                     |
| `body-letter`   | Serif   | `17px / 29px`    | 400  | `0`        | Leitura da Carta lacrada e Nota de Esperança                          |
| `label`         | Sans    | `13px / 18px`    | 600  | `0`        | Labels de formulário, botões secundários, nomes de aba                |
| `meta`          | Sans    | `12px / 16px`    | 500  | `+0.01em`  | Badges de estado, timestamps, _"Enviado na prorrogação"_, _"Editado"_ |

---

## 4. Espaçamento, Raios, Elevação e Iconografia

- **Grid de espaçamento:** Múltiplos de `4px` (`8`, `12`, `16`, `20`, `24`, `32`). Padding lateral da página no mobile: `16px` (`24px` em telas ≥ `640px`).
- **Largura máxima de leitura (Desktop):** `560px` centralizado — o Aliança mantém ritmo de caderno/diário no desktop, nunca se esticando em colunas de dashboard.
- **Raios de borda:**
  - `8px`: badges estruturados, caixas de referência, inputs pequenos;
  - `12px`: botões primários/secundários, inputs principais;
  - `16px`: cards de check-in, cards de meta, envelopes/cápsula;
  - `999px`: avatares, chips de reação e pílulas de status.
- **Elevação (quase plana):**
  - Nível 0 (Canvas): `--bg-canvas` sem sombra;
  - Nível 1 (Card): `--bg-surface` + `1px solid var(--border-hairline)` + sombra imperceptível (`0 1px 2px rgba(31,29,25,0.04)` no light);
  - Nível 2 (Sheet / Modal): `--bg-surface` + `1px solid var(--border-strong)` + sombra suave (`0 12px 32px rgba(31,29,25,0.12)`).
- **Iconografia:** Ícones lineares finos (`1.5px` stroke, `16px`–`20px`, padrão Lucide). **Zero emojis obrigatórios** em badges ou estados — reações rápidas usam ícones editoriais + rótulo curto (_Apoio_, _Força_, _Tô de olho_).

---

## 5. Navegação Mobile-First (PWA) e Arquitetura de Telas

A navegação inferior fixa mantém **4 destinos principais** (alvos de toque `≥ 44px`, respeitando `safe-area-inset-bottom` no iOS):

1. **Mural:** Coração do ritual quinzenal. Mostra o banner da janela aberta (com o CTA principal **"Fazer meu check-in"**), o mural com desbloqueio mútuo (e cards de _Travado + Pedir ajuda_ furando o bloqueio), eventos públicos de recalibração, faltas/stale e atalho discreto para o WhatsApp.
2. **Metas:** Lista da **Meta Âncora** (sempre no topo, com destaque editorial) + até **4 Metas Secundárias** nos 3 modos de **M**, barras de progresso, saldo de Passes (`X/3`) e histórico auditável de recalibrações.
3. **Grupo:** Visão panorâmica do progresso coletivo sem ranking (Pulso Coletivo do Ano, Mapa Visual de Presença das Quinzenas e Metas da Mesa em ordem neutra) + governança do grupo (convite revogável, Termo da Aliança e saída limpa).
4. **Cápsula:** Estado da **Carta para o Eu do Futuro** (lacre terracota até `ends_at`), controle de revogação da **Nota de Rodapé Pública** e acesso protegido (_"Revelar para editar"_) à **Nota de Esperança** — transformando-se no **Ritual de Encerramento** em `ends_at`.

---

## 6. Especificação dos Componentes-Chave

### 6.1 Card de Check-in Velado (BeReal) vs. Pedido de Ajuda que Fura o Bloqueio

- **Velado (padrão antes de enviar):** Mostra cabeçalho real (avatar, nome, hora de envio, badges de exceção como _"Recalibrou alvo"_), mas o corpo textual é oculto por película fosca (**no backend o texto nem trafega**) com legenda direta: _"Envie seu check-in para ler o relato de [Nome]"_.
- **Exceção seletiva (_Travado + Pedir apoio_):** Card com superfície âmbar suave (`--al-amber-soft`), borda uniforme de `1px` (`--al-amber-border`, sem tarja lateral decorativa) e badge de estado **`Pediu apoio`**, legível mesmo antes do leitor enviar o próprio check-in.

### 6.2 Formulário de Check-in (< 3 minutos)

- Cada meta ativa é um cartão autônomo empilhado (1 nível de borda externo; divisões internas por espaçamento ou fio hairline):
  1. **Cabeçalho da meta** (badge `Meta âncora` apenas na âncora; secundárias sem badge padrão) + botão secundário **`Recalibrar M`** (somente em ciclos pares);
  2. **Bloco de Memória (`--bg-subtle`):** _"Prometido em [ciclo]"_;
  3. **Controle rápido do M:** input numérico (`142 → ___ km`), checkboxes de marcos pendentes ou contador quinzenal (`___ / 6 sessões`);
  4. **Seletor segmentado de 4 estados:** `Avancei` | `Travado` | `Respiro (3/3)` | `Concluída`;
  5. **Revelação contextual:**
     - Se `Travado`: revela o **Cartão da Nota de Esperança** (`--bg-capsule`, serifada itálica) + checkbox **"Pedir apoio do grupo"**;
     - Se `Respiro`: oculta campos de passos e informa o saldo restante de passes.

### 6.3 Envelope, Lacre e Confirmação de Revogação (Cápsula do Tempo)

- Superfície `--bg-capsule` com **selo circular terracota** (`44px`) e data de abertura (`31 dez`).
- No dia de encerramento, o selo abre a carta em `body-letter` (`Newsreader 17px/29px`).
- **Confirmação inline para revogar Nota Pública:** clicar em _"Revogar nota pública"_ expande uma confirmação inline no próprio card (sem modal aninhado) explicando que a nota será apagada sem poder ser lida novamente, com os botões **`Confirmar revogação`** e **`Cancelar`**.

### 6.4 Pulso Coletivo, Mapa de Presença e Card Panorâmico de Membro (Aba Grupo)

- **Pulso Coletivo:** Hierarquia clara (evitando 3 caixas iguais): **Presença coletiva** recebe o peso principal, acompanhada por linha do tempo do ciclo (`Quinzena 4 de 25`) e contadores discretos de apoio (_Metas concluídas_, _Recalibrações_).
- **Mapa de Presença:** Matriz horizontal leve (`overflow-x-auto` no mobile) com marcadores circulares de `12px`–`14px` (sálvia sólido = presente, terracota contornado = prorrogação, pontilhado = ausência, cinza = pausa/pré-ingresso, cadeado = ciclo atual velado).
- **Card Panorâmico de Membro:** Ordem neutra fixa (nunca reordenado por progresso). Exibe a **Meta Âncora** visível de imediato e botão expansível para secundárias.

### 6.5 Criação de Meta SMART e Notas Pessoais

- O formulário de criação agrupa explicitamente os campos em dois blocos separados por divisor hairline:
  1. **Visível para o grupo:** _Objetivo específico_, _Forma de medição_ (com valores/unidade ou marcos) e _Prazo_.
  2. **Privado ou opcional:** _Por que importa_ (opcional, privado por padrão, com checkbox explícito _"Compartilhar com o grupo"_) e _Notas pessoais_ (sempre marcado como _"Só você vê"_, opcional e editável inline a qualquer momento na aba **Metas**).

---

## 7. Microinterações e Acessibilidade

- **Movimento funcional:** Transicionar apenas propriedades que mudam (`background-color`, `border-color`, `color`) em `150ms`. Evitar `transition-all`, fade-ins decorativos em re-renderização e mudanças de peso de fonte ao selecionar abas. Respeitar `@media (prefers-reduced-motion: reduce)`.
- **Alvos de toque:** Mínimo `44×44px` em botões, seletores de estado, chips de reação e itens da barra inferior.
- **Foco visível:** Anel de foco de `2px` em `--accent-primary` com `2px` de offset para navegação por teclado.
- **Privacidade visual:** Em notificações push/e-mail e previews, **nunca** renderizar o título específico da meta fora da área autenticada.

---

## 8. Diretrizes Anti-Slop de Interface e Copy (`unslop-ui`)

Regras permanentes inspiradas em [`felipebasurto/unslop-ui`](https://github.com/felipebasurto/unslop-ui) aplicadas em todas as telas e textos de interface do **Aliança**:

- **Títulos diretos, sem eyebrows nem subtítulos redundantes:** O título já diz o que é a tela ou seção. Sem rótulos `UPPERCASE` acima de headings, sem numeração decorativa (`01 //`), sem subtítulos que repetem o título e sem notas de rodapé genéricas sob CTAs.
- **Nunca explicar o óbvio nem vazar notas de design:** Sem _"clique no botão abaixo"_, sem parênteses explicando mecânicas internas (_"(fura o bloqueio)"_, _"(imutável)"_, _"(sem ranking)"_). Textos auxiliares existem apenas para erros, confirmações destrutivas ou regras que o usuário não conseguiria adivinhar.
- **Sem strings de status unidas por `·` ou `|`:** Mostrar cada fato uma única vez por tela. Quando dois fatos merecem espaço, separá-los em elementos distintos com espaçamento.
- **Badges só marcam exceções:** Nunca renderizar badge de estado padrão (_"Ativo"_, _"Secundária"_, _"Pendente"_, _"Janela aberta"_ com ponto pulsante). Reservar badges para estados reais de exceção (_Meta âncora_, _Pediu apoio_, _Enviado na prorrogação_, _Recalibrou alvo_, _Pausa automática_, _Editado_).
- **Contenção visual:** Máximo de **1 nível de borda** por card (divisores hairline ou espaço dentro), sem tarjas coloridas laterais decorativas (`border-l-4`), **sentence case** nos textos (sem `uppercase` gratuito), `font-mono` apenas para códigos/IDs copiáveis, e **1 botão primário preenchido por tela**.
- **Navegação resiliente e confirmações limpas:** Estado de aba/filtro sincronizado na URL; **nenhum modal abre outro modal** (usar confirmação inline ou passo dentro do mesmo diálogo).
- **Copy literal e humana:** Um único nome por conceito em todas as telas, sem travessões (`—`) no texto de interface, sem pontos de exclamação em avisos de sistema e sem jargão interno.
