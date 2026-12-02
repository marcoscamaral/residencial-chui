import app from "../../src/index";
import type { D1DeTeste } from "./d1";

const r2 = { put: async () => null, get: async () => null } as unknown as R2Bucket;

/**
 * Chama o Worker de verdade (rotas Hono) com o D1 de teste, logado como `email`
 * (modo local: o Cloudflare Access fica de fora, o e-mail vem de EMAIL_DEV).
 */
export async function pedir(banco: D1DeTeste, email: string, caminho: string, init?: RequestInit): Promise<Response> {
  const env = { DB: banco.db, ARQUIVOS: r2, AMBIENTE: "local", EMAIL_DEV: email, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
  return app.fetch(new Request(`http://local.test${caminho}`, init), env as never, ctx);
}

/** POST de formulário (com Origin do próprio sistema, por causa da proteção CSRF). */
export function formulario(campos: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://local.test" },
    body: new URLSearchParams(campos).toString(),
    redirect: "manual",
  };
}
