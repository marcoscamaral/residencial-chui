import { Hono } from "hono";
import type { Ambiente } from "../types";
import { Layout } from "../web/layout";
import { formatarBRL } from "../domain/dinheiro";
import { formatarData, nomeDaCompetencia } from "../domain/calendario";
import { ordenarPorPeriodo } from "../domain/importacao";
import type { ExtratoOfx } from "../domain/ofx";
import { contarPendentes, importarExtrato, lerArquivo, ultimasImportacoes, type ResultadoImportacao } from "../dados/extrato";

/** Extrato do banco (montado em /sindico/extrato; acesso só do síndico). */
export const extrato = new Hono<Ambiente>();

const TAMANHO_MAXIMO = 2 * 1024 * 1024;

extrato.get("/importar", async (c) => {
  const [importacoes, pendentes] = await Promise.all([ultimasImportacoes(c.env.DB), contarPendentes(c.env.DB)]);
  return c.html(
    <Layout titulo="Importar extrato" aba="lancamentos">
      <a class="voltar" href="/sindico">‹ Painel</a>
      <h1>Importar extrato</h1>
      <section class="cartao">
        <span class="sub">
          No app do Nubank: Conta › Extrato › exportar em <strong>OFX</strong>, um arquivo por mês. Pode enviar vários de
          uma vez; linhas já importadas são ignoradas.
        </span>
        <form class="campos" method="post" action="/sindico/extrato/importar" enctype="multipart/form-data">
          <label>
            Arquivos OFX
            <input type="file" name="arquivos" accept=".ofx,application/x-ofx" multiple required />
          </label>
          <button class="botao" type="submit">
            Importar
          </button>
        </form>
      </section>
      {pendentes > 0 && (
        <div class="aviso info">
          {pendentes} {pendentes === 1 ? "linha aguarda" : "linhas aguardam"} classificação.
        </div>
      )}
      <section class="cartao">
        <h2>Últimas importações</h2>
        {importacoes.length === 0 && <span class="sub">Nenhum extrato importado ainda.</span>}
        {importacoes.map((i) => (
          <div class="linha">
            <div>
              <span class="titulo">{nomeDaCompetencia(i.periodo_inicio.slice(0, 7))}</span>
              <span class="pequeno">
                {formatarData(i.periodo_inicio, true)} a {formatarData(i.periodo_fim, true)} · {i.linhas} novas · enviado em{" "}
                {formatarData(i.importado_em)}
              </span>
            </div>
            <span class="valor">{formatarBRL(i.saldo_final_arquivo)}</span>
          </div>
        ))}
      </section>
    </Layout>,
  );
});

extrato.post("/importar", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const enviados = ([] as unknown[]).concat(form.arquivos ?? []).filter((f): f is File => f instanceof File && f.size > 0);
  const usuarioId = c.get("usuario")!.id;

  const resultados: ResultadoImportacao[] = [];
  const lidos: { nome: string; bytes: ArrayBuffer; extrato: ExtratoOfx }[] = [];
  for (const f of enviados) {
    if (f.size > TAMANHO_MAXIMO) {
      resultados.push({ ok: false, nome: f.name, erro: "Arquivo maior que 2 MB." });
      continue;
    }
    const bytes = await f.arrayBuffer();
    const lido = lerArquivo({ nome: f.name, bytes });
    if (!lido.ok) resultados.push({ ok: false, nome: f.name, erro: lido.erro });
    else lidos.push({ nome: f.name, bytes, extrato: lido.extrato });
  }

  // Importa em ordem de data: o saldo de cada mês depende do anterior.
  for (const a of ordenarPorPeriodo(lidos)) {
    resultados.push(await importarExtrato(c.env, a, a.extrato, usuarioId));
  }
  const pendentes = await contarPendentes(c.env.DB);

  return c.html(
    <Layout titulo="Importação" aba="lancamentos">
      <a class="voltar" href="/sindico/extrato/importar">‹ Importar extrato</a>
      <h1>Resultado da importação</h1>
      {enviados.length === 0 && <div class="aviso erro">Nenhum arquivo enviado.</div>}
      <div class="lista">
        {resultados.map((r) =>
          r.ok ? (
            <section class="cartao">
              <div class="cab">
                <h2>{nomeDaCompetencia(r.plano.competencia)}</h2>
                <span class="sub">{r.nome}</span>
              </div>
              <span class="sub">
                {formatarData(r.extrato.inicio)} a {formatarData(r.extrato.fim)} · saldo final {formatarBRL(r.extrato.saldoFinal)}
              </span>
              <span class="sub">
                {r.plano.novas.length} {r.plano.novas.length === 1 ? "linha nova" : "linhas novas"}
                {r.plano.repetidas ? ` · ${r.plano.repetidas} já importadas` : ""}
                {r.plano.estornos.size ? ` · ${r.plano.estornos.size} de estorno do banco (classificadas)` : ""}
                {r.plano.rendimento ? ` · rendimento ${formatarBRL(r.plano.rendimento)} lançado` : ""}
              </span>
            </section>
          ) : (
            <div class="aviso erro" role="alert">
              <strong>{r.nome}</strong>: {r.erro}
            </div>
          ),
        )}
      </div>
      {pendentes > 0 ? (
        <div class="aviso info">
          {pendentes} {pendentes === 1 ? "linha aguarda" : "linhas aguardam"} classificação.
        </div>
      ) : (
        <div class="aviso ok">Nenhuma linha aguardando classificação.</div>
      )}
    </Layout>,
  );
});
