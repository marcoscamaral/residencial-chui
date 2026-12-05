import type { Child } from "hono/jsx";
import { raw } from "hono/html";

export type AbaSindico = "painel" | "lancamentos" | "cobrancas" | "fechamento";

const ABAS: { id: AbaSindico; nome: string; href: string }[] = [
  { id: "painel", nome: "Painel", href: "/sindico" },
  { id: "lancamentos", nome: "Lançamentos", href: "/sindico/lancamentos" },
  { id: "cobrancas", nome: "Cobranças", href: "/sindico/cobrancas" },
  { id: "fechamento", nome: "Fechamento", href: "/sindico/fechamento" },
];
// O síndico é morador (#53): o menu do síndico leva à própria casa, e o do morador, ao painel.
const MINHA_CASA = { nome: "Minha casa", href: "/morador" };
const PAINEL_SINDICO = { nome: "Painel do síndico", href: "/sindico" };

const CSS = `
  :root { --fundo:#F5F6F3; --texto:#17201B; --sub:#56615B; --verde:#1F6F54; --verde-escuro:#1F4D3D;
          --borda:#E3E6E1; --alerta:#8A3F08; --despesa:#9A3412; --branco:#FFFFFF; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--fundo); color:var(--texto); font-family: Inter, system-ui, -apple-system, sans-serif; }
  main { max-width: 720px; margin: 0 auto; padding: 24px 20px 96px; display:flex; flex-direction:column; gap:12px; }
  h1 { margin: 0; font-size: 24px; font-weight: 700; }
  h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .sub { margin: 0; color: var(--sub); font-size: 13px; }
  .pequeno { font-size: 12px; color: var(--sub); }
  a { color: var(--verde); }
  .marca { display:flex; align-items:center; gap:10px; align-self:flex-start; min-height:44px; text-decoration:none; color:var(--verde-escuro);
           font-size:12px; font-weight:600; letter-spacing:.12em; text-transform:uppercase; }
  .marca img { width:36px; height:36px; flex:none; }
  .marca strong { font-size:15px; font-weight:800; letter-spacing:.06em; }
  .logo-grande { display:block; width:min(60vw, 200px); height:auto; margin:8px auto 16px; }
  @media print { .marca { min-height:0; } }
  .topo { display:flex; justify-content:space-between; align-items:center; gap:12px; }
  .topo > div { display:flex; flex-direction:column; gap:2px; }
  a.acao { font-size:13px; font-weight:600; text-decoration:none; }
  .voltar { font-size:13px; font-weight:600; text-decoration:none; }
  .cartao { background:var(--branco); border:1px solid var(--borda); border-radius:14px; padding:16px; display:flex; flex-direction:column; gap:10px; }
  .cartao .cab { display:flex; justify-content:space-between; align-items:baseline; gap:8px; }
  .cartao .cab a { font-size:13px; font-weight:600; text-decoration:none; }
  .destaque { background:var(--verde-escuro); color:var(--branco); border-radius:16px; padding:20px; display:flex; flex-direction:column; gap:6px; }
  .destaque .rot, .destaque .pequeno { color:#CFE3D9; font-size:13px; }
  .destaque .valor { font-size:32px; font-weight:700; letter-spacing:-0.5px; }
  .grade2 { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:12px; }
  .indicador { background:var(--branco); border:1px solid var(--borda); border-radius:14px; padding:14px; display:flex; flex-direction:column; gap:4px; }
  .indicador .rot { font-size:12px; color:var(--sub); }
  .indicador .valor { font-size:18px; font-weight:700; }
  .receita { color:var(--verde); } .despesa { color:var(--despesa); } .atencao { color:var(--alerta); font-weight:500; }
  .barra { height:8px; background:#EEF0EC; border-radius:99px; overflow:hidden; }
  .barra > div { height:8px; background:var(--verde); border-radius:99px; }
  .linha { display:flex; justify-content:space-between; align-items:center; gap:8px; }
  .linha > div { display:flex; flex-direction:column; gap:2px; min-width:0; }
  .linha .titulo { font-size:14px; font-weight:500; }
  .linha .valor { font-size:14px; font-weight:600; white-space:nowrap; }
  .lista { display:flex; flex-direction:column; gap:8px; }
  .item { background:var(--branco); border:1px solid var(--borda); border-radius:12px; padding:12px 14px; text-decoration:none; color:inherit; }
  .inativo { opacity:.55; }
  .botao { background:var(--verde); color:var(--branco); border:0; border-radius:12px; min-height:44px; padding:0 16px;
           font:600 15px Inter, system-ui, sans-serif; display:inline-flex; align-items:center; justify-content:center; text-decoration:none; cursor:pointer; }
  .botao.secundario { background:var(--branco); color:var(--texto); border:1px solid #D5DAD3; font-weight:500; font-size:13px; min-height:36px; }
  .botao.largo { width:100%; height:52px; }
  form.campos { display:flex; flex-direction:column; gap:10px; }
  label { display:flex; flex-direction:column; gap:4px; font-size:13px; font-weight:500; }
  select { height:44px; border:1px solid #D5DAD3; border-radius:10px; padding:0 10px; font:15px Inter, system-ui, sans-serif; background:var(--branco); }
  details > summary { cursor:pointer; list-style:none; }
  details > summary::-webkit-details-marker { display:none; }
  details > summary h2::after { content:' ›'; color:var(--sub); }
  details[open] > summary h2::after { content:''; }
  input[type=text], input[type=email], input[type=month], input[type=date], input[type=number] { height:44px; border:1px solid #D5DAD3; border-radius:10px; padding:0 12px; font:15px Inter, system-ui, sans-serif; background:var(--branco); }
  .aviso { border-radius:12px; padding:12px 14px; font-size:13px; line-height:1.45; }
  .aviso.erro { background:#FDECEA; color:#8A1C12; }
  .aviso.ok { background:#E6F2EC; color:var(--verde-escuro); }
  .aviso.info { background:#FFF6E5; color:var(--alerta); }
  .selo { display:inline-block; border-radius:99px; padding:1px 8px; font-size:11px; font-weight:600; background:#FFF6E5; color:var(--alerta); }
  textarea { border:1px solid #D5DAD3; border-radius:10px; padding:10px 12px; font:15px Inter, system-ui, sans-serif; background:var(--branco); resize:vertical; }
  nav.menu { position:fixed; left:0; right:0; bottom:0; height:72px; background:var(--branco); border-top:1px solid var(--borda); display:flex; }
  nav.menu a { flex:1; display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:500; color:var(--sub); text-decoration:none; }
  nav.menu a.ativa { font-weight:700; color:var(--verde); }
`;

