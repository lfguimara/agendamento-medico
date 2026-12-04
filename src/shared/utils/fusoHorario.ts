// Conversões entre instantes (Date, sempre em UTC) e horário local da clínica.
// Os horários de atendimento ("08:00"-"12:00") são locais; as consultas são gravadas em UTC.
// Usa Intl com o fuso explícito, então não depende do fuso do servidor (no Render é UTC).

export const FUSO_CLINICA = process.env.FUSO_HORARIO ?? 'America/Sao_Paulo';

const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatador(fuso: string) {
  let f = formatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatadores.set(fuso, f);
  }
  return f;
}

export type PartesLocais = {
  /** Data local no formato YYYY-MM-DD */
  data: string;
  /** 0 = domingo ... 6 = sábado */
  diaSemana: number;
  /** Minutos desde a meia-noite local (com fração dos segundos) */
  minutosDoDia: number;
};

function componentes(instante: Date, fuso: string) {
  const p = Object.fromEntries(formatador(fuso).formatToParts(instante).map((x) => [x.type, x.value]));
  return {
    ano: Number(p.year),
    mes: Number(p.month),
    dia: Number(p.day),
    hora: Number(p.hour),
    minuto: Number(p.minute),
    segundo: Number(p.second),
  };
}

/** Diz que dia e hora um instante é no fuso da clínica */
export function partesLocais(instante: Date, fuso = FUSO_CLINICA): PartesLocais {
  const c = componentes(instante, fuso);
  const data = `${c.ano}-${String(c.mes).padStart(2, '0')}-${String(c.dia).padStart(2, '0')}`;
  return {
    data,
    diaSemana: diaDaSemana(data),
    minutosDoDia: c.hora * 60 + c.minuto + c.segundo / 60,
  };
}

/** Dia da semana de uma data YYYY-MM-DD (0 = domingo) */
export function diaDaSemana(data: string): number {
  const [ano, mes, dia] = data.split('-').map(Number);
  return new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay();
}

// Diferença (ms) entre o relógio local do fuso e o UTC naquele instante. Ex.: -3h em São Paulo.
function deslocamento(instante: Date, fuso: string) {
  const c = componentes(instante, fuso);
  const comoSeFosseUtc = Date.UTC(c.ano, c.mes - 1, c.dia, c.hora, c.minuto, c.segundo);
  return comoSeFosseUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

/** Instante correspondente a uma data local + minutos desde a meia-noite, no fuso da clínica */
export function instanteLocal(data: string, minutosDoDia: number, fuso = FUSO_CLINICA): Date {
  const [ano, mes, dia] = data.split('-').map(Number);
  const ingenuo = Date.UTC(ano, mes - 1, dia, 0, minutosDoDia);
  // Duas passadas: a segunda corrige datas próximas de uma troca de horário de verão
  let t = ingenuo - deslocamento(new Date(ingenuo), fuso);
  t = ingenuo - deslocamento(new Date(t), fuso);
  return new Date(t);
}

/** "08:30" -> 510 */
export function paraMinutos(hora: string): number {
  const [h, m] = hora.split(':').map(Number);
  return h * 60 + m;
}

/** 510 -> "08:30" */
export function paraHora(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = Math.round(minutos % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
