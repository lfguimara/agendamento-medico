import type { Request, Response } from 'express';
import {
  bloqueioParamSchema,
  criarBloqueioSchema,
  criarHorarioSchema,
  disponibilidadeQuerySchema,
  horarioParamSchema,
  medicoIdParamSchema,
} from './agenda.schema';
import { AgendaService } from './agenda.service';

const service = new AgendaService();

export const agendaController = {
  async listarHorarios(req: Request, res: Response) {
    const { id } = medicoIdParamSchema.parse(req.params);
    res.json(await service.listarHorarios(id));
  },

  async criarHorario(req: Request, res: Response) {
    const { id } = medicoIdParamSchema.parse(req.params);
    const dados = criarHorarioSchema.parse(req.body);
    res.status(201).json(await service.criarHorario(id, dados));
  },

  async removerHorario(req: Request, res: Response) {
    const { id, horarioId } = horarioParamSchema.parse(req.params);
    await service.removerHorario(id, horarioId);
    res.status(204).send();
  },

  async listarBloqueios(req: Request, res: Response) {
    const { id } = medicoIdParamSchema.parse(req.params);
    res.json(await service.listarBloqueios(id));
  },

  async criarBloqueio(req: Request, res: Response) {
    const { id } = medicoIdParamSchema.parse(req.params);
    const dados = criarBloqueioSchema.parse(req.body);
    res.status(201).json(await service.criarBloqueio(id, dados));
  },

  async removerBloqueio(req: Request, res: Response) {
    const { id, bloqueioId } = bloqueioParamSchema.parse(req.params);
    await service.removerBloqueio(id, bloqueioId);
    res.status(204).send();
  },

  async disponibilidade(req: Request, res: Response) {
    const { id } = medicoIdParamSchema.parse(req.params);
    const { data } = disponibilidadeQuerySchema.parse(req.query);
    res.json(await service.disponibilidade(id, data));
  },
};
