import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { autenticar } from "../src/auth";
import type { Ambiente, Bindings } from "../src/types";

function app() {
  const a = new Hono<Ambiente>();
  a.use("*", autenticar);
  a.get("/", (c) => c.text(`ok ${c.get("email")}`));
  return a;
}

const base = { AMBIENTE: "staging", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", EMAIL_DEV: "" } as unknown as Bindings;

describe("autenticação", () => {
  it("sem Access configurado, ninguém entra (falha fechada)", async () => {
    const r = await app().request("/", {}, base);
    expect(r.status).toBe(503);
  });

  it("com Access configurado, exige o JWT", async () => {
    const r = await app().request("/", {}, { ...base, ACCESS_TEAM_DOMAIN: "x.cloudflareaccess.com", ACCESS_AUD: "aud" });
    expect(r.status).toBe(401);
  });

  it("localmente usa o e-mail de desenvolvimento", async () => {
    const r = await app().request("/", {}, { ...base, AMBIENTE: "local", EMAIL_DEV: "dev@local" });
    expect(await r.text()).toBe("ok dev@local");
  });
});
