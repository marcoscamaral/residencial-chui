# Instruções do projeto

- Idioma: português do Brasil em código de domínio, mensagens, telas, commits e PRs.
- Dinheiro em centavos inteiros (`Centavos`); nunca `float` para somar ou comparar.
- Regras de negócio puras ficam em `src/domain/` e têm teste em `tests/`. O teste `tests/extratos-reais.test.ts` (23 extratos anonimizados) precisa continuar passando.
- Banco: nova mudança = nova migration numerada em `migrations/`; nunca editar migration já aplicada.
- Lançamentos e auditoria são imutáveis (triggers). Correção é por estorno.
- Privacidade: o morador nunca vê o MEMO do extrato, nomes de pagadores, nem quem está em atraso. Nunca commitar extratos reais, nomes ou CPFs; fixtures só anonimizadas.
- Fluxo: uma branch e um PR por card; o síndico revisa e faz o merge. Ao começar um card, mover para "Em desenvolvimento"; ao abrir o PR, para "Aguardando code review".
- Antes de abrir PR: `npm run typecheck` e `npm test` passando.
