import { Prisma, type PrismaClient } from '../../generated/prisma/client';
import { StatusConsulta } from '../../generated/prisma/enums';
import { prisma } from '../../lib/prisma';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors/AppError';
import { partesLocais } from '../../shared/utils/fusoHorario';
import { dentroDoExpediente } from '../agenda/agenda.regras';
import type { AgendarConsultaDTO, ListarConsultasFiltros } from './consulta.schema';

export const DURACAO_CONSULTA_MINUTOS = 30;
export const ANTECEDENCIA_CANCELAMENTO_HORAS = 24;

const MINUTO_MS = 60 * 1000;
const HORA_MS = 60 * MINUTO_MS;

const MENSAGEM_CONFLITO = 'Médico já possui consulta agendada nesse horário';

// Código do PostgreSQL para violação de exclusion constraint
// (consultas_sem_conflito_medico, criada na migration 20261204120000_consultas_sem_conflito)
const PG_EXCLUSION_VIOLATION = '23P01';

// Com o driver adapter (@prisma/adapter-pg), o Prisma não tem um código próprio para esse
// erro: ele chega como PrismaClientKnownRequestError com o código original do Postgres no meta.
export function ehConflitoDeHorario(erro: unknown): boolean {
  if (!(erro instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const causa = (erro.meta?.driverAdapterError as { cause?: { originalCode?: string } } | undefined)?.cause;
  return causa?.originalCode === PG_EXCLUSION_VIOLATION;
}

const incluirRelacoes = {
  paciente: { select: { id: true, nome: true } },
  medico: { select: { id: true, nome: true, especialidade: true } },
} as const;

// `agora` é injetável para que os testes controlem a data atual (regras de passado e 24h)
export class ConsultaService {
  constructor(
    private readonly db: PrismaClient = prisma,
    private readonly agora: () => Date = () => new Date(),
  ) {}

  listar(filtros: ListarConsultasFiltros = {}) {
    return this.db.consulta.findMany({
      where: filtros,
      include: incluirRelacoes,
      orderBy: { dataHora: 'asc' },
    });
  }

  async buscarPorId(id: string) {
    const consulta = await this.db.consulta.findUnique({ where: { id }, include: incluirRelacoes });
    if (!consulta) throw new NotFoundError('Consulta');
    return consulta;
  }

  async agendar({ pacienteId, medicoId, dataHora }: AgendarConsultaDTO) {
    // Regra 2: não agendar no passado
    if (dataHora.getTime() <= this.agora().getTime()) {
      throw new AppError('Não é possível agendar consulta no passado');
    }

    const [paciente, medico] = await Promise.all([
      this.db.paciente.findUnique({ where: { id: pacienteId } }),
      this.db.medico.findUnique({ where: { id: medicoId } }),
    ]);
    if (!paciente) throw new NotFoundError('Paciente');
    if (!medico) throw new NotFoundError('Médico');

    const duracaoMs = DURACAO_CONSULTA_MINUTOS * MINUTO_MS;
    const fimConsulta = new Date(dataHora.getTime() + duracaoMs);

    // Regra 8: a consulta inteira precisa caber numa faixa de atendimento do médico
    // naquele dia da semana (horários no fuso da clínica)
    const local = partesLocais(dataHora);
    const faixas = await this.db.horarioAtendimento.findMany({
      where: { medicoId, diaSemana: local.diaSemana },
    });
    if (!dentroDoExpediente(faixas, local.minutosDoDia, DURACAO_CONSULTA_MINUTOS)) {
      throw new AppError('Horário fora do expediente do médico');
    }

    // Regra 9: não pode cair em um bloqueio da agenda (férias, congresso...)
    const bloqueio = await this.db.bloqueioAgenda.findFirst({
      where: { medicoId, inicio: { lt: fimConsulta }, fim: { gt: dataHora } },
    });
    if (bloqueio) {
      throw new AppError('Médico indisponível nesse horário');
    }

    // Regra 1: médico não pode ter duas consultas no mesmo horário.
    // Duas consultas conflitam se começam a menos de DURACAO_CONSULTA_MINUTOS uma da outra.
    const conflito = await this.db.consulta.findFirst({
      where: {
        medicoId,
        status: StatusConsulta.AGENDADA,
        dataHora: {
          gt: new Date(dataHora.getTime() - duracaoMs),
          lt: new Date(dataHora.getTime() + duracaoMs),
        },
      },
    });
    if (conflito) {
      throw new ConflictError(MENSAGEM_CONFLITO);
    }

    // A verificação acima não impede duas requisições simultâneas para o mesmo horário.
    // Quem garante é a exclusion constraint do banco: a segunda gravação falha e vira 409.
    try {
      return await this.db.consulta.create({
        data: { pacienteId, medicoId, dataHora },
        include: incluirRelacoes,
      });
    } catch (erro) {
      if (ehConflitoDeHorario(erro)) throw new ConflictError(MENSAGEM_CONFLITO);
      throw erro;
    }
  }

  async cancelar(id: string) {
    const consulta = await this.buscarPorId(id);

    if (consulta.status !== StatusConsulta.AGENDADA) {
      throw new AppError(`Consulta com status ${consulta.status} não pode ser cancelada`);
    }

    // Regra 3: cancelamento só com até 24h de antecedência
    const antecedenciaMs = consulta.dataHora.getTime() - this.agora().getTime();
    if (antecedenciaMs < ANTECEDENCIA_CANCELAMENTO_HORAS * HORA_MS) {
      throw new AppError(
        `Cancelamento só é permitido com ${ANTECEDENCIA_CANCELAMENTO_HORAS}h de antecedência`,
      );
    }

    return this.db.consulta.update({
      where: { id },
      data: { status: StatusConsulta.CANCELADA },
      include: incluirRelacoes,
    });
  }

  async concluir(id: string) {
    const consulta = await this.buscarPorId(id);

    if (consulta.status !== StatusConsulta.AGENDADA) {
      throw new AppError(`Consulta com status ${consulta.status} não pode ser concluída`);
    }
    if (consulta.dataHora.getTime() > this.agora().getTime()) {
      throw new AppError('Não é possível concluir uma consulta que ainda não aconteceu');
    }

    return this.db.consulta.update({
      where: { id },
      data: { status: StatusConsulta.CONCLUIDA },
      include: incluirRelacoes,
    });
  }
}
