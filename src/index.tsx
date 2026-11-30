import { Hono } from "hono";
import { autenticar } from "./auth";
import type { Ambiente } from "./types";
import { Layout } from "./web/layout";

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

app.get("/", (c) => {
  const u = c.get("usuario")!;
  return c.html(
    <Layout titulo="Início">
      <p class="sub">Residencial Chuí</p>
      <h1>Olá, {u.nome}</h1>
      <p>{u.perfil === "SINDICO" ? "Painel do síndico em construção." : "Sua área de morador em construção."}</p>
    </Layout>,
  );
});

export default app;
