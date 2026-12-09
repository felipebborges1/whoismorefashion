# Who is More Fashion — multiestado (27 UFs)

Clone full-stack do Who is More Fashion BH, agora com **um único código para os 27 estados**.
Duelos de looks (swipe), ranking com planos pagos, impulso de perfil, Fashion of the Day com final do Top 20 e prêmio,
contas com senha, Angel’s Area (verificação 18+ e termo de imagem), pedidos de remoção e painel admin.

- Node.js ≥ 22.13 · Express · libSQL (`@libsql/client`): arquivo SQLite local em dev/testes e **Turso** em produção
- Front-end: o mesmo HTML/CSS/JS do site atual, parametrizado por estado (fonte, fundo e textos reaproveitados)

## Rodar localmente

```bash
npm install
npm run seed        # perfis de DEMONSTRAÇÃO em MG, SP e RJ (imagens geradas, sem pessoas reais; só dev/banco local)
npm start           # http://localhost:3000
```

Sem `BASE_DOMAIN` o estado vem do caminho: `http://localhost:3000/mg/`, `/sp/`, `/ba/`…
A raiz `/` mostra a escolha de estado. Painel: `http://localhost:3000/admin` (defina `ADMIN_PASSWORD`).

Testes: `npm test` (voto, isolamento por estado, fuso, trava de consentimento, paywall, Fashion of the Day, páginas,
atomicidade dos votos/pagamentos, fechamento do dia sob demanda, perfis de demonstração). Cada teste usa um banco `file:` temporário;
`TEST_DATABASE_URL=http://127.0.0.1:8080 npm test` roda a suíte contra um servidor libSQL (sqld / `turso dev`).

Em dev o banco é o arquivo `./data/fashion.db` (padrão de `DATABASE_URL`). Para usar o Turso também em dev, coloque
`DATABASE_URL` e `DATABASE_AUTH_TOKEN` no `.env`.

Copie `.env.example` para `.env` e ajuste — o `npm start` carrega o `.env` sozinho.

## Como o estado é escolhido

Ordem de resolução (`src/server.js → stateResolver`):

1. **Domínio próprio** da UF: campo `domains` em `config/states.json` ou env `STATE_DOMAINS=fashionbh.com.br=mg`.
2. **Subdomínio** de `BASE_DOMAIN`: `mg.seudominio.com.br`, `sp.seudominio.com.br`…
3. **Prefixo de caminho**: `/mg/...` (útil em dev e como plano B).
4. Domínios antigos em `legacyDomains` (ou env `LEGACY_DOMAINS`) recebem **301** para `https://<uf>.BASE_DOMAIN/<mesmo caminho>`.

Tudo é separado por estado: perfis, votos, ranking, finais, reações, compras, indicações e pedidos de remoção.
A conta (usuário/senha) é a mesma em todos os estados, mas **cada compra vale só para o estado onde foi feita**.

### `config/states.json`

Cada UF tem `slug`, `uf`, `name`, `capital`, `cityShort` (usado em “Horário de BH”), `displayName`
(“Fashion BH”, “Fashion SP”, “Fashion Rio”…), `timezone` IANA, `prizeCents` e `domains`.
Fusos fora do horário de Brasília já configurados: AC (`America/Rio_Branco`, −5), AM (`America/Manaus`),
RO (`America/Porto_Velho`), RR (`America/Boa_Vista`), MT (`America/Cuiaba`), MS (`America/Campo_Grande`) (−4).
Também ficam ali preços (`prices`), horários (`schedule`) e limites (`plans`).
Nenhum texto “BH”/domínio antigo está fixo no código: tudo vem dessa configuração.

## Regras do jogo

| Item | Regra |
|---|---|
| Duelo | `POST /api/pair` → duas fotos; `POST /api/vote` registra (Elo). Quem vence continua no próximo duelo (sequência, marcos 10/25/50/100). |
| Votos grátis | `FREE_SWIPES` por `FREE_WINDOW_MINUTES` (padrão 40/30 min) → modal com contagem regressiva. Teto anti-robô: 250 votos/2 min. |
| Ranking | Top 7 grátis · **Top 25** R$ 67,80 por 30 dias · **Completo** R$ 100,00 vitalício + swipes ilimitados. |
| Impulso | R$ 9,90 = 50 aparições extras em duelos (só exposição; quem vence continua sendo decidido pelos votos). |
| Fashion of the Day | Rodada das 21h30 da véspera às 20h. Às 20h o Top 10 de vitórias vai à final (20h–21h). Só nos **dias de prêmio** configurados (`PRIZE_DAYS`/`prizeDays`), das 21h às 21h30, final do Top 20 valendo o prêmio da UF (R$ 500). Sempre no fuso da UF. Reações com emoji. |
| Campeãs | Fechadas automaticamente após 21h (21h30 em dia de prêmio) (`daily_results`); o admin vê quem ganhou o prêmio e marca como pago. |

