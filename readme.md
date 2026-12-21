# Central Cross Border — migração para VS Code

Primeira fundação: React + TypeScript, FastAPI, BigQuery (ADC) e Redis.

## Requisitos
- Python 3.11+ (recomendado 3.12)
- Node.js 20+ e npm
- Docker Desktop
- Google Cloud CLI (`gcloud`)
- Acesso IAM ao projeto `maga-bigdata` e ao BigQuery

## 1. Preparar credenciais Google (Windows PowerShell)

```powershell
gcloud auth login
gcloud config set project maga-bigdata
gcloud auth application-default login
gcloud auth application-default set-quota-project maga-bigdata
```

O último comando pode exigir permissão `serviceusage.services.use` no projeto. Não coloque tokens nem arquivos ADC no Git. O backend executado diretamente no Windows encontra as ADC do usuário automaticamente.

## 2. Configurar o projeto

Na raiz: copie `.env.example` para `.env`. Ajuste apenas se necessário. O `.env` está ignorado pelo Git.

## 3. Iniciar Redis

```powershell
docker compose up -d redis
docker compose ps
```

## 4. Iniciar backend

Em um terminal do VS Code, na raiz do projeto:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r backend\requirements.txt
uvicorn app.main:app --app-dir backend --reload --host 127.0.0.1 --port 8000
```

Se a política do PowerShell bloquear a ativação, use `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` apenas naquela sessão ou execute `.venv\Scripts\python.exe -m pip ...` e `.venv\Scripts\python.exe -m uvicorn ...`.

## 5. Iniciar frontend

Em outro terminal:

```powershell
cd frontend
npm install
npm run dev
```

Abra http://localhost:5173. API: http://127.0.0.1:8000. Documentação interativa: http://127.0.0.1:8000/docs.

## 6. Testar conexão BigQuery

- `GET http://127.0.0.1:8000/api/health` — saúde da API e Redis.
- `GET http://127.0.0.1:8000/api/health/bigquery` — executa consulta pequena (`CURRENT_DATE`) e verifica metadados das duas tabelas do painel.

A verificação de metadados não faz leitura integral nem estima custo de varredura. O teste SQL usa uma consulta sem leitura das tabelas de negócio. A conta precisa de permissão para criar jobs de consulta (`roles/bigquery.jobUser`) e visualizar metadados das tabelas (`roles/bigquery.metadataViewer` ou permissões equivalentes). Para futuras consultas de dados, também precisará de acesso de leitura às tabelas.

## Estrutura

```text
backend/app/       API, configuração, BigQuery, cache e serviços
frontend/src/      aplicação React
sql/               consultas versionadas
reference/         export original do Apps Script para consulta durante migração
infrastructure/    arquivos de implantação
```

## Decisões desta etapa
- Backend Python/FastAPI: concentra regras analíticas e integrações.
- Frontend React/TypeScript: interface desacoplada do servidor.
- BigQuery continua como fonte oficial; projeto/dataset/tabelas preservados.
- ADC: credenciais locais do `gcloud`, sem chave JSON no repositório.
- Redis: cache compartilhável e persistente entre reinícios do serviço; TTL padrão de 6h e intraday de 10min.
- A API tem fallback de cache em memória se Redis estiver indisponível em desenvolvimento, mas o health check sinaliza isso.

## Próximas etapas
1. Validar a conexão na máquina do usuário.
2. Migrar o `BigQueryClient` e consultas SQL, preservando paginação, parâmetros e telemetria.
3. Migrar payloads e serviços por domínio.
4. Migrar as nove abas para componentes React, uma por vez, com testes de equivalência.

**Importante:** esta é a fundação executável, não a migração completa do painel. Nenhuma consulta de negócio ou indicador foi alterado nesta etapa.
