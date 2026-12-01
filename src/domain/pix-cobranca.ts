import type { Centavos } from "./dinheiro";

/**
 * Pix "copia e cola" estático (BR Code / EMV-MPM, padrão do Banco Central).
 * Campos: 00 formato, 26 conta (GUI br.gov.bcb.pix + chave), 52 MCC, 53 moeda (986 = BRL),
 * 54 valor, 58 país, 59 nome, 60 cidade, 62 txid, 63 CRC16-CCITT.
 */
function campo(id: string, valor: string): string {
  return `${id}${String(valor.length).padStart(2, "0")}${valor}`;
}

/** Sem acento, só ASCII imprimível, no tamanho máximo do campo. */
function ascii(texto: string, max: number): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .toUpperCase()
    .slice(0, max);
}

export function crc16(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function pixCopiaECola(p: { chave: string; nome: string; cidade: string; valor?: Centavos; txid?: string }): string {
  const conta = campo("00", "br.gov.bcb.pix") + campo("01", p.chave.trim());
  let s =
    campo("00", "01") +
    campo("26", conta) +
    campo("52", "0000") +
    campo("53", "986") +
    (p.valor ? campo("54", (p.valor / 100).toFixed(2)) : "") +
    campo("58", "BR") +
    campo("59", ascii(p.nome, 25)) +
    campo("60", ascii(p.cidade, 15)) +
    campo("62", campo("05", ascii(p.txid ?? "***", 25).replace(/[^A-Z0-9*]/g, "")));
  s += "6304";
  return s + crc16(s);
}
