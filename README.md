# Residencial Chuí — Prestação de contas

Sistema para o síndico registrar as contas do condomínio (9 casas) a partir do extrato do banco, e para os moradores acompanharem a prestação de contas.

- Produção: https://residencialchui.pulsotech.workers.dev/
- Especificação: documento "Residencial Chuí — Especificação do Sistema de Contas"

## Stack

| Camada | Tecnologia |
| --- | --- |
| Aplicação | Cloudflare Workers, TypeScript, Hono (JSX no servidor) |
| Banco | Cloudflare D1 (SQLite), migrations em `migrations/` |
| Arquivos | Cloudflare R2 (comprovantes, OFX, PDFs) |
| Login | Cloudflare Access, código de 6 dígitos por e-mail |
| Testes | Vitest |

## Estrutura

```
src/
  domain/        regras puras, sem dependência da Cloudflare (testáveis)
    dinheiro.ts      centavos e formatação BRL
    ofx.ts           leitura do OFX, conciliação (RN12), estornos
    pix.ts           leitura do MEMO de Pix
    contribuicoes.ts alocação de créditos por mês (RN03)
  web/           telas (JSX)
  auth.ts        validação do JWT do Cloudflare Access
  index.tsx      rotas
migrations/      SQL versionado (D1)
tests/           testes; fixtures/nubank = 23 extratos reais anonimizados
```

## Desenvolvimento local

```bash
npm install
npm test                 # testes
npm run db:migrate:local # cria o banco local
npm run dev              # http://localhost:8787 (login simulado como sindico@local)
```

Para entrar localmente, cadastre o usuário no banco local:

```bash
npx wrangler d1 execute DB --local --command \
  "INSERT INTO usuario (email,nome,perfil) VALUES ('sindico@local','Síndico','SINDICO')"
```

## Configuração da Cloudflare (uma vez)

1. **Secrets do repositório** (Settings > Secrets and variables > Actions):
   - `CLOUDFLARE_API_TOKEN`: token com permissão de edição em Workers Scripts, D1 e R2.
   - `CLOUDFLARE_ACCOUNT_ID`: ID da conta (aparece na lateral do painel da Cloudflare).
2. **Actions > Setup Cloudflare > Run workflow**: cria os bancos e buckets de staging e produção e mostra os IDs no resumo.
3. **Preencher `wrangler.jsonc`**: os `database_id` de cada ambiente (PR normal).
4. **Cloudflare Access** (Zero Trust, plano Free): ativar Access no Worker (Settings > Domains & Routes > Enable Cloudflare Access), método One-time PIN, política liberando os e-mails dos moradores. Copiar o *team domain* e o *AUD* da aplicação para `ACCESS_TEAM_DOMAIN` e `ACCESS_AUD` no `wrangler.jsonc`.

## Fluxo de trabalho

- Uma branch e um pull request por entrega; o síndico faz o code review e o merge.
- Merge na `main` → testes → deploy em **staging**.
- Release publicada no GitHub → deploy em **produção**.

## Regras que o código não pode quebrar

- Dinheiro sempre em centavos inteiros.
- Lançamento nunca é alterado nem apagado (trigger no banco); correção é por estorno.
- Mês fechado não recebe lançamento nem reabre.
- Nenhuma tela ou API do morador expõe o MEMO do extrato nem identifica casa em atraso.
- Extratos reais e dados pessoais nunca entram no repositório.
