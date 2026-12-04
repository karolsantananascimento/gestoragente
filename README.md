# Gestor Agent

Plataforma de marketing com um time de agentes de IA:

- Hugo: planejamento.
- Luiz: design.
- Vítor: vídeo.
- Mariana: publicação.
- Camila: tráfego pago.
- Felipe: vendas.

Todo o time trabalha com aprovação humana, tetos de orçamento aplicados no código e modo simulação (`DRY_RUN`).

## Rodar localmente

```powershell
npm install
```

```powershell
copy .env.example .env
```

```powershell
npm start
```

Testes (sem chamar nenhum serviço real):

```powershell
npm test
```

## Documentação

| Documento | Conteúdo |
|---|---|
| [SETUP.md](SETUP.md) | Configuração inicial e integrações |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Camadas, fila, estados, antes × depois |
| [docs/AI_PROVIDERS.md](docs/AI_PROVIDERS.md) | Anthropic / OpenAI / Gemini, fallback, disjuntor, custos |
| [docs/AGENTS.md](docs/AGENTS.md) | Agentes, permissões, autonomia, pausa de emergência |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Painel Saúde Operacional, alertas, procedimentos |
| [docs/SECURITY.md](docs/SECURITY.md) | Multi-tenant, segredos, controles |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deploy no Render e rollback |
| [docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md) | Relatório da auditoria de 03/12/2026 |
| [docs/SAAS.md](docs/SAAS.md) · [docs/RENDER.md](docs/RENDER.md) | Assinaturas · render de vídeo |
