# 🏥 Agendamento Médico

[![CI/CD](https://github.com/lfguimara/agendamento-medico/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lfguimara/agendamento-medico/actions/workflows/ci.yml)

API REST para agendamento de consultas médicas, com cadastro de pacientes e médicos e regras de negócio para evitar conflitos de horário. Projeto da disciplina de DevOps.

## Sumário

- [Stack](#stack)
- [Arquitetura](#arquitetura)
- [Regras de negócio](#regras-de-negócio)
- [Como rodar](#como-rodar)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [Endpoints](#endpoints)
- [Testes](#testes)
- [Docker](#docker)
- [Scripts](#scripts)
- [CI/CD](#cicd)
- [Deploy (Render + Neon)](#deploy-render--neon)
- [Limitações conhecidas](#limitações-conhecidas)

## Stack

| Camada | Tecnologia |
|---|---|
| Runtime | Node.js 24 + TypeScript |
| HTTP | Express 5 |
| Validação | Zod 4 |
| Banco | PostgreSQL 16 |
| ORM | Prisma 7.10.1 (driver adapter `@prisma/adapter-pg`) |
| Testes | Jest + Supertest |
| Containers | Docker (multi-stage) + Docker Compose |
| CI/CD | GitHub Actions + GitHub Container Registry (GHCR) |

## Arquitetura

```
src/
├── server.ts                 # sobe o servidor HTTP + desligamento gracioso
├── app.ts                    # configura o Express (separado do server para os testes)
├── routes.ts                 # agrega as rotas dos módulos
├── lib/prisma.ts             # instância única do PrismaClient
├── generated/prisma/         # Prisma Client gerado (não versionado)
├── shared/
│   ├── errors/AppError.ts    # erros de negócio com status HTTP
│   ├── middlewares/errorHandler.ts
│   ├── schemas/idParam.schema.ts
│   └── utils/fusoHorario.ts  # conversão entre UTC e o horário local da clínica
└── modules/
    ├── pacientes/            # schema (zod) → controller → service → Prisma
    ├── medicos/
    ├── agenda/               # horários de atendimento, bloqueios e disponibilidade
    └── consultas/
```

Cada módulo segue o mesmo fluxo de camadas:

```mermaid
flowchart LR
    R[Request] --> RT[routes]
    RT --> C[controller<br/>valida com zod]
    C --> S[service<br/>regras de negócio]
    S --> P[(Prisma / PostgreSQL)]
    C -. erro .-> E[errorHandler]
    S -. erro .-> E
```

- **controller**: traduz HTTP em chamadas ao service, validando `params`, `query` e `body` com zod.
- **service**: contém as regras de negócio e recebe o `PrismaClient` (e, em consultas, o relógio) pelo construtor, o que permite usar mocks nos testes.
- **errorHandler**: converte `AppError`, `ZodError` e erros conhecidos do Prisma em respostas JSON padronizadas.

### Modelo de dados

```mermaid
erDiagram
    PACIENTE ||--o{ CONSULTA : agenda
    MEDICO ||--o{ CONSULTA : atende
    MEDICO ||--o{ HORARIO_ATENDIMENTO : "atende em"
    MEDICO ||--o{ BLOQUEIO_AGENDA : "indisponível em"
    PACIENTE {
        uuid id
        string nome
        string cpf UK
        string email UK
        string telefone
    }
    MEDICO {
        uuid id
        string nome
        string crm UK
        string especialidade
    }
    CONSULTA {
        uuid id
        datetime dataHora
        enum status "AGENDADA | CANCELADA | CONCLUIDA"
    }
    HORARIO_ATENDIMENTO {
        uuid id
        int diaSemana "0 = domingo ... 6 = sábado"
        string inicio "HH:MM local"
        string fim "HH:MM local"
    }
    BLOQUEIO_AGENDA {
        uuid id
        datetime inicio
        datetime fim
        string motivo
    }
```

## Regras de negócio

| # | Regra | Resposta quando violada |
|---|---|---|
| 1 | O médico não pode ter duas consultas **agendadas** com início a menos de **30 min** uma da outra | `409 Conflict` |
| 2 | Não é possível agendar consulta no passado | `400 Bad Request` |
| 3 | O cancelamento só é permitido com **24h** ou mais de antecedência | `400 Bad Request` |
| 4 | Só consultas `AGENDADA` podem ser canceladas ou concluídas | `400 Bad Request` |
| 5 | Só é possível concluir uma consulta cujo horário já passou | `400 Bad Request` |
| 6 | CPF, e-mail e CRM são únicos | `409 Conflict` |
| 7 | Paciente ou médico com consultas não pode ser excluído | `409 Conflict` |
| 8 | A consulta inteira (30 min) precisa caber num **horário de atendimento** do médico naquele dia da semana | `400 Bad Request` |
| 9 | A consulta não pode cair num **bloqueio** da agenda do médico | `400 Bad Request` |
| 10 | Não é possível bloquear um período que tenha consultas agendadas | `409 Conflict` |
| 11 | As faixas de atendimento de um mesmo dia não podem se sobrepor | `409 Conflict` |

As constantes `DURACAO_CONSULTA_MINUTOS` e `ANTECEDENCIA_CANCELAMENTO_HORAS` ficam em `src/modules/consultas/consulta.service.ts`.

### Conflito de horário garantido pelo banco

A regra 1 é verificada em dois lugares:

1. **No service**, antes de gravar, para responder com uma mensagem clara no caso comum.
2. **No PostgreSQL**, por uma *exclusion constraint* (`consultas_sem_conflito_medico`). Ela impede que existam duas consultas `AGENDADA` do mesmo médico com intervalos `[início, início + 30 min)` sobrepostos.

A verificação do service sozinha não bastaria: com várias requisições simultâneas para o mesmo horário, todas passam pela verificação antes de qualquer uma gravar. A constraint faz o banco recusar as gravações seguintes (erro `23P01`), e o service converte esse erro no mesmo `409 Conflict`. Há um teste de integração que dispara requisições simultâneas e confere que só uma consulta é criada.

```sql
ALTER TABLE "consultas" ADD CONSTRAINT "consultas_sem_conflito_medico"
  EXCLUDE USING gist (
    "medico_id" WITH =,
    tsrange("data_hora", "data_hora" + interval '30 minutes') WITH &&
  )
  WHERE ("status" = 'AGENDADA');
```

A constraint usa a extensão `btree_gist` e fica só na migration, porque o Prisma não representa exclusion constraints no `schema.prisma`. Se `DURACAO_CONSULTA_MINUTOS` mudar, a migration precisa mudar junto.

## Como rodar

### Opção 1: tudo no Docker (recomendado)

Pré-requisito: Docker Desktop.

```bash
docker compose up -d --build
```

Isso sobe três serviços, nesta ordem:

1. `db`: PostgreSQL, que aguarda o healthcheck ficar `healthy`
2. `migrate`: aplica as migrations (`prisma migrate deploy`) e encerra
3. `app`: a API em http://localhost:3333

```bash
curl http://localhost:3333/health   # {"status":"ok"}
docker compose logs -f app          # acompanhar os logs
docker compose down                 # parar (os dados ficam no volume pgdata)
docker compose down -v              # parar e apagar os dados
```

### Opção 2: desenvolvimento local (hot reload)

Pré-requisitos: Node.js 24+ e Docker Desktop (só para o banco).

```bash
npm install                # instala dependências e gera o Prisma Client
cp .env.example .env       # variáveis de ambiente
npm run db:up              # sobe só o Postgres
npm run db:migrate         # aplica as migrations
npm run dev                # http://localhost:3333 com reload automático
```

> Se o container `app` estiver rodando, pare-o antes (`docker compose stop app`) para liberar a porta 3333.

## Variáveis de ambiente

| Variável | Descrição | Exemplo |
|---|---|---|
| `DATABASE_URL` | Conexão com o PostgreSQL | `postgresql://app:app@localhost:5432/agendamento?schema=public` |
| `PORT` | Porta HTTP da API (padrão `3333`) | `3333` |
| `CORS_ORIGIN` | Origens liberadas no CORS, separadas por vírgula | `http://localhost:5173` |
| `APP_VERSION` | Commit da imagem, exibido em `/health`. Definida no build pelo CD | `1df3a70...` |
| `FUSO_HORARIO` | Fuso da clínica, usado nos horários de atendimento (padrão `America/Sao_Paulo`) | `America/Sao_Paulo` |

O `.env` não é versionado. Use o `.env.example` como modelo.

## Endpoints

Base URL: `http://localhost:3333`. Todas as requisições e respostas usam JSON.

### Health

| Método | Rota | Descrição |
|---|---|---|
| GET | `/health` | Verifica se a API está no ar. Na imagem publicada, traz também `versao` (o commit) |

### Pacientes

| Método | Rota | Descrição | Sucesso |
|---|---|---|---|
| GET | `/pacientes` | Lista pacientes (ordenados por nome) | 200 |
| GET | `/pacientes/:id` | Busca por ID | 200 |
| POST | `/pacientes` | Cadastra | 201 |
| PUT | `/pacientes/:id` | Atualiza (campos parciais) | 200 |
| DELETE | `/pacientes/:id` | Remove | 204 |

```json
POST /pacientes
{
  "nome": "Maria Silva",
  "cpf": "123.456.789-00",
  "email": "maria@email.com",
  "telefone": "11999990000"
}
```

O CPF é aceito com ou sem máscara e armazenado só com os dígitos.

### Médicos

| Método | Rota | Descrição | Sucesso |
|---|---|---|---|
| GET | `/medicos?especialidade=cardio` | Lista médicos (filtro opcional, sem diferenciar maiúsculas) | 200 |
| GET | `/medicos/:id` | Busca por ID | 200 |
| POST | `/medicos` | Cadastra | 201 |
| PUT | `/medicos/:id` | Atualiza (campos parciais) | 200 |
| DELETE | `/medicos/:id` | Remove | 204 |

```json
POST /medicos
{
  "nome": "Dr. João Souza",
  "crm": "CRM-SP 123456",
  "especialidade": "Cardiologia"
}
```

### Agenda do médico

Os horários de atendimento se repetem toda semana e usam o **horário local da clínica** (`FUSO_HORARIO`). Bloqueios e consultas usam data/hora ISO 8601 com fuso, gravadas em UTC.

| Método | Rota | Descrição | Sucesso |
|---|---|---|---|
| GET | `/medicos/:id/horarios` | Lista as faixas de atendimento (por dia e hora) | 200 |
| POST | `/medicos/:id/horarios` | Cria uma faixa | 201 |
| DELETE | `/medicos/:id/horarios/:horarioId` | Remove uma faixa | 204 |
| GET | `/medicos/:id/bloqueios` | Lista os bloqueios | 200 |
| POST | `/medicos/:id/bloqueios` | Bloqueia um período (férias, congresso...) | 201 |
| DELETE | `/medicos/:id/bloqueios/:bloqueioId` | Remove um bloqueio | 204 |
| GET | `/medicos/:id/disponibilidade?data=2026-12-10` | Horários livres numa data local | 200 |

```json
POST /medicos/:id/horarios
{ "diaSemana": 1, "inicio": "08:00", "fim": "12:00" }
```

`diaSemana` vai de `0` (domingo) a `6` (sábado). `fim` aceita `"24:00"`. Um médico pode ter várias faixas no mesmo dia (ex.: manhã e tarde), desde que não se sobreponham.

```json
POST /medicos/:id/bloqueios
{ "inicio": "2026-12-20T00:00:00-03:00", "fim": "2027-01-05T00:00:00-03:00", "motivo": "Férias" }
```

```json
GET /medicos/:id/disponibilidade?data=2026-12-10
{
  "data": "2026-12-10",
  "fusoHorario": "America/Sao_Paulo",
  "duracaoMinutos": 30,
  "horarios": [
    { "hora": "08:00", "dataHora": "2026-12-10T11:00:00.000Z" },
    { "hora": "09:00", "dataHora": "2026-12-10T12:00:00.000Z" }
  ]
}
```

A disponibilidade fatia as faixas daquele dia da semana em consultas de 30 min e tira os horários que já passaram, os ocupados por consultas agendadas e os que caem em bloqueios. O `dataHora` de cada horário pode ser enviado direto para `POST /consultas`.

> Um médico sem horários de atendimento cadastrados não recebe consultas (regra 8). Cadastre os horários logo depois de cadastrar o médico.

### Consultas

| Método | Rota | Descrição | Sucesso |
|---|---|---|---|
| GET | `/consultas?medicoId=&pacienteId=&status=` | Lista consultas (filtros opcionais) | 200 |
| GET | `/consultas/:id` | Busca por ID | 200 |
| POST | `/consultas` | Agenda | 201 |
| PATCH | `/consultas/:id/cancelar` | Cancela | 200 |
| PATCH | `/consultas/:id/concluir` | Conclui | 200 |

```json
POST /consultas
{
  "pacienteId": "7d5eca69-ae6d-4a4c-85a0-ad3f36736306",
  "medicoId": "53a71bf4-3458-4f4a-ae66-9c50b7c8f21d",
  "dataHora": "2026-11-10T14:30:00-03:00"
}
```

`dataHora` usa o formato ISO 8601 com fuso (`Z` ou `-03:00`).

### Formato de erro

```json
{ "erro": "Médico já possui consulta agendada nesse horário" }
```

Erros de validação trazem também os campos inválidos:

```json
{
  "erro": "Dados inválidos",
  "detalhes": [{ "campo": "cpf", "mensagem": "CPF deve ter 11 dígitos" }]
}
```

| Status | Quando |
|---|---|
| 400 | Dados inválidos ou regra de negócio violada |
| 404 | Recurso ou rota não encontrado |
| 409 | Conflito: dado único duplicado, horário ocupado ou registro com vínculos |
| 500 | Erro inesperado (detalhes só no log do servidor) |

## Testes

São dois tipos de teste, separados em dois projetos do Jest:

| Tipo | Onde | Banco | Comando |
|---|---|---|---|
| **Unitários** | `src/modules/**/*.service.test.ts` e `src/app.test.ts` | Não usa (Prisma mockado) | `npm test` |
| **Integração** | `src/tests/integration/*.int.test.ts` | PostgreSQL real (`agendamento_test`) | `npm run test:integration` |

```bash
npm test                    # só unitários: rápido, não precisa de banco
npm run db:up               # sobe o Postgres (necessário para a integração)
npm run test:integration    # rotas de ponta a ponta com supertest
npm run test:all            # tudo
npm run test:coverage       # tudo + relatório de cobertura em coverage/
```

### Unitários

Testam as regras de negócio dos services isoladamente. O `PrismaClient` é substituído por um mock (`src/tests/helpers/prismaMock.ts`) e o `ConsultaService` recebe um relógio fixo, então as regras de passado e de 24h são testadas sem depender da hora real, inclusive nos limites (exatamente 24h, exatamente agora).

```ts
const { mock, db } = criarPrismaMock();
const service = new ConsultaService(db, () => new Date('2026-11-01T10:00:00Z'));

mock.consulta.findUnique.mockResolvedValue(consulta);
await expect(service.cancelar(id)).rejects.toMatchObject({ statusCode: 400 });
```

### Integração

Fazem requisições HTTP reais ao `app` com `supertest`, passando por rotas, validação (zod), services, `errorHandler` e PostgreSQL. Cobrem status HTTP, corpo das respostas e todas as regras de negócio de ponta a ponta, inclusive o agendamento concorrente.

- **Banco separado**: por padrão usam `postgresql://app:app@localhost:5432/agendamento_test`, no mesmo Postgres do `docker compose`. Para usar outro banco, copie `.env.test.example` para `.env.test` e ajuste, ou defina a variável `TEST_DATABASE_URL` (tem prioridade, útil no CI).
- **Migrations automáticas**: antes da suíte, o `globalSetup` roda `prisma migrate deploy`, que cria o banco `agendamento_test` se ele não existir.
- **Isolamento**: todas as tabelas são limpas antes de cada teste, e os arquivos rodam em sequência (`--runInBand`).
- **Trava de segurança**: os testes se recusam a rodar se o nome do banco não terminar em `_test`, para nunca apagar os dados de desenvolvimento.

### Estrutura

```
src/
├── app.test.ts                          # unitário: GET /health
├── modules/*/[nome].service.test.ts     # unitários dos services
└── tests/
    ├── helpers/
    │   ├── prismaMock.ts                # PrismaClient falso para os unitários
    │   └── db.ts                        # limpar banco, fábricas de paciente/médico/consulta, datas relativas
    ├── setup/                           # configuração do Jest para a integração
    └── integration/                     # pacientes, médicos, agenda e consultas
```

## Docker

O `Dockerfile` é **multi-stage**:

| Estágio | Conteúdo | Uso |
|---|---|---|
| `build` | Todas as dependências, Prisma CLI, compilação TypeScript | Compilar e rodar migrations (serviço `migrate`) |
| `runtime` | Só dependências de produção + `dist/` | Imagem final da API |

Boas práticas aplicadas na imagem `runtime`:

- **Imagem enxuta**: sem Prisma CLI, TypeScript e devDependencies (`npm ci --omit=dev --omit=optional`)
- **Usuário sem privilégios**: roda como `node`, não como root
- **HEALTHCHECK**: o Docker consulta `/health` a cada 10 s
- **Desligamento gracioso**: ao receber `SIGTERM`, a API termina as requisições em andamento e fecha a conexão com o banco
- **Cache de camadas**: `package*.json` e o schema são copiados antes do código-fonte, então o `npm ci` só roda de novo quando as dependências mudam

Para buildar só a imagem de produção:

```bash
docker build --target runtime -t agendamento-medico .
```

## Scripts

| Comando | Descrição |
|---|---|
| `npm run dev` | Servidor em desenvolvimento com reload (tsx) |
| `npm run build` | Compila TypeScript para `dist/` |
| `npm start` | Roda a versão compilada |
| `npm test` | Testes unitários (sem banco) |
| `npm run test:integration` | Testes de integração (precisa do Postgres no ar) |
| `npm run test:all` | Todos os testes |
| `npm run test:coverage` | Todos os testes com relatório de cobertura |
| `npm run db:up` / `db:down` | Sobe / derruba o Postgres |
| `npm run db:migrate` | Cria e aplica migrations (desenvolvimento) |
| `npm run db:generate` | Gera o Prisma Client |
| `npm run db:studio` | Interface visual do banco |

## CI/CD

O pipeline fica em [`.github/workflows/ci.yml`](.github/workflows/ci.yml) e roda no GitHub Actions.

```mermaid
flowchart LR
    PR[Pull request<br/>para main] --> CI
    PUSH[Push / merge<br/>na main] --> CI
    subgraph CI[Job: Validar aplicação]
        direction TB
        A[npm ci] --> B[npm audit]
        B --> C[tsc --noEmit]
        C --> D[Testes unitários]
        D --> E[Testes de integração<br/>Postgres service container]
        E --> F[npm run build]
        F --> G[docker build]
    end
    CI -->|só em push na main| CD
    subgraph CD[Job: Publicar imagem Docker]
        direction TB
        H[Login no GHCR] --> I[Build + push<br/>com cache do Buildx]
    end
    CD --> REG[(ghcr.io)]
    CD --> DEP
    subgraph DEP[Job: Deploy no Render]
        direction TB
        J[Migrations no Neon] --> K[Deploy hook<br/>imagem sha-commit]
        K --> L[Espera /health<br/>com a versão nova]
    end
    DEP --> RENDER[(Render)]
```

### CI: job `ci`

Roda em **todo pull request e push para a `main`**. Se qualquer etapa falhar, o PR fica marcado em vermelho.

| Etapa | O que garante |
|---|---|
| `npm ci` | Instalação reproduzível, idêntica ao `package-lock.json`. Também gera o Prisma Client |
| `npm audit --audit-level=high` | Nenhuma dependência com vulnerabilidade alta ou crítica |
| `npx tsc --noEmit` | O código compila sem erros de tipo |
| `npm test` | Regras de negócio corretas (unitários, sem banco) |
| `npm run test:integration` | Rotas funcionando de ponta a ponta contra um PostgreSQL 16 real (service container) |
| `npm run build` | O build de produção é gerado |
| `docker build --target runtime` | O Dockerfile continua válido |

### CD: job `publish`

Roda **só em push na `main`** (ou seja, depois do merge de um PR) e **só se o CI passar** (`needs: ci`).

- Publica a imagem no **GitHub Container Registry** usando o `GITHUB_TOKEN` do próprio Actions, sem secrets extras
- Tags geradas:
  - `latest`: sempre a versão mais recente da `main`
  - `sha-<commit>`: uma tag fixa por commit, útil para rollback
- Usa o cache do Docker Buildx (`type=gha`), então builds seguintes reaproveitam as camadas que não mudaram

### Usando a imagem publicada

```bash
docker pull ghcr.io/lfguimara/agendamento-medico:latest
```

> O pacote no GHCR é **privado** por padrão. Para baixar, autentique-se com `docker login ghcr.io` usando um Personal Access Token com escopo `read:packages`, ou torne o pacote público em *GitHub → Packages → agendamento-medico → Package settings*.

Para rodar a imagem publicada no lugar do build local, troque `build:` por `image: ghcr.io/lfguimara/agendamento-medico:latest` no serviço `app` do `docker-compose.yml`.

### Fluxo de trabalho

1. Crie uma branch a partir da `main` (`feat/...`, `fix/...`, `docs/...`)
2. Abra um pull request: o CI valida automaticamente
3. Com o CI verde, faça o merge: o CD publica a nova imagem e faz o deploy no Render

## Deploy (Render + Neon)

A API roda de graça no **Render** (plano free) com o banco no **Neon** (Postgres free).

```mermaid
flowchart LR
    GH[GitHub Actions] -->|migrate deploy| NEON[(Neon<br/>PostgreSQL)]
    GH -->|deploy hook| RENDER[Render<br/>web service]
    GHCR[(ghcr.io)] -->|imagem sha-commit| RENDER
    RENDER -->|DATABASE_URL com pooler| NEON
```

### Job `deploy`

Roda depois do `publish`, só em push na `main`, e só quando a variável `RENDER_URL` existe no repositório (antes disso ele é pulado, sem falhar).

| Etapa | O que faz |
|---|---|
| Migrations no Neon | `prisma migrate deploy` com a conexão direta. Roda no Actions porque a imagem de produção não tem o Prisma CLI |
| Deploy hook | Pede ao Render para rodar a imagem `sha-<commit>` deste commit, não a `latest` |
| Verificação | Consulta `/health` até ele responder com `versao` igual ao commit. Se isso não acontecer em ~10 min, o job falha |

O job usa o environment `production` do GitHub e um grupo de `concurrency`, então dois deploys nunca rodam ao mesmo tempo.

### Configuração (uma vez só)

1. **Imagem pública no GHCR**: *GitHub → Packages → agendamento-medico → Package settings → Change visibility → Public*. Assim o Render baixa a imagem sem credenciais.
2. **Banco no Neon** ([neon.tech](https://neon.tech)): crie um projeto na região **AWS US East (N. Virginia)**. Em *Connect*, copie duas strings:
   - **com pooling** (host com `-pooler`): usada pela API
   - **sem pooling** (conexão direta): usada pelas migrations
3. **API no Render** ([render.com](https://render.com)): *New → Blueprint*, escolha este repositório. O `render.yaml` cria o serviço `agendamento-medico-api`. Preencha:
   - `DATABASE_URL`: a string **com pooling** do Neon
   - `CORS_ORIGIN`: a URL do frontend publicado
4. **Deploy hook**: no serviço do Render, *Settings → Deploy Hook*, copie a URL.
5. **Secrets e variável no GitHub** (*Settings → Secrets and variables → Actions*):

| Tipo | Nome | Valor |
|---|---|---|
| Secret | `NEON_DATABASE_URL_DIRECT` | String do Neon **sem pooling** |
| Secret | `RENDER_DEPLOY_HOOK_URL` | URL do deploy hook do Render |
| Variable | `RENDER_URL` | URL pública do serviço, ex.: `https://agendamento-medico-api.onrender.com` |

Depois de criar os secrets, rode de novo o último workflow da `main` (*Actions → Re-run all jobs*). Ele aplica as migrations no Neon e faz o primeiro deploy.

### Rollback

Cada commit tem sua imagem `sha-<commit>`. Para voltar a uma versão anterior, chame o deploy hook com a imagem desejada:

```bash
curl -X POST "$RENDER_DEPLOY_HOOK_URL&imgURL=ghcr.io%2Flfguimara%2Fagendamento-medico%3Asha-1df3a70"
```

As migrations não são desfeitas no rollback. Por isso, mudanças no banco precisam ser compatíveis com a versão anterior da API.

### Limitações do plano gratuito

- O Render "adormece" o serviço depois de ~15 min sem requisições. A primeira requisição seguinte demora de 30 a 60 s.
- O Neon também suspende o banco quando ocioso, então a primeira consulta pode demorar um pouco mais.

## Limitações conhecidas

- A duração da consulta (30 min) está em dois lugares: na constante `DURACAO_CONSULTA_MINUTOS` e na exclusion constraint do banco. Mudar uma exige mudar a outra, com uma nova migration.