### Dias de prêmio (final do Top 20 com R$ 500)

O Fashion of the Day (Top 10 às 20h, votação 20h–21h, sem dinheiro) acontece **todo dia**. A final do Top 20
(21h–21h30, valendo `prizeCents`) acontece **só nos dias configurados**:

- `config/states.json` → `"prizeDays": ["2026-12-25"]` (data local de cada UF, `AAAA-MM-DD`). Uma UF pode ter
  `"prizeDays"` próprio, que vale só para ela.
- Variável `PRIZE_DAYS` (ex.: `PRIZE_DAYS=2026-12-25,2027-01-31`) **substitui** a lista do `states.json` em todas as UFs,
  sem precisar de deploy de código. `PRIZE_DAYS=none` desliga todas as finais com prêmio. Vazia = vale o `states.json`.

Nos outros dias: às 21h–21h30 não abre final do Top 20, votos de Top 20 são recusados (409), o dia fecha às 21h com a
campeã do Top 10 e nenhum prêmio é registrado. O card do prêmio mostra “Grande final · 25/12” com contagem regressiva
(em dias) até a próxima final; no próprio dia mostra “Hoje · 25/12”; sem final agendada, o card some.
O painel `/admin` → “Prêmios do Top 20” lista só os dias de prêmio.

## Perfis de demonstração

Para um estado novo (começando por MG/BH) não parecer vazio enquanto as fundadoras reais se cadastram, o app tem um
**modo de demonstração honesto**:

- **O que são:** perfis com `is_seed = 1` e imagens **geradas por código** (manequim geométrico, nenhuma pessoa real),
  com as marcas visíveis **“DEMONSTRAÇÃO”**, **“FOTO ILUSTRATIVA”** e “Imagem gerada · não é uma pessoa real”. No duelo,
  o card ainda ganha o selo **DEMONSTRAÇÃO**, o link do Instagram é trocado por “Perfil de demonstração” e a API
  (`POST /api/pair`) manda `demo: true` nesses perfis.
- **Quando aparecem:** só nos **duelos** e só enquanto a UF tiver **menos de `DEMO_MIN_REAL`** perfis reais aprovados
  (padrão 8). Ao chegar nesse número, somem dos duelos **sozinhos**, sem passo manual. Havendo pelo menos 1 perfil real,
  **todo par tem um perfil real** (nunca demonstração x demonstração); com 0 reais, demonstração x demonstração é permitido.
- **Onde NUNCA entram:** ranking (grátis ou pago), contagem de “perfis ativos” (páginas de planos/ranking), total de
  votos do ranking, Fashion of the Day (Top 10), final do Top 20 com prêmio, campeãs, prêmios, impulso (o admin recusa e
  a compra também), posição e “quem venceu você” na Angel’s Area, e “Perfis publicados” no painel (aparecem à parte).
- **Votos:** o voto num duelo com perfil de demonstração é aceito e gravado com `votes.demo = 1` (para continuar valendo
  nos limites de votos grátis/anti-robô), mas **não altera nota (Elo), vitórias nem derrotas de ninguém** — nem da real,
  nem da demonstração. Assim o ranking reflete só disputas entre pessoas reais e ninguém sobe “batendo” em ilustração.
- **Como criar/remover (produção):** painel admin → escolha o estado no seletor → seção **Perfis de demonstração** →
  **Criar perfis de demonstração** (padrão 8; informe o total desejado, até 50; clicar de novo só completa até o total,
  nunca duplica) ou **Remover perfis de demonstração** (apaga os perfis, as imagens e os duelos pendentes). A seção mostra
  quantos há e se estão **ativos** (reais < `DEMO_MIN_REAL`) ou inativos.
- **Seed:** em produção a demonstração só é criada pelo botão do painel. `SEED_ON_START=1` é ignorado com
  `NODE_ENV=production`, e `npm run seed` se recusa a rodar em produção ou contra banco remoto (Turso).
- Perfis de exemplo criados por versões antigas (antes desta mudança) têm imagem sem a marca “DEMONSTRAÇÃO”: use
  **Remover** e depois **Criar** no painel para gerar as imagens novas.

## Consentimento primeiro (mudança obrigatória)