/** Layout base, mobile-first, com as cores aprovadas no protótipo. */
export type AbaMorador = "inicio" | "prestacao" | "obras";

export function Layout(props: { titulo: string; aba?: AbaSindico; abaMorador?: AbaMorador; sufixo?: string; sindico?: boolean; logoGrande?: boolean; children: Child }) {
  return (
    <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <meta name="theme-color" content="#F5F6F3" />
        <title>{props.titulo} · Residencial Chuí</title>
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        {/* O Cloudflare Access exige o cookie de login também no manifesto. */}
        <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />
        <style>{raw(CSS)}</style>
      </head>
      <body>
        <main>
          {props.logoGrande ? <LogoGrande /> : <Marca />}
          {props.children}
        </main>
        {props.abaMorador && (
          <nav class="menu" aria-label="Menu do morador">
            {(
              [
                ["inicio", "Início", "/morador"],
                ["prestacao", "Prestação de contas", "/morador/prestacao"],
                ["obras", "Obras", "/morador/obras"],
              ] as const
            ).map(([id, nome, href]) => (
              <a href={`${href}${props.sufixo ?? ""}`} class={id === props.abaMorador ? "ativa" : ""} aria-current={id === props.abaMorador ? "page" : undefined}>
                {nome}
              </a>
            ))}
            {props.sindico && <a href={PAINEL_SINDICO.href}>{PAINEL_SINDICO.nome}</a>}
          </nav>
        )}
        {props.aba && (
          <nav class="menu" aria-label="Menu do síndico">
            {ABAS.map((a) => (
              <a href={a.href} class={a.id === props.aba ? "ativa" : ""} aria-current={a.id === props.aba ? "page" : undefined}>
                {a.nome}
              </a>
            ))}
            <a href={MINHA_CASA.href}>{MINHA_CASA.nome}</a>
          </nav>
        )}
      </body>
    </html>
  );
}

/** Logo marca (símbolo + nome) no topo de todas as telas; leva ao início. */
export function Marca() {
  return (
    <a class="marca" href="/" aria-label="Residencial Chuí: início">
      <img src="/marca/simbolo.webp" width="36" height="36" alt="" />
      <span>
        Residencial <strong>Chuí</strong>
      </span>
    </a>
  );
}

/** Logo marca completa (para telas sem conteúdo, como a de acesso). */
export function LogoGrande() {
  return <img class="logo-grande" src="/marca/logo.webp" width="228" height="277" alt="Residencial Chuí" />;
}

/** Mensagem de retorno após uma ação (via ?ok= ou ?erro= na URL). */
export function Aviso(props: { ok?: string | undefined; erro?: string | undefined }) {
  if (props.erro) return <div class="aviso erro" role="alert">{props.erro}</div>;
  if (props.ok) return <div class="aviso ok" role="status">{props.ok}</div>;
  return null;
}
