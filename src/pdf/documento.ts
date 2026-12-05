import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { LOGO_PROPORCAO, logoPng } from "./logo";

/**
 * Construtor simples de relatório A4 em PDF (pdf-lib, fontes padrão, roda no Worker).
 * As fontes padrão usam WinAnsi: acentos do português funcionam; o resto é trocado por equivalente.
 */
const A4 = { largura: 595.28, altura: 841.89 };
const MARGEM = 48;
const VERDE = rgb(0.122, 0.435, 0.329);
const VERDE_ESCURO = rgb(0.122, 0.302, 0.239);
const TEXTO = rgb(0.09, 0.125, 0.106);
const SUB = rgb(0.337, 0.38, 0.357);
const LINHA = rgb(0.89, 0.902, 0.882);
const DESPESA = rgb(0.604, 0.204, 0.071);
/** Altura do logo no cabeçalho (pt). */
const LOGO_ALTURA = 64;

export type Tom = "receita" | "despesa" | "sub" | "azul";
const CORES: Record<Tom, ReturnType<typeof rgb>> = {
  receita: VERDE,
  despesa: DESPESA,
  sub: SUB,
  azul: rgb(0.13, 0.33, 0.6),
};

const TROCAS: Record<string, string> = { "−": "-", "–": "-", "—": "-", "“": '"', "”": '"', "‘": "'", "’": "'", " ": " ", "›": ">", "‹": "<" };

export class RelatorioPdf {
  private doc!: PDFDocument;
  private fonte!: PDFFont;
  private negrito!: PDFFont;
  private logo!: PDFImage;
  private pagina!: PDFPage;
  private y = 0;
  private paginas: PDFPage[] = [];
  /** Tamanho da página: A4 retrato, ou paisagem (#56). */
  private readonly pag: { largura: number; altura: number };

  private constructor(
    private readonly titulo: string,
    private readonly rodape: string,
    paisagem: boolean,
  ) {
    this.pag = paisagem ? { largura: A4.altura, altura: A4.largura } : A4;
  }

  static async criar(titulo: string, rodape: string, opcoes: { paisagem?: boolean } = {}): Promise<RelatorioPdf> {
    const r = new RelatorioPdf(titulo, rodape, !!opcoes.paisagem);
    r.doc = await PDFDocument.create();
    r.doc.setTitle(titulo);
    r.doc.setAuthor("Residencial Chuí");
    r.doc.setCreator("Sistema de contas do Residencial Chuí");
    r.fonte = await r.doc.embedFont(StandardFonts.Helvetica);
    r.negrito = await r.doc.embedFont(StandardFonts.HelveticaBold);
    r.logo = await r.doc.embedPng(logoPng());
    r.novaPagina();
    return r;
  }

  /** Troca caracteres fora do WinAnsi para não quebrar a geração. */
  limpar(texto: string): string {
    let s = "";
    for (const ch of texto) {
      const t = TROCAS[ch] ?? ch;
      try {
        this.fonte.encodeText(t);
        s += t;
      } catch {
        s += "?";
      }
    }
    return s;
  }

  private novaPagina() {
    this.pagina = this.doc.addPage([this.pag.largura, this.pag.altura]);
    this.paginas.push(this.pagina);
    this.y = this.pag.altura - MARGEM;
  }

  private garantir(altura: number) {
    if (this.y - altura < MARGEM + 24) this.novaPagina();
  }

  private largura(texto: string, tamanho: number, negrito = false) {
    return (negrito ? this.negrito : this.fonte).widthOfTextAtSize(texto, tamanho);
  }

  /** Corta o texto para caber na largura, com reticências. */
  private caber(texto: string, max: number, tamanho: number, negrito = false): string {
    let t = this.limpar(texto);
    if (this.largura(t, tamanho, negrito) <= max) return t;
    while (t.length > 1 && this.largura(`${t}...`, tamanho, negrito) > max) t = t.slice(0, -1);
    return `${t}...`;
  }