Um perfil **só aparece** em duelos, ranking, finais e no endereço público da foto quando **todas** as condições valem
(`src/profiles.js → ELIGIBLE`):

1. a própria pessoa entrou na Angel’s Area com @ + código por e-mail e código por SMS;
2. CPF conferido e **18 anos ou mais**;
3. aceitou a **versão vigente** do termo de participação e uso de imagem (`config/terms.json`, versionado);
4. ela mesma enviou a foto;
5. o admin aprovou.

- **“Indique uma fashion” não publica nada.** Só grava o @ para o admin convidar (painel → Indicações). Não há upload de foto de terceiros.
- **Retirada imediata**: “Retirar meu perfil” (ou “Despublicar” no admin) tira dos duelos/ranking na hora e apaga as fotos.
- **Mudou o termo?** Troque `version` em `config/terms.json`: todo mundo com versão antiga sai dos duelos até aceitar de novo (tela “O termo mudou”).
- Troca de foto pela Angel’s Area entra em revisão; a foto antiga continua no ar até a aprovação.
- CPF é guardado só como HMAC (com `APP_SECRET`); no modo `manual`, fica cifrado até a conferência no admin e depois é apagado. Menores têm nome e data de nascimento descartados.
- O texto do termo é um **rascunho** — revisar juridicamente antes de publicar.

## Integrações (adaptadores com stub de desenvolvimento)

| Integração | Dev (stub) | Produção | Arquivo |
|---|---|---|---|
| Pagamento | `PAYMENT_PROVIDER=stub` → `/pagamento/simulado` **aprova na hora**. Bloqueado com `NODE_ENV=production`. | `mercadopago`: Checkout Pro (Pix/cartão), webhook em `/api/webhooks/mercadopago` com verificação de assinatura (`MP_WEBHOOK_SECRET`) e reconsulta do pagamento na API. | `src/adapters/payment.js` |
| E-mail / SMS | `MESSAGING_PROVIDER=console` → código aparece no log do servidor. | `http`: Resend (e-mail) + Twilio (SMS). Troque por Zenvia/SES se preferir. | `src/adapters/messaging.js` |
| CPF / idade | `IDENTITY_PROVIDER=stub` → só CPFs de teste: **529.982.247-25** (adulta) e **111.444.777-35** (menor). | `manual` (atual): conferência pelo admin, ver abaixo. `http`: provedor real (Serpro Datavalid, BigDataCorp, idwall…) — ajuste `mapResponse()`. | `src/adapters/identity.js` |
| Medição | Banner pede consentimento; sem aceite nada é carregado. | `GTM_ID` (Clarity via GTM). | `public/static/app.mjs` |

### CPF conferido à mão (`IDENTITY_PROVIDER=manual`)

Sem provedor de CPF pago. Na etapa “Seu CPF” a pessoa informa **CPF, nome completo e data de nascimento**:

- o CPF precisa ter dígitos válidos e não pode estar em outro perfil da mesma UF (3 tentativas, como antes);
- a idade é calculada pela data declarada, no fuso da UF: **menor de 18 → bloqueada** (nome e data descartados);
- 18+ → vai direto ao termo (não há a tela “É você?”). O CPF fica **cifrado** (AES-256-GCM, chave derivada de
  `APP_SECRET`, coluna `cpf_enc`) só até a conferência.

No `/admin`, em **Cadastros em revisão**, aparecem CPF completo, nome, nascimento e idade. Confira por fora
(ex.: situação cadastral no site da Receita) e:

- **Aprovar** exige marcar “CPF, nome e idade conferidos” (o servidor recusa sem isso) e grava `cpf_checked_at`;
- **Recusar — CPF/idade não conferem** retira o perfil e apaga fotos, nome e data de nascimento.

Em ambos os casos (e na retirada) o CPF cifrado é apagado; fica só o HMAC. Em “Perfis publicados” aparece
“CPF conferido em <data>”. As colunas novas são criadas sozinhas na inicialização (migração `ADD COLUMN`).
Funciona em produção aberta (sem `SITE_PASSWORD`). Não troque `APP_SECRET` com cadastros em revisão: os CPFs
cifrados ficariam ilegíveis.

## Variáveis de ambiente

