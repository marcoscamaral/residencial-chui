export interface Bindings {
  DB: D1Database;
  ARQUIVOS: R2Bucket;
  AMBIENTE: "local" | "staging" | "production";
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  EMAIL_DEV: string;
  /** Chave Pix do condomínio, exibida no extrato da casa (vazia = não exibe) */
  CHAVE_PIX?: string;
  /** Cidade do recebedor no Pix copia e cola (vazia = mostra só a chave) */
  PIX_CIDADE?: string;
}

export interface Variaveis {
  email: string;
  /** sindico: papel a mais do morador (#53); unidade_id null só no síndico antigo ainda sem casa. */
  usuario?: { id: number; nome: string; sindico: boolean; unidade_id: number | null };
}

export type Ambiente = { Bindings: Bindings; Variables: Variaveis };
