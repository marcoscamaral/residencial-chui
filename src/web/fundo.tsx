import { formatarBRL } from "../domain/dinheiro";
import { formatarData } from "../domain/calendario";
import { NOME_ORIGEM, mesCurto, type SaldoDoFundo } from "../domain/fundo";

/** De onde veio o valor do card (#57). */
export function origemDoSaldo(s: SaldoDoFundo): string {
  if (!s.base) return "aplicações e resgates lançados (nenhum saldo informado ainda)";
  if (s.base.data === s.data) return NOME_ORIGEM[s.base.origem];
  return `${NOME_ORIGEM[s.base.origem]} de ${formatarData(s.base.data)} + aplicações e resgates`;
}

/** Card "Fundo de reserva em <mês anterior>" (painel do síndico e início do morador). */
export function CartaoFundo(props: { saldo: SaldoDoFundo; children?: unknown }) {
  const s = props.saldo;
  return (
    <section class="cartao" aria-label="Fundo de reserva">
      <div class="cab">
        <h2>Fundo de reserva em {mesCurto(s.competencia)}</h2>
        {s.previa && <span class="selo">prévia — mês não fechado</span>}
      </div>
      <span style="font-size:24px;font-weight:700">{formatarBRL(s.valor)}</span>
      <span class="pequeno">
        Posição de {formatarData(s.data)} · {origemDoSaldo(s)}
      </span>
      {s.semRendimentoDesde && <span class="pequeno atencao">sem o rendimento desde {formatarData(s.semRendimentoDesde, true)}</span>}
      {props.children}
    </section>
  );
}
