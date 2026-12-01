import { Hono } from "hono";
import { autenticar } from "./auth";
import type { Ambiente } from "./types";
import { Layout } from "./web/layout";
import { sindico } from "./rotas/sindico";
import { garantirContribuicoes } from "./dados/contribuicoes";
import { competenciaAtual } from "./domain/calendario";

const app = new Hono<Ambiente>();

// Saúde do serviço (sem login), usada pelo pipeline após o deploy.
app.get("/saude", (c) => c.json({ ok: true, ambiente: c.env.AMBIENTE }));

app.use("*", autenticar);

// Identifica o usuário cadastrado; e-mail fora do cadastro não entra.
app.use("*", async (c, next) => {
  const usuario = await c.env.DB.prepare(
    "SELECT id, nome, perfil, unidade_id FROM usuario WHERE lower(email) = ?1 AND ativo = 1",
  )
    .bind(c.get("email"))
    .first<{ id: number; nome: string; perfil: "SINDICO" | "MORADOR"; unidade_id: number | null }>();
  if (!usuario) {
    return c.html(
      <Layout titulo="Acesso">
        <h1>Acesso não liberado</h1>
        <p>O e-mail {c.get("email")} ainda não foi convidado pelo síndico.</p>
      </Layout>,
      403,
    );
  }
  c.set("usuario", usuario);
  return next();
});

app.route("/sindico", sindico);

app.get("/", (c) => {
  const u = c.get("usuario")!;
  if (u.perfil === "SINDICO") return c.redirect("/sindico");
  return c.html(
    <Layout titulo="Início">
      <p class="sub">Residencial Chuí</p>
      <h1>Olá, {u.nome}</h1>
      <p>Sua área de morador está em construção.</p>
    </Layout>,
  );
});

/** Agendamento diário (Cron Trigger): cria as contribuições do mês novo no dia 1 (RN01). */
async function agendado(_evento: ScheduledController, env: Ambiente["Bindings"]) {
  const criadas = await garantirContribuicoes(env.DB, competenciaAtual());
  if (criadas) console.log(`Contribuições criadas: ${criadas}`);
}

export default { fetch: app.fetch, scheduled: agendado } satisfies ExportedHandler<Ambiente["Bindings"]>;
