import { Router } from 'express';
import { agendaRoutes } from './modules/agenda/agenda.routes';
import { consultaRoutes } from './modules/consultas/consulta.routes';
import { medicoRoutes } from './modules/medicos/medico.routes';
import { pacienteRoutes } from './modules/pacientes/paciente.routes';

export const routes = Router();

routes.use('/pacientes', pacienteRoutes);
routes.use('/medicos', medicoRoutes);
routes.use('/medicos/:id', agendaRoutes);
routes.use('/consultas', consultaRoutes);
