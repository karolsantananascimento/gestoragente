// Gerente de provedores de IA: fallback, disjuntor, retries, orçamento, custo por projeto, cache isolado e tradução
// de ferramentas entre Anthropic, OpenAI e Gemini. Tudo com provedores simulados (nenhuma chamada real, nenhum custo).
import fs from 'node:fs';

const DIR = './data/provedores-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'true', ANTHROPIC_API_KEY: 'sk-ant-teste', OPENAI_API_KEY: 'sk-teste', GEMINI_API_KEY: 'AIza-teste', AI_PROVIDERS: 'anthropic,openai,gemini', AI_BACKOFF_MS: '5', AI_RETRIES: '2', SECRETS_DIR: './nao-existe' });
delete process.env.DATABASE_URL; delete process.env.AI_MONTHLY_CAP_USD; delete process.env.AI_CLIENT_MONTHLY_CAP_USD; delete process.env.AI_GLOBAL_MONTHLY_CAP_USD;

const { store } = await import('../src/store.js');
await store.init();
const { PROVEDORES, ErroProvedor, paraOpenAI, deOpenAI, paraGemini, deGemini, esquemaGemini } = await import('../src/ia/adaptadores.js');
const g = await import('../src/ia/gerente.js');
const { usoDoMes } = await import('../src/saas/uso.js');
const { config } = await import('../src/config.js');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const resposta = (texto = 'ok') => ({ content: [{ type: 'text', text: texto }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } });
const chamadas = { anthropic: 0, openai: 0, gemini: 0 };
const comportamento = {};
for (const id of Object.keys(PROVEDORES)) PROVEDORES[id].gerar = async (req) => { chamadas[id]++; return comportamento[id](req); };
const zerar = () => { for (const k of Object.keys(chamadas)) chamadas[k] = 0; for (const id of Object.keys(PROVEDORES)) g.resetar(id); store.bag('ia').eventos.length = 0; };
const req = { system: ['Você é o Hugo.'], messages: [{ role: 'user', content: 'oi' }], max_tokens: 100 };
const falha = (id, status, msg, extra = {}) => () => { throw new ErroProvedor(id, `${status} ${msg}`, { status, ...extra }); };

