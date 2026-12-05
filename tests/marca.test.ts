import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { d1DeTeste, morador, sindico } from "./apoio/d1";
import { pedir } from "./apoio/app";

const PUBLICO = join(__dirname, "..", "public");

describe("logo marca", () => {
  it("aparece no topo das telas do síndico e do morador, com ícones para o celular", async () => {
    const banco = d1DeTeste();
    sindico(banco.sqlite, 2, "sindico@teste.invalid");
    morador(banco.sqlite, 5, "morador@teste.invalid");
    for (const [email, caminho] of [["sindico@teste.invalid", "/sindico"], ["morador@teste.invalid", "/morador"]] as const) {
      const html = await (await pedir(banco, email, caminho)).text();
      expect(html).toContain('class="marca"');
      expect(html).toContain("/marca/simbolo.webp");
      expect(html).toContain('rel="apple-touch-icon"');
      expect(html).toContain('rel="manifest"');
    }
  });

  it("e-mail sem cadastro vê a logo completa na tela de acesso", async () => {
    const res = await pedir(d1DeTeste(), "estranho@teste.invalid", "/");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("/marca/logo.webp");
  });

  it("todos os arquivos referenciados existem em public/", () => {
    const manifesto = JSON.parse(readFileSync(join(PUBLICO, "manifest.webmanifest"), "utf8")) as { icons: { src: string }[] };
    const arquivos = ["/marca/simbolo.webp", "/marca/logo.webp", "/favicon-32.png", "/apple-touch-icon.png", ...manifesto.icons.map((i) => i.src)];
    for (const a of arquivos) expect(existsSync(join(PUBLICO, a)), a).toBe(true);
  });
});