Veja `.env.example` (todas comentadas). As essenciais em produção:
`NODE_ENV=production`, `APP_SECRET`, `ADMIN_PASSWORD`, `DATABASE_URL` + `DATABASE_AUTH_TOKEN` (Turso), `BASE_DOMAIN`,
`PUBLIC_SCHEME=https`, `PAYMENT_PROVIDER=mercadopago` + `MP_ACCESS_TOKEN` + `MP_WEBHOOK_SECRET`,
`MESSAGING_PROVIDER=http` + chaves, `IDENTITY_PROVIDER=manual` (ou `http` + chaves), `CONTACT_EMAIL`, `GTM_ID`.
Opcional: `PRIZE_DAYS` (dias da final do Top 20 com prêmio; sem ela vale o `prizeDays` do `states.json`) e
`DEMO_MIN_REAL` (perfis reais a partir dos quais a demonstração some dos duelos; padrão 8).

## Banco no Turso (grátis)

O Render free **não tem disco persistente** (o sistema de arquivos é apagado a cada deploy/reinício), então os dados —
inclusive as fotos, que ficam como BLOB no banco — vão para o **Turso** (SQLite/libSQL na nuvem, plano free).

**Pelo terminal (Turso CLI):**

```bash
# instalar: macOS → brew install tursodatabase/tap/turso | Linux/WSL → curl -sSfL https://get.tur.so/install.sh | bash
turso auth signup                 # ou: turso auth login
turso db create fashion           # cria o banco (escolha a região mais perto da do Render, se o CLI perguntar)
turso db show fashion --url       # → libsql://fashion-<seu-usuario>.turso.io   (= DATABASE_URL)
turso db tokens create fashion    # → token longo                              (= DATABASE_AUTH_TOKEN)
```

**Ou pelo painel web:** crie a conta em https://turso.tech → *Create Database* → abra o banco → copie a **URL**
(`libsql://...turso.io`) → *Create Token* (leitura e escrita) e copie o token.

As tabelas são criadas sozinhas na primeira subida do app (`CREATE TABLE IF NOT EXISTS`). Para um estado não
parecer vazio no lançamento, use o painel admin → **Perfis de demonstração** (veja a seção acima). `npm run seed` e
`SEED_ON_START` são só para desenvolvimento/banco local.

Já tem dados num `fashion.db` antigo? O CLI importa o arquivo: `turso db create fashion --from-file ./fashion.db`
(confira a opção em `turso db create --help`; com WAL, rode antes `sqlite3 fashion.db 'PRAGMA wal_checkpoint(TRUNCATE)'`).

## Deploy no Render (plano free)

1. Suba o projeto para um repositório Git e, no Render, crie **New → Blueprint** apontando para ele (usa `render.yaml`,
   já com `plan: free` e sem disco), ou **New → Web Service**: Build `npm install`, Start `npm start`, Health check `/healthz`.
2. Em *Environment*, cole `DATABASE_URL` (a URL `libsql://...`) e `DATABASE_AUTH_TOKEN` (o token) do Turso, e preencha
   as demais variáveis marcadas `sync: false`. Sem `DATABASE_URL` o app cai num arquivo local e **perde tudo** a cada
   reinício (o log avisa).
3. Rode **uma instância só** (o limitador de tentativas de login é em memória — zera quando o serviço reinicia/dorme;
   é só um freio contra força bruta, nenhum dado de negócio depende da memória).
4. Opcional: crie perfis de demonstração pelo painel admin (por estado). `SEED_ON_START` não vale em produção.

**Como o plano free se comporta:**

- O serviço **dorme após 15 min sem acesso**; o primeiro acesso depois disso leva **~1 min** para acordar.
- Nada depende de timer: fechamento do dia (campeã/prêmio), expiração do Top 25, códigos e sessões são calculados
  **na hora da consulta**, então dormir/reiniciar não perde nem atrasa resultado.
- Para evitar o "acordar lento", use um pinger gratuito (ex.: **cron-job.org** ou UptimeRobot) chamando
  `https://SEU-SERVICO.onrender.com/healthz` **a cada 10 min**. O free dá **750 h/mês** de instância — cobre um serviço
  ligado o mês todo (~730 h); com dois serviços acordados o tempo todo, a cota estoura.
- Latência: cada consulta vai do Render até o Turso pela rede. Crie o banco no Turso na região mais próxima da região
  do serviço no Render (ex.: Render *Virginia/Ohio* ↔ Turso *us-east*). As rotas mais usadas (par, voto, ranking)
  agrupam as consultas em lotes/paralelo para fazer poucas idas ao banco.

## Domínio por estado (Render + Cloudflare)

Exemplo com `BASE_DOMAIN=maisfashion.com.br`:

1. **Cloudflare** → zona `maisfashion.com.br` → DNS:
   - `CNAME  *   who-is-more-fashion.onrender.com` (curinga cobre as 27 UFs)
   - `CNAME  @   who-is-more-fashion.onrender.com` (página de escolha de estado; a Cloudflare achata o CNAME no apex)
