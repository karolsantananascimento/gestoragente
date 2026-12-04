// O time sempre termina o criativo: a geração entra na fila persistente, tenta de novo quando falha, reaproveita as
// lâminas que já saíram, espera o dia seguinte quando o teto diário acaba e a varredura recolhe peças paradas. Sem rede real.
import fs from 'node:fs';
const DIR = './data/criativos-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'false', ANTHROPIC_API_KEY: 'sk-ant-teste', OPENAI_API_KEY: 'sk-teste', OPENAI_TEXT: 'false', AI_PROVIDERS: 'anthropic', PUBLIC_URL: 'https://app.exemplo.com', IMAGE_DAILY_CAP: '50', AI_BACKOFF_MS: '5', SECRETS_DIR: './nao-existe' });
delete process.env.DATABASE_URL; delete process.env.GEMINI_API_KEY;

const sharp = (await import('sharp')).default;
const { store } = await import('../src/store.js');
await store.init();
const { config } = await import('../src/config.js');
const { pedirCriativo, varrerCriativos, fimDoDiaUTC } = await import('../src/tarefas.js');
const fila = await import('../src/fila.js');

let falhas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK  ' : 'FALHOU'} ${m}`); if (!c) falhas++; };

const img = (await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#111' } }).jpeg().toBuffer()).toString('base64');
let imagens = 0; let falharProximas = 0;
globalThis.fetch = async (url) => {
  if (String(url).includes('api.openai.com/v1/images')) {
    if (falharProximas > 0) { falharProximas--; return new Response(JSON.stringify({ error: { message: 'server error' } }), { status: 500, headers: { 'content-type': 'application/json' } }); }
    imagens++; return new Response(JSON.stringify({ data: [{ b64_json: img }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
};

store.clientes().push({ id: 'disco', nome: 'Disco', padrao: true, marca: { nome: 'Disco', identidade: 'x', tom_de_voz: 'direto', estilo_visual: 'P&B', estilo_comunicacao: 'direto' }, contas: {} });
const amanha = new Date(Date.now() + 864e5).toISOString();
const base = (extra) => ({ cliente_id: 'disco', status: 'em_arte', canais: ['instagram'], historico: [], legenda: 'Legenda.', briefing_arte: 'Fundo preto.', data_publicacao: amanha, arte_url: '', ...extra });
// roda o worker até a tarefa chegar a um estado final ou de espera; "adiantar" ignora o intervalo entre tentativas
async function rodar(id, { adiantar = true, ate = ['concluida', 'falhou'] } = {}) {
  for (let i = 0; i < 40; i++) {
    const t = fila.tarefa(id);
    if (ate.includes(t?.estado)) return t;
    if (adiantar && t?.estado === 'nova_tentativa' && t.proxima_em && Date.parse(t.proxima_em) > Date.now() + 60e3) return t; // espera longa (ex.: dia seguinte)
    if (adiantar && t?.proxima_em) t.proxima_em = new Date(Date.now() - 1000).toISOString();
    await fila.ciclo(); await new Promise((r) => setTimeout(r, 30));
  }
  return fila.tarefa(id);
}

// 1) Arte única: a primeira geração falha (erro da OpenAI) e a fila tenta de novo até sair
store.addContent(base({ id: 'feed1', titulo: 'Feed', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'Olá' }));
falharProximas = 1;
let { tarefa } = pedirCriativo('feed1');
ok(pedirCriativo('feed1').tarefa.id === tarefa.id, 'pedir de novo não duplica a tarefa (idempotente)');
let t = await rodar(tarefa.id);
let it = store.getContent('feed1');
ok(t.estado === 'concluida' && t.tentativas === 2, 'falha da OpenAI não perde a peça: a fila tenta de novo e conclui');
ok(it.status === 'aguardando_aprovacao' && !!it.arte_url, 'arte registrada e peça em Aprovação');

// 2) Carrossel: uma lâmina falha; na nova tentativa só ela é gerada (as outras são reaproveitadas)
store.addContent(base({ id: 'car1', titulo: 'Carrossel', formato: 'carrossel', formato_midia: 'ig_carrossel', slides: [{ titulo: 'Capa', texto: 'a' }, { titulo: 'Dois', texto: 'b' }, { titulo: 'CTA', texto: 'c' }] }));
imagens = 0; falharProximas = 1;
({ tarefa } = pedirCriativo('car1'));
t = await rodar(tarefa.id);
it = store.getContent('car1');
ok(t.estado === 'concluida' && it.arte_urls?.length === 3 && it.status === 'aguardando_aprovacao', 'carrossel conclui com 3 imagens separadas após a falha');
ok(imagens === 3, `nenhuma lâmina gerada duas vezes (geradas: ${imagens}, esperado 3)`);
ok(!it.arte_parcial, 'lâminas parciais limpas depois de concluir');

// 3) Teto diário: a tarefa espera o dia seguinte (não falha, não some)
store.addContent(base({ id: 'feed2', titulo: 'Feed 2', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'Teto' }));
config.imageDailyCap = 0;
({ tarefa } = pedirCriativo('feed2'));
t = await rodar(tarefa.id);
ok(t.estado === 'nova_tentativa' && Date.parse(t.proxima_em) === fimDoDiaUTC() && t.tentativas === 0, 'teto diário: espera o dia seguinte sem gastar tentativa');
config.imageDailyCap = 50;
t.proxima_em = new Date(Date.now() - 1000).toISOString();
t = await rodar(tarefa.id);
ok(t.estado === 'concluida' && store.getContent('feed2').status === 'aguardando_aprovacao', 'no dia seguinte a arte sai sozinha');

// 4) Varredura: recolhe peça de imagem parada em "Em arte"; deixa de fora vídeo, planilha, arquivada e post vencido
store.addContent(base({ id: 'parada', titulo: 'Parada', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x' }));
store.addContent(base({ id: 'vencida', titulo: 'Vencida', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x', data_publicacao: new Date(Date.now() - 864e5).toISOString() }));
store.addContent(base({ id: 'planilha', titulo: 'Planilha', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x', objetivo: 'Pauta da agência (planilha)' }));
store.addContent(base({ id: 'arq', titulo: 'Arquivada', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x', arquivado: true }));
store.addContent(base({ id: 'semdata', titulo: 'Sem data', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x', data_publicacao: null }));
const v = varrerCriativos();
const chaves = v.enfileiradas.map((id) => fila.tarefa(id).chave).sort();
ok(JSON.stringify(chaves) === JSON.stringify(['criativo:parada', 'criativo:semdata']), `varredura enfileira só as peças certas (${chaves.join(', ')})`);
ok(v.vencidas.includes('vencida'), 'post com data vencida fica de fora e é informado');
ok(varrerCriativos().enfileiradas.length === 0, 'varrer de novo não duplica');

// 5) Peça que já tem arte ou saiu de "Em arte": a tarefa encerra sem gerar imagem
const arteAntes = store.getContent('feed1').arte_url;
({ tarefa } = pedirCriativo('feed1', { por: 'teste' }));
t = await rodar(tarefa.id);
ok(t.estado === 'concluida' && store.getContent('feed1').arte_url === arteAntes && store.getContent('feed1').status === 'aguardando_aprovacao', 'peça já com arte: nada a fazer, a arte não é refeita');

// 6) Sem chave da OpenAI: espera a integração (não descarta)
store.addContent(base({ id: 'feed3', titulo: 'Feed 3', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'x' }));
const chave = config.openaiKey; config.openaiKey = '';
({ tarefa } = pedirCriativo('feed3'));
t = await rodar(tarefa.id, { adiantar: false, ate: ['aguardando_integracao', 'concluida', 'falhou'] });
ok(t.estado === 'aguardando_integracao', 'sem OPENAI_API_KEY: tarefa espera a chave ser configurada');
config.openaiKey = chave;

// 7) Gerar agora (decisão do administrador): passa do teto só para esta peça; as outras continuam esperando
store.addContent(base({ id: 'feed4', titulo: 'Feed 4', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'Agora' }));
store.addContent(base({ id: 'feed5', titulo: 'Feed 5', formato: 'feed', formato_midia: 'ig_feed', texto_arte: 'Espera' }));
config.imageDailyCap = 0;
const t4 = pedirCriativo('feed4').tarefa; const t5 = pedirCriativo('feed5').tarefa;
await rodar(t4.id); await rodar(t5.id);
ok(t4.estado === 'nova_tentativa' && t5.estado === 'nova_tentativa', 'com o teto esgotado as duas peças esperam o dia seguinte');
const ag = pedirCriativo('feed4', { por: 'admin@x', agora: true });
ok(ag.tarefa.id === t4.id, 'gerar agora reaproveita a tarefa que esperava (não duplica)');
await rodar(t4.id);
ok(t4.estado === 'concluida' && store.getContent('feed4').status === 'aguardando_aprovacao', 'gerar agora: a peça sai mesmo com o teto esgotado');
ok(fila.tarefa(t5.id).estado === 'nova_tentativa' && store.getContent('feed5').status === 'em_arte', 'as outras peças continuam respeitando o teto');
config.imageDailyCap = 50;

fila.pararWorker?.();
fs.rmSync(DIR, { recursive: true, force: true });
if (falhas) { console.log(`\n${falhas} falha(s)`); process.exit(1); }
console.log('criativos ok');
process.exit(0);