  /** Cabeçalho do relatório, com o logo do condomínio à direita. */
  cabecalho(subtitulo: string, titulo: string, detalhe: string) {
    const larguraLogo = LOGO_ALTURA * LOGO_PROPORCAO;
    this.pagina.drawImage(this.logo, {
      x: this.pag.largura - MARGEM - larguraLogo,
      y: this.y - LOGO_ALTURA,
      width: larguraLogo,
      height: LOGO_ALTURA,
    });
    const max = this.pag.largura - 2 * MARGEM - larguraLogo - 12;
    this.pagina.drawText(this.caber(subtitulo, max, 10), { x: MARGEM, y: this.y - 10, size: 10, font: this.fonte, color: SUB });
    this.pagina.drawText(this.caber(titulo, max, 22, true), { x: MARGEM, y: this.y - 34, size: 22, font: this.negrito, color: TEXTO });
    this.pagina.drawText(this.caber(detalhe, max, 10), { x: MARGEM, y: this.y - 52, size: 10, font: this.fonte, color: SUB });
    this.y -= 72;
  }

  /** Faixa de destaque (ex.: saldo final). */
  destaque(rotulo: string, valor: string, nota?: string) {
    this.garantir(70);
    const h = nota ? 62 : 50;
    this.pagina.drawRectangle({ x: MARGEM, y: this.y - h, width: this.pag.largura - 2 * MARGEM, height: h, color: VERDE_ESCURO });
    this.pagina.drawText(this.limpar(rotulo), { x: MARGEM + 14, y: this.y - 18, size: 10, font: this.fonte, color: rgb(0.81, 0.89, 0.85) });
    this.pagina.drawText(this.limpar(valor), { x: MARGEM + 14, y: this.y - 40, size: 20, font: this.negrito, color: rgb(1, 1, 1) });
    if (nota) this.pagina.drawText(this.limpar(nota), { x: MARGEM + 14, y: this.y - 55, size: 9, font: this.fonte, color: rgb(0.81, 0.89, 0.85) });
    this.y -= h + 16;
  }

  secao(titulo: string) {
    this.garantir(40);
    this.y -= 6;
    this.pagina.drawText(this.limpar(titulo), { x: MARGEM, y: this.y - 12, size: 13, font: this.negrito, color: TEXTO });
    this.y -= 18;
    this.pagina.drawLine({ start: { x: MARGEM, y: this.y }, end: { x: this.pag.largura - MARGEM, y: this.y }, thickness: 0.8, color: LINHA });
    this.y -= 8;
  }

  paragrafo(texto: string, cor = SUB) {
    const max = this.pag.largura - 2 * MARGEM;
    const palavras = this.limpar(texto).split(" ");
    let linha = "";
    for (const p of palavras) {
      const teste = linha ? `${linha} ${p}` : p;
      if (this.largura(teste, 10) > max) {
        this.garantir(14);
        this.pagina.drawText(linha, { x: MARGEM, y: this.y - 10, size: 10, font: this.fonte, color: cor });
        this.y -= 14;
        linha = p;
      } else linha = teste;
    }
    if (linha) {
      this.garantir(14);
      this.pagina.drawText(linha, { x: MARGEM, y: this.y - 10, size: 10, font: this.fonte, color: cor });
      this.y -= 14;
    }
    this.y -= 4;
  }

