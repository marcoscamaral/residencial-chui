# Instruções do projeto

- Idioma: português do Brasil em código de domínio, mensagens, telas, commits e PRs.
- Dinheiro em centavos inteiros (`Centavos`); nunca `float` para somar ou comparar.
- Regras de negócio puras ficam em `src/domain/` e têm teste em `tests/`. O teste `tests/extratos-reais.test.ts` (23 extratos anonimizados) precisa continuar passando.
- Banco: nova mudança = nova migration numerada em `migrations/`; nunca editar migration já aplicada.
- Lançamentos e auditoria são imutáveis (triggers). Correção é por estorno.
  - Única exceção (#50, migration 0011): na primeira classificação, o lançamento provisório "A classificar" vira o definitivo (mesmo id; mudam só tipo, categoria, descrição e casa). Nunca muda conta, valor, data, origem ou linha do extrato, nem em mês fechado. Regra em `atualizaProvisorio` (`src/domain/classificacao.ts`). Já classificado: estorno + novo.
- Mês fechado só reabre pelo fluxo de reabertura (#67, migration 0017: tabelas `reabertura`/`reabertura_semestre`, `competencia.versao`). PDF de versão nova nunca sobrescreve o anterior (`caminhoPdfMensal`/`caminhoPdfSemestral`).
- SQL e travas (triggers) se testam com `bancoDeTeste()` (`tests/apoio/banco.ts`): SQLite em memória com todas as migrations.
- Privacidade: o morador nunca vê o MEMO do extrato, nomes de pagadores, nem quem está em atraso. Nunca commitar extratos reais, nomes ou CPFs; fixtures só anonimizadas.
- Fluxo: uma branch e um PR por card; o síndico revisa e faz o merge. Ao começar um card, mover para "Em desenvolvimento"; ao abrir o PR, para "Aguardando code review".
- Antes de abrir PR: `npm run typecheck` e `npm test` passando.
