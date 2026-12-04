# Segurança

## Isolamento entre clientes (multi-tenant)

- Todo uso de IA é atribuído ao tenant do cliente (`projetoDoCliente`). Antes, era tudo cobrado do projeto `principal`, e os tetos dos assinantes não valiam.
- A fila limita a 1 execução por cliente e tipo, e os payloads carregam `cliente` e `tenant`.
- As rotas `/api/saude*` exigem superadmin. Assinantes recebem 403 e quem não está logado recebe 401 (testado em `test/operacional.js`).
- Dois clientes processados ao mesmo tempo não misturam conteúdo (testado).

## Segredos

- Chaves somente em variáveis de ambiente (`sync: false` no `render.yaml`). Nunca no Git.
- `saude.sanitizar()` mascara campos cujo nome indica segredo (`token`, `key`, `secret`, `password`…) e valores com formato de chave (`sk-…`, `AIza…`, `EAA…`) antes de exibir logs ou estado.
- O disjuntor guarda só uma impressão digital SHA-256 truncada da chave, nunca a chave.
- O e-mail de alerta não inclui payloads nem tokens.

## Controles de execução

- Aprovação humana obrigatória para escrita externa. O PIN do MCP (`APPROVAL_PIN`) não é conhecido pela IA.
- A execução de uma aprovação é atômica (`executing` gravado antes de qualquer `await`) e fica bloqueada durante a emergência.
- `DRY_RUN=true` simula todas as escritas externas.
- Tetos de orçamento e ativações aplicados no código.

## Pendências

- Não há rotação automática de tokens da Meta e do LinkedIn; a expiração é detectada e alertada.
- O estado em blob único não tem criptografia por campo. Os segredos de integração por cliente ficam no banco e dependem da segurança do Postgres do provedor.
- Sem rate-limit por IP nas rotas da API (recomendado antes de abrir o cadastro público).