  /**
   * Linha de tabela: colunas com largura relativa; a última coluna (valor) alinha à direita.
   * `tom`: "receita" | "despesa" colore o valor.
   */
  linha(
    colunas: string[],
    opcoes: {
      negrito?: boolean;
      tom?: "receita" | "despesa";
      pesos?: number[];
      cabecalho?: boolean;
      /** cor de cada coluna (sobrepõe o tom) */
      cores?: (Tom | undefined)[];
      /** tamanho da letra (padrão 10; cabeçalho 9) */
      tamanho?: number;
      /** false: a última coluna fica à esquerda, como as outras (grades) */
      ultimaADireita?: boolean;
    } = {},
  ) {
    this.garantir(18);
    const total = this.pag.largura - 2 * MARGEM;
    const pesos = opcoes.pesos ?? colunas.map((_, i) => (i === colunas.length - 1 ? 1 : (3 / (colunas.length - 1 || 1))));
    const soma = pesos.reduce((s, p) => s + p, 0);
    const tamanho = opcoes.tamanho ?? (opcoes.cabecalho ? 9 : 10);
    let x = MARGEM;
    colunas.forEach((col, i) => {
      const w = (pesos[i]! / soma) * total;
      const ultima = i === colunas.length - 1;
      const negrito = !!opcoes.negrito || !!opcoes.cabecalho;
      const texto = this.caber(col, w - 6, tamanho, negrito);
      const propria = opcoes.cores?.[i];
      const cor = propria
        ? CORES[propria]
        : opcoes.cabecalho
          ? SUB
          : ultima && opcoes.tom === "receita"
            ? VERDE
            : ultima && opcoes.tom === "despesa"
              ? DESPESA
              : TEXTO;
      const xt = ultima && colunas.length > 1 && opcoes.ultimaADireita !== false ? x + w - this.largura(texto, tamanho, negrito) : x;
      this.pagina.drawText(texto, { x: xt, y: this.y - 11, size: tamanho, font: negrito ? this.negrito : this.fonte, color: cor });
      x += w;
    });
    this.y -= 16;
    if (opcoes.cabecalho) {
      this.pagina.drawLine({ start: { x: MARGEM, y: this.y + 2 }, end: { x: this.pag.largura - MARGEM, y: this.y + 2 }, thickness: 0.5, color: LINHA });
      this.y -= 2;
    }
  }

  espaco(pts = 8) {
    this.y -= pts;
  }

  /** Gráfico de barras agrupadas (receitas × despesas por mês). */
  barras(rotulos: string[], series: { nome: string; valores: number[]; cor: "receita" | "despesa" }[], formatar: (v: number) => string) {
    const altura = 150;
    this.garantir(altura + 40);
    const largura = this.pag.largura - 2 * MARGEM;
    const base = this.y - altura;
    const max = Math.max(1, ...series.flatMap((s) => s.valores));
    const grupo = largura / rotulos.length;
    const barra = Math.min(22, (grupo - 12) / series.length);
    this.pagina.drawLine({ start: { x: MARGEM, y: base }, end: { x: MARGEM + largura, y: base }, thickness: 0.8, color: LINHA });
    rotulos.forEach((r, i) => {
      const x0 = MARGEM + i * grupo + (grupo - barra * series.length) / 2;
      series.forEach((s, j) => {
        const h = (s.valores[i]! / max) * (altura - 24);
        this.pagina.drawRectangle({ x: x0 + j * barra, y: base, width: barra - 2, height: Math.max(0.5, h), color: s.cor === "receita" ? VERDE : DESPESA });
      });
      const t = this.limpar(r);
      this.pagina.drawText(t, { x: MARGEM + i * grupo + grupo / 2 - this.largura(t, 8) / 2, y: base - 12, size: 8, font: this.fonte, color: SUB });
    });
    this.pagina.drawText(this.limpar(`máx. ${formatar(max)}`), { x: MARGEM, y: this.y - 8, size: 8, font: this.fonte, color: SUB });
    let lx = MARGEM + largura;
    for (const s of [...series].reverse()) {
      const t = this.limpar(s.nome);
      lx -= this.largura(t, 8) + 18;
      this.pagina.drawRectangle({ x: lx, y: this.y - 8, width: 8, height: 8, color: s.cor === "receita" ? VERDE : DESPESA });
      this.pagina.drawText(t, { x: lx + 11, y: this.y - 8, size: 8, font: this.fonte, color: SUB });
    }
    this.y = base - 26;
  }

  async salvar(): Promise<Uint8Array> {
    const n = this.paginas.length;
    this.paginas.forEach((p, i) => {
      const t = this.limpar(`${this.rodape} · página ${i + 1} de ${n}`);
      p.drawText(t, { x: MARGEM, y: 28, size: 8, font: this.fonte, color: SUB });
    });
    return this.doc.save();
  }
}
