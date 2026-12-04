import { StatusConsulta } from '../../generated/prisma/enums';
import { criarPrismaMock, type PrismaMock } from '../../tests/helpers/prismaMock';
import { AgendaService } from './agenda.service';

const MEDICO_ID = '53a71bf4-3458-4f4a-ae66-9c50b7c8f21d';
const HORARIO_ID = '0b9d5a3c-1f0e-4a5b-9c8d-7e6f5a4b3c2d';
const MINUTO_MS = 60 * 1000;

// Relógio fixo: 01/11/2026 (domingo) 10:00 UTC = 07:00 em São Paulo
const AGORA = new Date('2026-11-01T10:00:00.000Z');
// Quinta-feira, 10/12/2026: dia usado nos testes de disponibilidade
const QUINTA = '2026-12-10';
const DIA_QUINTA = 4;
// 10/12/2026 em São Paulo (-03:00) -> UTC
const sp = (hora: string) => new Date(`${QUINTA}T${hora}:00-03:00`);

describe('AgendaService', () => {
  let mock: PrismaMock;
  let service: AgendaService;

  beforeEach(() => {
    const prisma = criarPrismaMock();
    mock = prisma.mock;
    service = new AgendaService(prisma.db, () => new Date(AGORA));
    mock.medico.findUnique.mockResolvedValue({ id: MEDICO_ID });
  });

  describe('criarHorario', () => {
    const dados = { diaSemana: DIA_QUINTA, inicio: '08:00', fim: '12:00' };

    it('cria a faixa quando não há sobreposição', async () => {
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '13:00', fim: '17:00' }]);
      mock.horarioAtendimento.create.mockResolvedValue({ id: HORARIO_ID, medicoId: MEDICO_ID, ...dados });

      await service.criarHorario(MEDICO_ID, dados);

      expect(mock.horarioAtendimento.findMany).toHaveBeenCalledWith({
        where: { medicoId: MEDICO_ID, diaSemana: DIA_QUINTA },
      });
      expect(mock.horarioAtendimento.create).toHaveBeenCalledWith({ data: { medicoId: MEDICO_ID, ...dados } });
    });

    it('permite faixas que só encostam (12:00-13:00 depois de 08:00-12:00)', async () => {
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '08:00', fim: '12:00' }]);

      await service.criarHorario(MEDICO_ID, { diaSemana: DIA_QUINTA, inicio: '12:00', fim: '13:00' });

      expect(mock.horarioAtendimento.create).toHaveBeenCalled();
    });

    it('rejeita faixa sobreposta no mesmo dia (409)', async () => {
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '11:00', fim: '14:00' }]);

      await expect(service.criarHorario(MEDICO_ID, dados)).rejects.toMatchObject({ statusCode: 409 });
      expect(mock.horarioAtendimento.create).not.toHaveBeenCalled();
    });

    it('rejeita faixa menor que uma consulta (400)', async () => {
      await expect(
        service.criarHorario(MEDICO_ID, { diaSemana: DIA_QUINTA, inicio: '08:00', fim: '08:20' }),
      ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('retorna 404 quando o médico não existe', async () => {
      mock.medico.findUnique.mockResolvedValue(null);

      await expect(service.criarHorario(MEDICO_ID, dados)).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('removerHorario', () => {
    it('remove só se a faixa for do médico informado', async () => {
      mock.horarioAtendimento.findFirst.mockResolvedValue({ id: HORARIO_ID });

      await service.removerHorario(MEDICO_ID, HORARIO_ID);

      expect(mock.horarioAtendimento.findFirst).toHaveBeenCalledWith({ where: { id: HORARIO_ID, medicoId: MEDICO_ID } });
      expect(mock.horarioAtendimento.delete).toHaveBeenCalledWith({ where: { id: HORARIO_ID } });
    });

    it('retorna 404 quando a faixa não existe ou é de outro médico', async () => {
      mock.horarioAtendimento.findFirst.mockResolvedValue(null);

      await expect(service.removerHorario(MEDICO_ID, HORARIO_ID)).rejects.toMatchObject({ statusCode: 404 });
      expect(mock.horarioAtendimento.delete).not.toHaveBeenCalled();
    });
  });

  describe('criarBloqueio', () => {
    const dados = { inicio: sp('08:00'), fim: sp('12:00'), motivo: 'Congresso' };

    it('cria o bloqueio quando não há consultas no período', async () => {
      mock.consulta.count.mockResolvedValue(0);

      await service.criarBloqueio(MEDICO_ID, dados);

      expect(mock.consulta.count).toHaveBeenCalledWith({
        where: {
          medicoId: MEDICO_ID,
          status: StatusConsulta.AGENDADA,
          dataHora: { gt: new Date(dados.inicio.getTime() - 30 * MINUTO_MS), lt: dados.fim },
        },
      });
      expect(mock.bloqueioAgenda.create).toHaveBeenCalledWith({ data: { medicoId: MEDICO_ID, ...dados } });
    });

    it('rejeita quando há consultas agendadas no período (409)', async () => {
      mock.consulta.count.mockResolvedValue(2);

      await expect(service.criarBloqueio(MEDICO_ID, dados)).rejects.toMatchObject({
        statusCode: 409,
        message: 'Existem 2 consulta(s) agendada(s) nesse período. Cancele-as antes de bloquear a agenda',
      });
      expect(mock.bloqueioAgenda.create).not.toHaveBeenCalled();
    });

    it('rejeita bloqueio que já terminou (400)', async () => {
      const passado = { inicio: new Date('2026-10-01T10:00:00Z'), fim: new Date('2026-10-02T10:00:00Z') };

      await expect(service.criarBloqueio(MEDICO_ID, passado)).rejects.toMatchObject({ statusCode: 400 });
    });
  });

  describe('disponibilidade', () => {
    beforeEach(() => {
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '08:00', fim: '10:00' }]);
      mock.consulta.findMany.mockResolvedValue([]);
      mock.bloqueioAgenda.findMany.mockResolvedValue([]);
    });

    const horas = (r: Awaited<ReturnType<AgendaService['disponibilidade']>>) => r.horarios.map((h) => h.hora);

    it('fatia a faixa em consultas de 30 min, com o instante em UTC', async () => {
      const resultado = await service.disponibilidade(MEDICO_ID, QUINTA);

      expect(mock.horarioAtendimento.findMany).toHaveBeenCalledWith({
        where: { medicoId: MEDICO_ID, diaSemana: DIA_QUINTA },
        orderBy: { inicio: 'asc' },
      });
      expect(resultado).toMatchObject({ data: QUINTA, fusoHorario: 'America/Sao_Paulo', duracaoMinutos: 30 });
      expect(resultado.horarios).toEqual([
        { hora: '08:00', dataHora: sp('08:00') },
        { hora: '08:30', dataHora: sp('08:30') },
        { hora: '09:00', dataHora: sp('09:00') },
        { hora: '09:30', dataHora: sp('09:30') },
      ]);
    });

    it('não oferece sobra menor que uma consulta (08:00-09:45 -> até 09:00)', async () => {
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '08:00', fim: '09:45' }]);

      expect(horas(await service.disponibilidade(MEDICO_ID, QUINTA))).toEqual(['08:00', '08:30', '09:00']);
    });

    it('tira horários que conflitam com consultas agendadas (inclusive fora da grade)', async () => {
      // 08:45 ocupa 08:45-09:15: derruba 08:30 e 09:00
      mock.consulta.findMany.mockResolvedValue([{ dataHora: sp('08:45') }]);

      expect(horas(await service.disponibilidade(MEDICO_ID, QUINTA))).toEqual(['08:00', '09:30']);
    });

    it('tira horários que caem em bloqueios', async () => {
      mock.bloqueioAgenda.findMany.mockResolvedValue([{ inicio: sp('09:00'), fim: sp('10:00') }]);

      expect(horas(await service.disponibilidade(MEDICO_ID, QUINTA))).toEqual(['08:00', '08:30']);
    });

    it('tira horários que já passaram', async () => {
      // Hoje (01/11, domingo) às 07:00 local; a faixa de domingo vai de 06:00 a 08:00
      mock.horarioAtendimento.findMany.mockResolvedValue([{ inicio: '06:00', fim: '08:00' }]);

      expect(horas(await service.disponibilidade(MEDICO_ID, '2026-11-01'))).toEqual(['07:30']);
    });

    it('retorna lista vazia quando o médico não atende no dia, sem consultar consultas', async () => {
      mock.horarioAtendimento.findMany.mockResolvedValue([]);

      await expect(service.disponibilidade(MEDICO_ID, QUINTA)).resolves.toMatchObject({ horarios: [] });
      expect(mock.consulta.findMany).not.toHaveBeenCalled();
    });

    it('retorna 404 quando o médico não existe', async () => {
      mock.medico.findUnique.mockResolvedValue(null);

      await expect(service.disponibilidade(MEDICO_ID, QUINTA)).rejects.toMatchObject({ statusCode: 404 });
    });
  });
});
