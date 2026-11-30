import { createRemoteJWKSet, jwtVerify } from "jose";
import type { MiddlewareHandler } from "hono";
import type { Ambiente } from "./types";

/**
 * O login é feito pelo Cloudflare Access (código de 6 dígitos por e-mail).
 * Toda requisição que chega aqui já passou pelo Access, que envia o JWT
 * no header "Cf-Access-Jwt-Assertion". Validamos a assinatura e o "aud"
 * para garantir que a requisição não contornou o Access.
 */
const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export const autenticar: MiddlewareHandler<Ambiente> = async (c, next) => {
  if (c.env.AMBIENTE === "local") {
    c.set("email", c.env.EMAIL_DEV || "sindico@local");
    return next();
  }

  // Falha fechada: sem Access configurado, ninguém entra.
  if (!c.env.ACCESS_TEAM_DOMAIN || !c.env.ACCESS_AUD) {
    return c.text("Acesso ainda não configurado", 503);
  }

  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token) return c.text("Acesso não autorizado", 401);

  const dominio = `https://${c.env.ACCESS_TEAM_DOMAIN}`;
  let chaves = jwks.get(dominio);
  if (!chaves) {
    chaves = createRemoteJWKSet(new URL(`${dominio}/cdn-cgi/access/certs`));
    jwks.set(dominio, chaves);
  }

  try {
    const { payload } = await jwtVerify(token, chaves, {
      issuer: dominio,
      audience: c.env.ACCESS_AUD,
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    if (!email) return c.text("Acesso não autorizado", 401);
    c.set("email", email);
  } catch {
    return c.text("Acesso não autorizado", 401);
  }
  return next();
};
