# Who is More Fashion — multiestado (27 UFs)

Clone full-stack do Who is More Fashion BH, agora com **um único código para os 27 estados**.
Duelos de looks (swipe), ranking com planos pagos, impulso de perfil, Fashion of the Day com final do Top 20 e prêmio,
contas com senha, Angel’s Area (verificação 18+ e termo de imagem), pedidos de remoção e painel admin.

- Node.js ≥ 22.13 · Express · SQLite nativo do Node (`node:sqlite`, sem compilação)
- Front-end: o mesmo HTML/CSS/JS do site atual, parametrizado por estado (fonte, fundo e textos reaproveitados)

## Rodar localmente

```bash
npm install
npm run seed        # perfis de EXEMPLO em MG, SP e RJ (imagens ilustrativas geradas, sem pessoas reais)
npm start           # http://localhost:3000
```

Sem `BASE_DOMAIN` o estado vem do caminho: `http://localhost:3000/mg/`, `/sp/`, `/ba/`…
A raiz `/` mostra a escolha de estado. Painel: `http://localhost:3000/admin` (defina `ADMIN_PASSWORD`).

Testes: `npm test` (voto, isolamento por estado, fuso, trava de consentimento, paywall, Fashion of the Day, páginas).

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
| Fashion of the Day | Rodada das 21h30 da véspera às 20h. Às 20h o Top 10 de vitórias vai à final (20h–21h). Das 21h às 21h30, final do Top 20 valendo o prêmio da UF (R$ 500). Sempre no fuso da UF. Reações com emoji. |
| Campeãs | Fechadas automaticamente após 21h30 (`daily_results`); o admin vê quem ganhou o prêmio e marca como pago. |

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
- CPF é guardado só como HMAC (com `APP_SECRET`); menores têm nome e data de nascimento descartados.
- O texto do termo é um **rascunho** — revisar juridicamente antes de publicar.

## Integrações (adaptadores com stub de desenvolvimento)

| Integração | Dev (stub) | Produção | Arquivo |
|---|---|---|---|
| Pagamento | `PAYMENT_PROVIDER=stub` → `/pagamento/simulado` **aprova na hora**. Bloqueado com `NODE_ENV=production`. | `mercadopago`: Checkout Pro (Pix/cartão), webhook em `/api/webhooks/mercadopago` com verificação de assinatura (`MP_WEBHOOK_SECRET`) e reconsulta do pagamento na API. | `src/adapters/payment.js` |
| E-mail / SMS | `MESSAGING_PROVIDER=console` → código aparece no log do servidor. | `http`: Resend (e-mail) + Twilio (SMS). Troque por Zenvia/SES se preferir. | `src/adapters/messaging.js` |
| CPF / idade | `IDENTITY_PROVIDER=stub` → só CPFs de teste: **529.982.247-25** (adulta) e **111.444.777-35** (menor). | `http`: provedor real (Serpro Datavalid, BigDataCorp, idwall…). Ajuste `mapResponse()` ao formato do provedor. | `src/adapters/identity.js` |
| Medição | Banner pede consentimento; sem aceite nada é carregado. | `GTM_ID` (Clarity via GTM). | `public/static/app.mjs` |

## Variáveis de ambiente

Veja `.env.example` (todas comentadas). As essenciais em produção:
`NODE_ENV=production`, `APP_SECRET`, `ADMIN_PASSWORD`, `DB_PATH=/var/data/fashion.db`, `BASE_DOMAIN`,
`PUBLIC_SCHEME=https`, `PAYMENT_PROVIDER=mercadopago` + `MP_ACCESS_TOKEN` + `MP_WEBHOOK_SECRET`,
`MESSAGING_PROVIDER=http` + chaves, `IDENTITY_PROVIDER=http` + chaves, `CONTACT_EMAIL`, `GTM_ID`.

## Deploy no Render

1. Suba o projeto para um repositório Git e, no Render, crie **New → Blueprint** apontando para ele (usa `render.yaml`),
   ou **New → Web Service**: Build `npm install`, Start `npm start`, Health check `/healthz`.
2. Adicione um **Disk** montado em `/var/data` (o SQLite precisa de disco persistente; exige plano pago) e `DB_PATH=/var/data/fashion.db`.
3. Preencha as variáveis marcadas `sync: false`. Rode **uma instância só** (SQLite + limitador de login em memória).
4. Opcional para demo: `SEED_ON_START=1` cria os perfis de exemplo se o banco estiver vazio.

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
src/server.js          app Express, resolução de UF, rotas
src/game.js            duelos, Elo, ranking, Fashion of the Day, finais, reações
src/profiles.js        regra de elegibilidade (consentimento) e retirada
src/angel.js           Angel’s Area: e-mail, SMS, CPF/18+, termo, foto, área da modelo
src/purchases.js       planos, impulso, checkout, status de pagamento
src/sessions.js        visitante, sessão, contas (scrypt), login/logout
src/admin.js           painel: revisão, fotos, indicações, remoções, prêmios
src/adapters/          pagamento, mensagens, identidade (stubs marcados [STUB DEV])
views/                 páginas (HTML do site original parametrizado)
public/static/         app.mjs (JS original adaptado), fundo, fonte
scripts/seed.js        perfis de exemplo com imagens geradas
test/                  testes (node:test)
```

## Limitações conhecidas

- SQLite em disco único: uma instância. Para escalar horizontalmente, migrar para Postgres.
- Limite de votos grátis é por cookie de visitante (limpar cookies reinicia a cota); o teto de 250/2 min continua valendo.
- Adaptadores reais (Mercado Pago, Resend/Twilio, provedor de CPF) foram escritos conforme a documentação pública, mas **não foram testados contra as contas reais** — valide em sandbox.
- Os horários do texto da página (“20h”, “21h”) são fixos no HTML; se mudar `schedule`, ajuste os textos.
- Sessões são por host: entrar em `mg.` não loga em `sp.` (a conta é a mesma, basta entrar de novo).
- A trilha sonora é um loop sintetizado gerado pelo servidor (o MP3 original não estava no espelho).