try {
  // 1) Claude sem créditos → fallback para a OpenAI; Claude não é tentado de novo na chamada seguinte
  zerar();
  comportamento.anthropic = falha('anthropic', 400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.');
  comportamento.openai = () => resposta('da openai');
  let r = await g.gerar(req, { origem: 'teste', cliente: 'disco' });
  ok(r.provedor === 'openai' && r.fallback && r.content[0].text === 'da openai', 'Claude sem crédito: a OpenAI responde no lugar (fallback)');
  ok(chamadas.anthropic === 1, 'sem crédito não é repetido em retry (1 chamada só)');
  const est = g.estado().provedores.find((p) => p.id === 'anthropic');
  ok(est.disjuntor.estado === 'aberto' && est.disjuntor.tipo === 'credito' && est.situacao === 'indisponivel', 'disjuntor da Anthropic aberto por crédito');
  await g.gerar(req, { origem: 'teste' });
  ok(chamadas.anthropic === 1 && chamadas.openai === 2, 'próxima chamada pula a Anthropic sem gastar requisição');
  ok(g.estado().eventos.some((e) => e.tipo === 'fallback' && e.para === 'openai'), 'fallback registrado no histórico');
  ok(store.bag('ia').circuitos.anthropic.estado === 'aberto', 'estado do disjuntor fica gravado (sobrevive a reinício)');

  // 2) OpenAI indisponível (503) → retries com backoff e depois Gemini
  zerar();
  comportamento.anthropic = falha('anthropic', 401, 'invalid x-api-key');
  comportamento.openai = falha('openai', 503, 'Service Unavailable');
  comportamento.gemini = () => resposta('do gemini');
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'gemini', 'OpenAI fora do ar: o Gemini responde');
  ok(chamadas.anthropic === 1, 'API key inválida: não repete (1 chamada)');
  ok(chamadas.openai === 3, 'falha transitória: 1 + 2 novas tentativas com backoff antes do fallback');
  ok(g.estado().provedores.find((p) => p.id === 'anthropic').disjuntor.tipo === 'auth', 'chave inválida abre o disjuntor como "auth"');

  // 3) Gemini indisponível também → todos indisponíveis → SemProvedorError (a tarefa é preservada por quem chamou)
  zerar();
  comportamento.anthropic = falha('anthropic', 529, 'Overloaded');
  comportamento.openai = falha('openai', 503, 'down');
  comportamento.gemini = falha('gemini', 500, 'internal');
  let erro = null; try { await g.gerar(req, { origem: 'teste' }); } catch (e) { erro = e; }
  ok(erro?.code === 'sem_ia' && erro.tentativas.length === 3, 'todos indisponíveis: erro "sem_ia" com as 3 tentativas');
  ok(g.estado().eventos.some((e) => e.tipo === 'sem_provedor'), 'indisponibilidade total registrada');

  // 4) Rate limit com retry-after curto → espera e tenta de novo no mesmo provedor
  zerar();
  let n = 0;
  comportamento.anthropic = () => { if (n++ === 0) throw new ErroProvedor('anthropic', '429 rate_limit_error', { status: 429, retryAfterMs: 20 }); return resposta('depois do limite'); };
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'anthropic' && chamadas.anthropic === 2 && !r.fallback, 'rate limit curto: espera o retry-after e repete no mesmo provedor');
  // rate limit longo → não espera: vai para o próximo e abre o disjuntor por um tempo
  zerar();
  comportamento.anthropic = falha('anthropic', 429, 'rate limit', { retryAfterMs: 120000 });
  comportamento.openai = () => resposta('openai');
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'openai' && chamadas.anthropic === 1 && g.estado().provedores.find((p) => p.id === 'anthropic').disjuntor.tipo === 'rate_limit', 'rate limit longo: fallback imediato e disjuntor temporário');

  // 5) Timeout → retry e fallback
  zerar();
  comportamento.anthropic = () => { throw new ErroProvedor('anthropic', 'timeout após 120000 ms', { code: 'timeout' }); };
  comportamento.openai = () => resposta('openai');
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'openai' && chamadas.anthropic === 3, 'timeout: novas tentativas e depois fallback');

  // 6) Três falhas transitórias seguidas abrem o disjuntor; após o prazo, UMA chamada de teste (meio aberto) fecha
  zerar();
  comportamento.anthropic = falha('anthropic', 503, 'down');
  for (let i = 0; i < 3; i++) await g.gerar(req, { origem: 'teste' });
  ok(store.bag('ia').circuitos.anthropic.estado === 'aberto', '3 falhas transitórias seguidas abrem o disjuntor');
  store.bag('ia').circuitos.anthropic.ate = new Date(Date.now() - 1000).toISOString(); // prazo vencido
  comportamento.anthropic = () => resposta('voltou');
  const antes = chamadas.anthropic;
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'anthropic' && chamadas.anthropic === antes + 1 && store.bag('ia').circuitos.anthropic.estado === 'fechado', 'meio aberto: uma chamada de teste e o disjuntor fecha quando volta');

  // 7) Trocar a chave reabre o provedor que estava "sem crédito"
  zerar();
  comportamento.anthropic = falha('anthropic', 400, 'credit balance is too low');
  await g.gerar(req, { origem: 'teste' });
  ok(!g.estado().provedores.find((p) => p.id === 'anthropic').disjuntor.estado.startsWith('fech'), 'sem crédito: aberto');
  config.anthropicKey = 'sk-ant-nova';
  ok(g.estado().provedores.find((p) => p.id === 'anthropic').disjuntor.estado === 'fechado', 'chave nova no servidor: volta a testar o provedor');

  // 8) Custo vai para o PROJETO do cliente (antes tudo caía no projeto principal)
  zerar();
  store.bag('tenants').push({ id: 'agencia-x', nome: 'Agência X', plano: 'assinante', status: 'ativo', criado_em: new Date().toISOString() });
  store.clientes().push({ id: 'cliente-x', nome: 'Cliente X', tenant_id: 'agencia-x', marca: {}, contas: {} });
  comportamento.anthropic = () => resposta('x');
  const principalAntes = usoDoMes('principal').custo_usd;
  await g.gerar(req, { origem: 'auto_hugo', cliente: 'cliente-x' });
  const ux = usoDoMes('agencia-x');
  ok(ux.chamadas === 1 && ux.por_cliente['cliente-x'] > 0 && ux.por_provedor.anthropic > 0, 'consumo registrado no projeto do cliente, por cliente e por provedor');
  ok(usoDoMes('principal').custo_usd === principalAntes, 'o projeto principal não recebe o custo de outro projeto');

  // 9) Teto por cliente: bloqueia ANTES de chamar qualquer provedor (não troca de provedor para driblar o teto)
  zerar();
  g.configurar({ teto_cliente_usd: 0.0000001 }, 'teste');
  erro = null; try { await g.gerar(req, { origem: 'teste', cliente: 'cliente-x' }); } catch (e) { erro = e; }
  ok(erro?.code === 'orcamento' && erro.escopo === 'cliente' && chamadas.anthropic + chamadas.openai + chamadas.gemini === 0, 'cliente no limite de consumo: bloqueado sem chamar nenhum provedor');
  g.configurar({ teto_cliente_usd: 0 }, 'teste');
  // 9b) Teto global: vale para todos os clientes juntos
  zerar();
  g.configurar({ teto_global_usd: 0.0000001 }, 'teste');
  erro = null; try { await g.gerar(req, { origem: 'teste', cliente: 'disco' }); } catch (e) { erro = e; }
  ok(erro?.code === 'orcamento' && erro.escopo === 'global' && chamadas.anthropic + chamadas.openai + chamadas.gemini === 0, 'teto global de consumo: bloqueado sem chamar nenhum provedor');
  g.configurar({ teto_global_usd: 0 }, 'teste');
  // 9c) Consumo por dia
  ok(Object.values(usoDoMes('agencia-x').por_dia || {}).some((v) => v > 0), 'consumo registrado por dia');

  // 10) Cache de resposta isolado por cliente
  zerar();
  comportamento.anthropic = (rq) => resposta(`resp ${chamadas.anthropic}`);
  const a1 = await g.gerar({ ...req, cache: true }, { origem: 'teste', cliente: 'disco' });
  const a2 = await g.gerar({ ...req, cache: true }, { origem: 'teste', cliente: 'disco' });
  const b1 = await g.gerar({ ...req, cache: true }, { origem: 'teste', cliente: 'cliente-x' });
  ok(a2.do_cache && a2.content[0].text === a1.content[0].text, 'mesma pergunta do mesmo cliente: resposta do cache (sem tokens)');
  ok(!b1.do_cache && chamadas.anthropic === 2, 'cliente diferente nunca recebe o cache de outro cliente');
  const t1 = await g.gerar({ ...req, cache: true, tools: [{ name: 'x', description: 'x', input_schema: { type: 'object', properties: {} } }] }, { origem: 'teste', cliente: 'disco' });
  const t2 = await g.gerar({ ...req, cache: true, tools: [{ name: 'x', description: 'x', input_schema: { type: 'object', properties: {} } }] }, { origem: 'teste', cliente: 'disco' });
  ok(!t1.do_cache && !t2.do_cache && chamadas.anthropic === 4, 'chamada com ferramentas nunca usa o cache de resposta');

  // 11) Provedor desabilitado / preferido
  zerar();
  comportamento.openai = () => resposta('openai pref');
  g.configurar({ preferido: 'openai' }, 'teste');
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'openai' && !r.fallback, 'provedor preferido vai primeiro');
  g.configurar({ preferido: null, desabilitados: ['anthropic', 'openai'] }, 'teste');
  comportamento.gemini = () => resposta('gemini');
  r = await g.gerar(req, { origem: 'teste' });
  ok(r.provedor === 'gemini' && chamadas.anthropic === 0, 'provedor desabilitado nunca é chamado');
  g.configurar({ desabilitados: [] }, 'teste');

  // 12) Roteamento por complexidade nos outros provedores
  zerar();
  let modeloUsado = '';
  comportamento.openai = (rq) => { modeloUsado = rq.modelo; return resposta(); };
  g.configurar({ preferido: 'openai' }, 'teste');
  await g.gerar({ ...req, model: 'claude-haiku-5-5' }, { origem: 'teste' });
  ok(modeloUsado === PROVEDORES.openai.modelos().simples, 'tarefa simples (haiku) vai para o modelo econômico da OpenAI');
  await g.gerar({ ...req, complexidade: 'complexo' }, { origem: 'teste' });
  ok(modeloUsado === PROVEDORES.openai.modelos().complexo, 'tarefa complexa vai para o modelo avançado');
  g.configurar({ preferido: null }, 'teste');

  // 13) Tradução de tool calling: Anthropic ⇄ OpenAI ⇄ Gemini, preservando histórico e ferramentas
  const ferramentas = [{ name: 'hugo_criar_pauta', description: 'cria pauta', input_schema: { type: 'object', properties: { titulo: { type: 'string', description: 't' }, canais: { type: 'array', items: { type: 'string' }, description: 'c' } }, required: ['titulo'], additionalProperties: false } }];
  const historico = [
    { role: 'user', content: 'Crie a pauta' },
    { role: 'assistant', content: [{ type: 'text', text: 'Vou criar.' }, { type: 'server_tool_use', id: 'srv1', name: 'tool_search_tool_bm25', input: {} }, { type: 'tool_use', id: 'toolu_1', name: 'hugo_criar_pauta', input: { titulo: 'X' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"status":"ok"}' }] },
  ];
  const oa = paraOpenAI({ system: ['fixo', 'volátil'], tools: ferramentas, messages: historico });
  ok(oa.messages[0].role === 'system' && /fixo[\s\S]*volátil/.test(oa.messages[0].content), 'OpenAI: system com as duas partes (marca e contexto do cliente preservados)');
  ok(oa.messages[2].tool_calls[0].function.name === 'hugo_criar_pauta' && JSON.parse(oa.messages[2].tool_calls[0].function.arguments).titulo === 'X', 'OpenAI: tool_use vira tool_calls');
  ok(oa.messages[3].role === 'tool' && oa.messages[3].tool_call_id === 'toolu_1', 'OpenAI: tool_result vira mensagem role=tool');
  ok(!JSON.stringify(oa).includes('server_tool_use'), 'blocos exclusivos da Anthropic não vazam para outro provedor');
  const volta = deOpenAI({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'call_9', function: { name: 'hugo_criar_pauta', arguments: '{"titulo":"Y"}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 20 } } }, 'gpt-5');
  ok(volta.stop_reason === 'tool_use' && volta.content[0].type === 'tool_use' && volta.content[0].input.titulo === 'Y' && volta.usage.cache_read_input_tokens === 20 && volta.usage.input_tokens === 30, 'OpenAI → formato canônico (tool_use, stop_reason e tokens)');
  const ge = paraGemini({ system: ['fixo'], tools: ferramentas, messages: historico });
  ok(ge.contents[1].role === 'model' && ge.contents[1].parts.some((p) => p.functionCall?.name === 'hugo_criar_pauta'), 'Gemini: tool_use vira functionCall');
  ok(ge.contents[2].parts[0].functionResponse?.name === 'hugo_criar_pauta', 'Gemini: tool_result vira functionResponse com o nome da função');
  ok(!('additionalProperties' in ge.tools[0].functionDeclarations[0].parameters), 'Gemini: esquema limpo (sem chaves não suportadas)');
  ok(JSON.stringify(esquemaGemini({ type: 'object', $schema: 'x', properties: { a: { type: 'string', default: 'z', description: 'd' } } })) === '{"type":"object","properties":{"a":{"type":"string","description":"d"}}}', 'esquemaGemini mantém só o subconjunto aceito');
  const vg = deGemini({ candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { name: 'hugo_criar_pauta', args: { titulo: 'Z' } } }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } }, 'gemini-2.5-pro');
  ok(vg.stop_reason === 'tool_use' && vg.content[0].name === 'hugo_criar_pauta' && vg.content[0].input.titulo === 'Z' && /^gem_/.test(vg.content[0].id), 'Gemini → formato canônico');

  // 14) Classificação de erros
  const cl = (e) => g.classificar(e).tipo;
  ok(cl({ status: 429, message: 'insufficient_quota: You exceeded your current quota' }) === 'credito', 'OpenAI 429 sem cota = sem crédito (não é rate limit)');
  ok(cl({ status: 403, message: 'API key not valid' }) === 'auth' && cl({ message: 'fetch failed', code: 'rede' }) === 'rede' && cl({ status: 404, message: 'model not found' }) === 'modelo', 'auth, rede e modelo indisponível classificados');
} catch (e) { console.error(e); fails++; }

fs.rmSync(DIR, { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
process.exitCode = fails ? 1 : 0;
setTimeout(() => process.exit(fails ? 1 : 0), 100).unref();
