import type { PrismaClient } from '../../generated/prisma/client';
import { StatusConsulta } from '../../generated/prisma/enums';
import { prisma } from '../../lib/prisma';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors/AppError';
import {
  FUSO_CLINICA,
  diaDaSemana,
  instanteLocal,
  paraHora,
  paraMinutos,
} from '../../shared/utils/fusoHorario';
import { DURACAO_CONSULTA_MINUTOS } from '../consultas/consulta.service';
import { sobrepoe } from './agenda.regras';
import type { CriarBloqueioDTO, CriarHorarioDTO } from './agenda.schema';

const MINUTO_MS = 60 * 1000;
const DURACAO_MS = DURACAO_CONSULTA_MINUTOS * MINUTO_MS;

export class AgendaService {
  constructor(
    private readonly db: PrismaClient = prisma,
    private readonly agora: () => Date = () => new Date(),
  ) {}

  private async garantirMedico(medicoId: string) {
    const medico = await this.db.medico.findUnique({ where: { id: medicoId } });
    if (!medico) throw new NotFoundError('Médico');
  }

  // ---------- Horários de atendimento ----------

  async listarHorarios(medicoId: string) {
    await this.garantirMedico(medicoId);
    return this.db.horarioAtendimento.findMany({
      where: { medicoId },
      orderBy: [{ diaSemana: 'asc' }, { inicio: 'asc' }],
    });
  }

  async criarHorario(medicoId: string, dados: CriarHorarioDTO) {
    await this.garantirMedico(medicoId);

    if (paraMinutos(dados.fim) - paraMinutos(dados.inicio) < DURACAO_CONSULTA_MINUTOS) {
      throw new AppError(`A faixa de atendimento deve ter ao menos ${DURACAO_CONSULTA_MINUTOS} min`);
    }

    // "HH:MM" com zero à esquerda compara certo como texto ("09:00" < "10:00" < "24:00")
    const doMesmoDia = await this.db.horarioAtendimento.findMany({
      where: { medicoId, diaSemana: dados.diaSemana },
    });
    if (doMesmoDia.some((h) => sobrepoe(dados.inicio, dados.fim, h.inicio, h.fim))) {
      throw new ConflictError('Faixa sobrepõe outro horário de atendimento do médico nesse dia');
    }

    return this.db.horarioAtendimento.create({ data: { medicoId, ...dados } });
  }

  async removerHorario(medicoId: string, horarioId: string) {
    const horario = await this.db.horarioAtendimento.findFirst({ where: { id: horarioId, medicoId } });
    if (!horario) throw new NotFoundError('Horário de atendimento');
    await this.db.horarioAtendimento.delete({ where: { id: horarioId } });
  }

  // ---------- Bloqueios ----------

  async listarBloqueios(medicoId: string) {
    await this.garantirMedico(medicoId);
    return this.db.bloqueioAgenda.findMany({ where: { medicoId }, orderBy: { inicio: 'asc' } });
  }

  async criarBloqueio(medicoId: string, { inicio, fim, motivo }: CriarBloqueioDTO) {
    await this.garantirMedico(medicoId);

    if (fim.getTime() <= this.agora().getTime()) {
      throw new AppError('O bloqueio deve terminar no futuro');
    }

    // Uma consulta [dataHora, dataHora + 30 min) cai no bloqueio se começa antes do fim
    // e termina depois do início
    const consultasNoPeriodo = await this.db.consulta.count({
      where: {
        medicoId,
        status: StatusConsulta.AGENDADA,
        dataHora: { gt: new Date(inicio.getTime() - DURACAO_MS), lt: fim },
      },
    });
    if (consultasNoPeriodo > 0) {
      throw new ConflictError(
        `Existem ${consultasNoPeriodo} consulta(s) agendada(s) nesse período. Cancele-as antes de bloquear a agenda`,
      );
    }

    return this.db.bloqueioAgenda.create({ data: { medicoId, inicio, fim, motivo } });
  }

  async removerBloqueio(medicoId: string, bloqueioId: string) {
    const bloqueio = await this.db.bloqueioAgenda.findFirst({ where: { id: bloqueioId, medicoId } });
    if (!bloqueio) throw new NotFoundError('Bloqueio');
    await this.db.bloqueioAgenda.delete({ where: { id: bloqueioId } });
  }

  // ---------- Disponibilidade ----------

  // Horários livres do médico numa data local: as faixas de atendimento daquele dia da semana,
  // fatiadas em consultas de 30 min, sem os horários já passados, ocupados ou bloqueados.
  async disponibilidade(medicoId: string, data: string) {
    await this.garantirMedico(medicoId);

    const faixas = await this.db.horarioAtendimento.findMany({
      where: { medicoId, diaSemana: diaDaSemana(data) },
      orderBy: { inicio: 'asc' },
    });

    const candidatos = faixas.flatMap((f) => {
      const horarios: { hora: string; dataHora: Date }[] = [];
      for (let m = paraMinutos(f.inicio); m + DURACAO_CONSULTA_MINUTOS <= paraMinutos(f.fim); m += DURACAO_CONSULTA_MINUTOS) {
        horarios.push({ hora: paraHora(m), dataHora: instanteLocal(data, m) });
      }
      return horarios;
    });

    const resposta = { data, fusoHorario: FUSO_CLINICA, duracaoMinutos: DURACAO_CONSULTA_MINUTOS };
    if (candidatos.length === 0) return { ...resposta, horarios: [] };

    const primeiro = candidatos[0].dataHora.getTime();
    const ultimo = candidatos[candidatos.length - 1].dataHora.getTime();

    const [consultas, bloqueios] = await Promise.all([
      this.db.consulta.findMany({
        where: {
          medicoId,
          status: StatusConsulta.AGENDADA,
          dataHora: { gt: new Date(primeiro - DURACAO_MS), lt: new Date(ultimo + DURACAO_MS) },
        },
        select: { dataHora: true },
      }),
      this.db.bloqueioAgenda.findMany({
        where: { medicoId, inicio: { lt: new Date(ultimo + DURACAO_MS) }, fim: { gt: new Date(primeiro) } },
        select: { inicio: true, fim: true },
      }),
    ]);

    const agora = this.agora().getTime();
    const livres = candidatos.filter(({ dataHora }) => {
      const ini = dataHora.getTime();
      const fim = ini + DURACAO_MS;
      if (ini <= agora) return false;
      if (consultas.some((c) => sobrepoe(ini, fim, c.dataHora.getTime(), c.dataHora.getTime() + DURACAO_MS))) {
        return false;
      }
      return !bloqueios.some((b) => sobrepoe(ini, fim, b.inicio.getTime(), b.fim.getTime()));
    });

    return { ...resposta, horarios: livres };
  }
}
