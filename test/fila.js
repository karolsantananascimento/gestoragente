// Fila persistente, publicação idempotente e aprovação sem execução dupla. Em processo, com integrações simuladas:
// nada é publicado, enviado ou alterado de verdade.
import fs from 'node:fs';

const DIR = './data/fila-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'true', SECRETS_DIR: './nao-existe' });
for (const k of ['DATABASE_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'META_ACCESS_TOKEN']) delete process.env[k];

const { store } = await import('../src/store.js');
await store.init();
const fila = await import('../src/fila.js');
const { tick } = await import('../src/content.js');
const { adapters } = await import('../src/platforms/social.js');
const { proposeAction, approveAction, recuperarAcoesIncertas } = await import('../src/guardrails.js');
const { getPlatformTool } = await import('../src/registry.js');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const ate = async (cond, ms = 3000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await esperar(20); return cond(); };
const vencer = (t) => { t.proxima_em = new Date(Date.now() - 1000).toISOString(); };

try {
  /* ---------------------------------------------------------------- fila */
  const execucoes = [];
  let modo = 'ok';
  fila.registrar('teste.ia', async (p) => { execucoes.push(p.n); if (modo === 'sem_ia') throw new fila.AguardarIA('nenhuma IA'); if (modo === 'falha') throw new Error('API externa caiu'); return { feito: p.n }; }, { agente: 'hugo', maxTentativas: 3 });
  fila.registrar('teste.lento', async () => { await esperar(300); return 'ok'; }, { agente: 'luiz', concorrencia: 3 });
  fila.registrar('teste.externo', async () => 'ok', { agente: 'mariana', idempotente: false });
  fila.registrar('teste.verificavel', async () => 'ok', { agente: 'mariana', idempotente: false, verificar: async () => ({ feito: true, id_externo: 'abc' }) });
  fila.registrar('teste.timeout', async () => { await esperar(2000); }, { agente: 'luiz', timeoutMs: 100, maxTentativas: 1 });

  // idempotência
  const a = fila.enfileirar('teste.ia', { n: 1 }, { chave: 'k1', cliente: 'disco' });
  const b = fila.enfileirar('teste.ia', { n: 1 }, { chave: 'k1', cliente: 'disco' });
  ok(!a.existente && b.existente && a.tarefa.id === b.tarefa.id, 'mesma chave: não duplica a tarefa');
  await fila.ciclo(); await ate(() => a.tarefa.estado === 'concluida');
  ok(a.tarefa.estado === 'concluida' && a.tarefa.resultado.feito === 1 && execucoes.length === 1, 'worker executa e conclui com resultado registrado');
  ok(a.tarefa.historico.some((h) => h.estado === 'em_execucao') && a.tarefa.historico.some((h) => h.estado === 'concluida'), 'histórico de estados registrado');

  // sem IA: espera sem gastar tentativa e volta sozinha
  modo = 'sem_ia';
  const c = fila.enfileirar('teste.ia', { n: 2 }, { chave: 'k2', cliente: 'disco' }).tarefa;
  await fila.ciclo(); await ate(() => c.estado === 'aguardando_ia');
  ok(c.estado === 'aguardando_ia' && c.tentativas === 0 && Date.parse(c.proxima_em) > Date.now(), 'sem IA: tarefa preservada em "Aguardando IA", sem gastar tentativa');
  modo = 'ok'; vencer(c);
  await fila.ciclo(); await ate(() => c.estado === 'concluida');
  ok(c.estado === 'concluida', 'IA voltou: a tarefa guardada roda sozinha');

  // falha transitória → nova tentativa com backoff → dead letter → reprocessar
  modo = 'falha';
  const d = fila.enfileirar('teste.ia', { n: 3 }, { chave: 'k3', cliente: 'disco' }).tarefa;
  await fila.ciclo(); await ate(() => d.estado === 'nova_tentativa');
  ok(d.estado === 'nova_tentativa' && d.tentativas === 1 && Date.parse(d.proxima_em) > Date.now() + 20e3, 'falha: nova tentativa agendada com backoff');
  for (let i = 0; i < 2; i++) { vencer(d); await fila.ciclo(); await ate(() => d.estado !== 'em_execucao' && d.estado !== 'pendente'); await esperar(30); }
  ok(d.estado === 'falhou' && d.tentativas === 3 && d.precisa_intervencao, 'esgotou as tentativas: vai para falhou (dead letter), nada some');
  modo = 'ok';
  ok(!fila.reprocessar(d.id, 'teste').error && d.estado === 'pendente' && d.tentativas === 0, 'reprocessamento manual volta a tarefa para pendente');
  await fila.ciclo(); await ate(() => d.estado === 'concluida');
  ok(d.estado === 'concluida', 'tarefa reprocessada conclui');

  // concorrência: 1 por cliente e tipo
  const l1 = fila.enfileirar('teste.lento', {}, { cliente: 'disco' }).tarefa;
  const l2 = fila.enfileirar('teste.lento', {}, { cliente: 'disco' }).tarefa;
  const l3 = fila.enfileirar('teste.lento', {}, { cliente: 'lumiere' }).tarefa;
  await fila.ciclo();
  ok(l1.estado === 'em_execucao' && l2.estado === 'pendente' && l3.estado === 'em_execucao', 'clientes diferentes rodam juntos; o mesmo cliente espera a vez');
  await ate(() => l1.estado === 'concluida'); await fila.ciclo(); await ate(() => l2.estado === 'concluida');
  ok(l2.estado === 'concluida', 'a segunda do mesmo cliente roda depois');

  // timeout
  const to = fila.enfileirar('teste.timeout', {}, {}).tarefa;
  await fila.ciclo(); await ate(() => to.estado === 'falhou', 3000);
  ok(to.estado === 'falhou' && /tempo esgotado/.test(to.erro), 'timeout da tarefa vira falha registrada');

  // cancelamento
  const ca = fila.enfileirar('teste.ia', { n: 9 }, { quando: Date.now() + 3600e3 }).tarefa;
  ok(ca.estado === 'agendada', 'tarefa com horário futuro fica "agendada"');
  ok(!fila.cancelar(ca.id, 'teste').error && ca.estado === 'cancelada', 'cancelamento');

  // pausa de emergência e pausa por agente
  fila.pausarEmergencia(true, 'teste');
  const pe = fila.enfileirar('teste.ia', { n: 10 }, {}).tarefa;
  await fila.ciclo(); await esperar(50);
  ok(pe.estado === 'pendente', 'emergência: nada executa, nada se perde');
  fila.pausarEmergencia(false, 'teste'); await fila.ciclo(); await ate(() => pe.estado === 'concluida');
  ok(pe.estado === 'concluida', 'retomar: a tarefa segurada roda');
  fila.pausarAgente('hugo', true, 'teste');
  const pa = fila.enfileirar('teste.ia', { n: 11 }, {}).tarefa;
  await fila.ciclo(); await esperar(50);
  ok(pa.estado === 'pendente', 'agente pausado não executa');
  fila.pausarAgente('hugo', false, 'teste'); await fila.ciclo(); await ate(() => pa.estado === 'concluida');

  // reinício do servidor/worker durante a execução (trava de outro processo)
  const morto = (tipo) => { const t = fila.enfileirar(tipo, {}, {}).tarefa; Object.assign(t, { estado: 'em_execucao', tentativas: 1, lock: { boot: 'processo-antigo', ate: new Date(Date.now() + 3600e3).toISOString() } }); return t; };
  const r1 = morto('teste.ia'); const r2 = morto('teste.externo'); const r3 = morto('teste.verificavel');
  await fila.ciclo(); await esperar(50);
  ok(['nova_tentativa', 'em_execucao', 'concluida'].includes(r1.estado) && r1.historico.some((h) => /recuperada após reinício/.test(h.msg)), 'reinício: tarefa idempotente é recuperada e repetida com segurança');
  ok(r2.estado === 'falhou' && r2.incerto, 'reinício: ação externa não idempotente NÃO é repetida às cegas (fica "incerta")');
  ok(r3.estado === 'concluida' && r3.resultado?.feito, 'reinício: com verificação, consulta o estado externo antes de repetir');

  // persistência: o que está na fila está no armazenamento (arquivo/banco)
  await store.flush();
  const gravado = JSON.parse(fs.readFileSync(`${DIR}/store.json`, 'utf8'));
  ok(gravado.fila.some((t) => t.id === c.id && t.estado === 'concluida'), 'fila gravada no armazenamento (sobrevive a reinício)');

  /* ---------------------------------------------------------------- publicação idempotente */
  let publicacoes = 0; let comportamento = 'ok';
  adapters.instagram.publicar = async () => { publicacoes++; await esperar(100); if (comportamento === 'transitorio') throw new Error('fetch failed'); if (comportamento === 'token') throw new Error('Error validating access token: Session has expired'); return { id: `ig_${publicacoes}` }; };
  const post = (extra = {}) => { const it = { id: `p${Math.random().toString(36).slice(2, 8)}`, titulo: 'Post', legenda: 'l', cliente_id: 'disco', marca: 'Disco', canais: ['instagram'], status: 'agendado', data_publicacao: new Date(Date.now() - 60e3).toISOString(), canais_status: { instagram: { status: 'na_fila' } }, ...extra }; store.addContent(it); return it; };

  const p1 = post();
  await Promise.all([tick(), tick(), tick()]);
  ok(publicacoes === 1 && p1.canais_status.instagram.status === 'publicado' && p1.status === 'publicado', 'ticks simultâneos: publica UMA vez só');
  await tick();
  ok(publicacoes === 1, 'post já publicado nunca é republicado');

  const p2 = post({ canais_status: { instagram: { status: 'publicando', desde: new Date(Date.now() - 20 * 60e3).toISOString(), tentativas: 1 } } });
  const antes = publicacoes; await tick();
  ok(publicacoes === antes && p2.canais_status.instagram.status === 'incerto' && p2.status === 'erro', 'servidor caiu no meio da publicação: marca "incerto" e não republica às cegas');

  comportamento = 'transitorio';
  const p3 = post(); await tick();
  ok(p3.canais_status.instagram.status === 'na_fila' && p3.canais_status.instagram.proxima_tentativa && p3.canais_status.instagram.tentativas === 1, 'falha temporária da Meta: volta para a fila com nova tentativa agendada');
  const n3 = publicacoes; await tick();
  ok(publicacoes === n3, 'respeita o backoff (não martela a API)');
  comportamento = 'ok'; p3.canais_status.instagram.proxima_tentativa = new Date(Date.now() - 1000).toISOString(); await tick();
  ok(p3.canais_status.instagram.status === 'publicado' && p3.canais_status.instagram.tentativas === 2, 'na tentativa seguinte publica');

  comportamento = 'token';
  const p4 = post(); await tick();
  ok(p4.canais_status.instagram.status === 'erro' && p4.canais_status.instagram.token_expirado, 'token expirado: erro claro, sem retry inútil');
  comportamento = 'ok';

  fila.pausarEmergencia(true, 'teste');
  const p5 = post(); const n5 = publicacoes; await tick();
  ok(publicacoes === n5 && p5.canais_status.instagram.status === 'na_fila', 'emergência segura as publicações (sem perder o agendamento)');
  fila.pausarEmergencia(false, 'teste'); await tick();
  ok(p5.canais_status.instagram.status === 'publicado', 'ao retomar, publica o que estava segurado (usuário desconectado: roda no servidor)');

  /* ---------------------------------------------------------------- aprovação sem execução dupla */
  const ferramenta = getPlatformTool('meta_pausar_ativar');
  const prop = await proposeAction(ferramenta, { id: '123', status: 'PAUSED' }, 'teste');
  ok(prop.status === 'pendente_aprovacao', 'agente só PROPÕE a alteração de campanha (aguarda aprovação humana)');
  const [x, y] = await Promise.all([approveAction(prop.id, 'admin1'), approveAction(prop.id, 'admin2')]);
  ok([x.status, y.status].filter((s) => s === 'simulado').length === 1 && [x.status, y.status].includes('erro'), 'dois cliques em "aprovar" ao mesmo tempo: executa uma vez só');
  const prop2 = await proposeAction(ferramenta, { id: '456', status: 'PAUSED' }, 'teste');
  store.updateAction(prop2.id, { status: 'executing' });
  ok(recuperarAcoesIncertas().includes(prop2.id) && store.getAction(prop2.id).status === 'uncertain', 'reinício durante a execução: ação fica "incerta" para conferência');
  fila.pausarEmergencia(true, 'teste');
  const prop3 = await proposeAction(ferramenta, { id: '789', status: 'PAUSED' }, 'teste');
  ok((await approveAction(prop3.id, 'admin')).status === 'bloqueado', 'emergência bloqueia a execução de ações aprovadas');
  fila.pausarEmergencia(false, 'teste');
} catch (e) { console.error(e); fails++; }

fila.pararWorker();
fs.rmSync(DIR, { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
process.exitCode = fails ? 1 : 0;
setTimeout(() => process.exit(fails ? 1 : 0), 100).unref();
