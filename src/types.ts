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
  usuario?: { id: number; nome: string; perfil: "SINDICO" | "MORADOR"; unidade_id: number | null };
}

export type Ambiente = { Bindings: Bindings; Variables: Variaveis };