2. **Render** → serviço → *Settings → Custom Domains*: adicione `*.maisfashion.com.br` e `maisfashion.com.br`
   (o Render pede registros de verificação para o curinga — crie-os na Cloudflare). Se o seu plano não aceitar curinga,
   adicione um a um: `mg.maisfashion.com.br`, `sp.maisfashion.com.br`…
3. Para o Render emitir o certificado, deixe os registros como **DNS only (nuvem cinza)** até o certificado sair.
   Depois pode ativar o proxy (nuvem laranja) com **SSL/TLS = Full (strict)** e manter `TRUST_PROXY=2`.
4. **Domínio próprio para uma UF** (ex.: `fashionsp.com.br`): aponte o DNS para o Render, adicione o domínio no Render
   e coloque em `domains` da UF no `states.json` (ou `STATE_DOMAINS=fashionsp.com.br=sp`).

### 301 do domínio antigo

`whoismorefashionbh.com` e `www.whoismorefashionbh.com` já estão em `legacyDomains` → `mg`.

- **Opção A (pelo app):** mantenha o domínio antigo apontando para o Render e cadastrado em *Custom Domains*. Com
  `BASE_DOMAIN` definido, qualquer acesso responde `301 → https://mg.BASE_DOMAIN/<mesmo caminho e query>`.
- **Opção B (na Cloudflare, sem tocar no app):** *Rules → Redirect Rules* na zona antiga:
  quando `Hostname` é `whoismorefashionbh.com` ou `www…` → *Dynamic* `concat("https://mg.maisfashion.com.br", http.request.uri.path)`,
  status **301**, *Preserve query string* ligado. O DNS do domínio antigo precisa estar com proxy (nuvem laranja).

Os caminhos antigos (`/ranking`, `/planos`, `/remover`, `/login`, `/modelo/verificar`) existem iguais no novo app, então os links continuam funcionando.
Lembre de atualizar o link na bio do Instagram e a URL de retorno/webhook no Mercado Pago.

## Estrutura

```
config/states.json     27 UFs, preços, horários, domínios antigos
config/terms.json      termo + aviso de privacidade (versionados)
src/db.js              conexão libSQL/Turso, schema e helpers (get/all/run/batch)
src/server.js          app Express, resolução de UF, rotas
src/game.js            duelos, Elo, ranking, Fashion of the Day, finais, reações
src/profiles.js        regra de elegibilidade (consentimento) e retirada
src/angel.js           Angel’s Area: e-mail, SMS, CPF/18+, termo, foto, área da modelo
src/purchases.js       planos, impulso, checkout, status de pagamento
src/sessions.js        visitante, sessão, contas (scrypt), login/logout
src/admin.js           painel: revisão, fotos, indicações, remoções, prêmios, demonstração
src/demo.js            perfis de demonstração (criar/remover por UF)
src/adapters/          pagamento, mensagens, identidade (stubs marcados [STUB DEV])
views/                 páginas (HTML do site original parametrizado)
public/static/         app.mjs (JS original adaptado), fundo, fonte
scripts/seed.js        perfis de demonstração para dev (imagens geradas)
test/                  testes (node:test)
```

## Limitações conhecidas

- Banco no Turso: os dados sobrevivem a deploys e ao sono do Render free. Gravações que precisam ser atômicas (voto,
  final, pagamento/impulso, troca de foto, retirada) vão num único `batch` transacional. Chaves estrangeiras não são
  garantidas no Turso (PRAGMA por conexão); o código apaga dependências explicitamente.
- Limitador de login em memória: uma instância (com várias, cada uma teria seu contador).
- Elo: a nota usada no cálculo é lida milissegundos antes da gravação; votos simultâneos na mesma modelo podem usar a nota
  de um instante antes (a soma é relativa, nenhum voto se perde).
- Limite de votos grátis é por cookie de visitante (limpar cookies reinicia a cota); o teto de 250/2 min continua valendo.
- Adaptadores reais (Mercado Pago, Resend/Twilio, provedor de CPF) foram escritos conforme a documentação pública, mas **não foram testados contra as contas reais** — valide em sandbox.
- Os horários do texto da página (“20h”, “21h”) são fixos no HTML; se mudar `schedule`, ajuste os textos.
- Sessões são por host: entrar em `mg.` não loga em `sp.` (a conta é a mesma, basta entrar de novo).
- A trilha sonora é um loop sintetizado gerado pelo servidor (o MP3 original não estava no espelho).
