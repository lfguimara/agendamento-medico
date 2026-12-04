import { paraMinutos } from '../../shared/utils/fusoHorario';

type Faixa = { inicio: string; fim: string };

// Funções puras de agenda, usadas pelo AgendaService e pelo ConsultaService.
// Ficam fora dos services para não criar dependência circular entre os módulos.

/** A consulta [minutosDoDia, minutosDoDia + duracao) cabe inteira em alguma faixa de atendimento? */
export function dentroDoExpediente(faixas: Faixa[], minutosDoDia: number, duracaoMinutos: number) {
  return faixas.some(
    (f) => paraMinutos(f.inicio) <= minutosDoDia && minutosDoDia + duracaoMinutos <= paraMinutos(f.fim),
  );
}

/** Intervalos [aInicio, aFim) e [bInicio, bFim) se sobrepõem? Encostar não conta. */
export function sobrepoe<T extends number | string>(aInicio: T, aFim: T, bInicio: T, bFim: T) {
  return aInicio < bFim && bInicio < aFim;
}
