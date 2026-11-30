import type { Child } from "hono/jsx";

/** Layout base, mobile-first, com as cores aprovadas no protótipo. */
export function Layout(props: { titulo: string; children: Child }) {
  return (
    <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.titulo} · Residencial Chuí</title>
        <style>{`
          :root { --fundo:#F5F6F3; --texto:#17201B; --sub:#56615B; --verde:#1F6F54; --verde-escuro:#1F4D3D; --borda:#E3E6E1; --alerta:#8A3F08; }
          * { box-sizing: border-box; }
          body { margin:0; background:var(--fundo); color:var(--texto); font-family: Inter, system-ui, -apple-system, sans-serif; }
          main { max-width: 720px; margin: 0 auto; padding: 24px 20px; }
          h1 { margin: 0 0 12px; font-size: 24px; }
          .sub { margin: 0; color: var(--sub); font-size: 13px; }
          a { color: var(--verde); }
        `}</style>
      </head>
      <body>
        <main>{props.children}</main>
      </body>
    </html>
  );
}
