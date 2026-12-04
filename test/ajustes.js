// Ajustes pedidos numa peça voltam para o time: Hugo ajusta o texto, Luiz refaz a arte (só as lâminas afetadas no
// carrossel) e a peça volta para Aprovação. Também confere que o chat reconhece pedido de produção. Sem rede real.
import fs from 'node:fs';
const DIR = './data/ajustes-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'false', ANTHROPIC_API_KEY: 'sk-ant-teste', OPENAI_API_KEY: 'sk-teste', OPENAI_TEXT: 'false', AI_PROVIDERS: 'anthropic', PUBLIC_URL: 'https://app.exemplo.com', IMAGE_DAILY_CAP: '50', AI_BACKOFF_MS: '5', SECRETS_DIR: './nao-existe' });
delete process.env.DATABASE_URL; delete process.env.GEMINI_API_KEY;

const sharp = (await import('sharp')).default;
const { store } = await import('../src/store.js');
await store.init();
const { PROVEDORES } = await import('../src/ia/adaptadores.js');
const { config } = await import('../src/config.js');
const { aplicarAjustes, criarCriativos } = await import('../src/agent.js');
const { requestChanges, approveItem } = await import('../src/content.js');
const { pedirAjustes } = await import('../src/tarefas.js');
const fila = await import('../src/fila.js');
const { pareceProducao } = await import('../src/commands.js');

let falhas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK  ' : 'FALHOU'} ${m}`); if (!c) falhas++; };

// IA simulada: devolve a decisão que o teste quiser (ferramenta aplicar_ajustes)
let decisao = null; let chamadasIA = 0; let ultimoPrompt = '';
PROVEDORES.anthropic.gerar = async (req) => {
  chamadasIA++; ultimoPrompt = JSON.stringify(req.messages);
  return { content: [{ type: 'tool_use', id: 't1', name: 'aplicar_ajustes', input: decisao }], stop_reason: 'tool_use', usage: { input_tokens: 500, output_tokens: 100 } };
};
// OpenAI de imagem simulada: devolve uma imagem 2:3 válida
const img = (await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#111' } }).jpeg().toBuffer()).toString('base64');
let imagens = 0; const promptsImagem = [];
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).includes('api.openai.com/v1/images')) { imagens++; try { promptsImagem.push(JSON.parse(opts.body).prompt); } catch { promptsImagem.push(String(opts.body?.get?.('prompt') || '')); } return new Response(JSON.stringify({ data: [{ b64_json: img }] }), { status: 200, headers: { 'content-type': 'application/json' } }); }
  return new Response('{}', { status: 404 });
};

store.clientes().push({ id: 'disco', nome: 'Disco', padrao: true, marca: { nome: 'Disco', identidade: 'x', tom_de_voz: 'direto', estilo_visual: 'P&B', estilo_comunicacao: 'direto' }, contas: {} });
const midia = async () => { const id = Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32); await store.setMedia(id, { type: 'image/jpeg', buf: Buffer.from(img, 'base64'), at: new Date().toISOString() }); return `https://app.exemplo.com/media/${id}`; };
const base = (extra) => ({ cliente_id: 'disco', status: 'aguardando_aprovacao', canais: ['instagram'], historico: [], legenda: 'Legenda original.', briefing_arte: 'Fundo preto.', ...extra });

// 1) Carrossel: ajuste numa lâmina só → só ela é refeita; a peça volta para Aprovação
const urls = [await midia(), await midia(), await midia()];
store.addContent(base({ id: 'car1', titulo: 'Carrossel', formato: 'carrossel', formato_midia: 'ig_carrossel', slides: [{ titulo: 'Capa', texto: 'a' }, { titulo: 'Dois', texto: 'erro de digitação' }, { titulo: 'CTA', texto: 'c' }], arte_urls: urls.slice(), arte_url: urls[0] }));
requestChanges('car1', 'Na lâmina 2, corrija o texto para "sem erro".', 'cliente@x');
ok(store.getContent('car1').status === 'ajustes', 'pedir ajustes deixa a peça em "ajustes"');
decisao = { slides: ['Capa | a', 'Dois | sem erro', 'CTA | c'], laminas_refazer: [2], refazer_arte: true, resumo: 'Texto da lâmina 2 corrigido.' };
let r = await aplicarAjustes('car1', 'auto:time');
let it = store.getContent('car1');
ok(r.status === 'ok' && r.refez_arte && imagens === 1, 'carrossel: só 1 imagem gerada (a lâmina afetada)');
ok(it.arte_urls[0] === urls[0] && it.arte_urls[2] === urls[2] && it.arte_urls[1] !== urls[1], 'lâminas 1 e 3 ficam iguais; a 2 é nova');
ok(it.slides[1].texto === 'sem erro', 'roteiro da lâmina 2 atualizado');
ok(it.status === 'aguardando_aprovacao' && !it.feedback && /sem erro/.test(it.feedback_aplicado), 'peça volta para Aprovação e o ajuste fica registrado como aplicado');
ok(it.historico.some((h) => /Ajustes aplicados pelo time/.test(h.text)), 'histórico mostra que o time aplicou');
ok(/corrija o texto/.test(ultimoPrompt), 'a IA recebe o pedido de ajuste do cliente');

// 2) Só legenda: não gasta imagem
const u2 = await midia(); imagens = 0;
store.addContent(base({ id: 'feed1', titulo: 'Feed', formato: 'feed', formato_midia: 'ig_feed', arte_url: u2 }));
requestChanges('feed1', 'Tire a hashtag #promo da legenda.', 'cliente@x');
decisao = { legenda: 'Legenda nova sem hashtag.', refazer_arte: false, resumo: 'Hashtag removida.' };
r = await aplicarAjustes('feed1');
it = store.getContent('feed1');
ok(r.status === 'ok' && !r.refez_arte && imagens === 0 && it.arte_url === u2, 'ajuste só de legenda: arte mantida, nenhuma imagem gerada');
ok(it.legenda === 'Legenda nova sem hashtag.' && it.status === 'aguardando_aprovacao', 'legenda trocada e peça de volta em Aprovação');

// 3) Sem geração de imagem (simulação): o texto é salvo, a arte espera; ao voltar, não chama a IA de novo
const u3 = await midia();
store.addContent(base({ id: 'feed2', titulo: 'Feed 2', formato: 'feed', formato_midia: 'ig_feed', arte_url: u3, texto_arte: 'Texto antigo' }));
requestChanges('feed2', 'Troque o texto da arte para "Texto novo".', 'cliente@x');
decisao = { texto_arte: 'Texto novo', refazer_arte: true, resumo: 'Texto da arte trocado.' };
config.dryRun = true; chamadasIA = 0;
r = await aplicarAjustes('feed2');
it = store.getContent('feed2');
ok(r.status === 'aguardando_integracao' && it.status === 'ajustes' && it.texto_arte === 'Texto novo' && it.arte_url === u3, 'sem geração de imagem: texto salvo, arte antiga mantida, peça espera em "ajustes"');
config.dryRun = false; imagens = 0;
r = await aplicarAjustes('feed2');
it = store.getContent('feed2');
ok(r.status === 'ok' && chamadasIA === 1 && imagens === 1 && it.arte_url !== u3 && it.status === 'aguardando_aprovacao', 'nova tentativa reaproveita a decisão (sem chamar a IA de novo) e refaz a arte');

// 4) Vídeo: roteiro ajustado e o vídeo fica com o Vítor
store.addContent(base({ id: 'vid1', titulo: 'Reels', formato: 'reels', formato_midia: 'reels', roteiro: 'Cena 1: antiga', arte_url: '' }));
requestChanges('vid1', 'Comece o vídeo pelo preço.', 'cliente@x');
decisao = { roteiro: 'Cena 1: o preço', refazer_arte: true, resumo: 'Roteiro começa pelo preço.' };
r = await aplicarAjustes('vid1');
it = store.getContent('vid1');
ok(r.status === 'ok' && r.pendente === 'vitor' && it.roteiro === 'Cena 1: o preço' && it.status === 'ajustes', 'vídeo: roteiro ajustado e a peça fica com o Vítor para refazer');

// 5) Pela fila: pedir ajustes entra na fila do time e é aplicado pelo worker
const u5 = await midia();
store.addContent(base({ id: 'feed3', titulo: 'Feed 3', formato: 'feed', formato_midia: 'ig_feed', arte_url: u5 }));
requestChanges('feed3', 'Legenda mais curta.', 'cliente@x');
decisao = { legenda: 'Curta.', refazer_arte: false, resumo: 'Legenda encurtada.' };
const { tarefa } = pedirAjustes('feed3', { por: 'cliente@x' });
ok(pedirAjustes('feed3').tarefa.id === tarefa.id, 'pedir de novo não duplica a tarefa (idempotente)');
for (let i = 0; i < 20 && !['concluida', 'falhou'].includes(fila.tarefa(tarefa.id)?.estado); i++) { await fila.ciclo(); await new Promise((ok2) => setTimeout(ok2, 50)); }
ok(fila.tarefa(tarefa.id)?.estado === 'concluida' && store.getContent('feed3').status === 'aguardando_aprovacao', 'worker aplica o ajuste e a peça volta para Aprovação');

// 7) Carrossel com as lâminas só no briefing: vira uma imagem por lâmina (nunca um mosaico numa imagem só)
imagens = 0;
store.addContent(base({ id: 'car2', status: 'em_arte', titulo: 'Marketing 2027', formato: 'carrossel', formato_midia: 'ig_carrossel', slides: [], arte_url: '', briefing_arte: 'Estilo Disco, fundo preto.\nCapa: O marketing de 2027 não precisa de mais um executor\nLâmina 2: O que está mudando | A IA já faz boa parte da execução\nLâmina 3: Execução deixou de ser o gargalo' }));
promptsImagem.length = 0;
const cc = await criarCriativos(['car2']);
it = store.getContent('car2');
ok(cc[0]?.status === 'ok' && imagens === 3 && it.arte_urls.length === 3 && it.slides.length === 3, 'carrossel sem roteiro: lâminas lidas do briefing, 3 imagens separadas');
ok(promptsImagem.length === 3 && promptsImagem.every((p) => new Set(p.match(/gargalo|O que está mudando|precisa de mais um executor/g) || []).size === 1), 'cada imagem recebe só o texto da própria lâmina (sem o briefing inteiro)');
// 8) Aprovação recusa carrossel com uma imagem só
const u8 = await midia();
store.addContent(base({ id: 'car3', titulo: 'Carrossel mosaico', formato: 'carrossel', formato_midia: 'ig_carrossel', arte_url: u8, arte_urls: [], data_publicacao: new Date(Date.now() + 864e5).toISOString() }));
const ap = await approveItem('car3', 'admin@x');
ok(ap.error && /imagem só/.test(ap.error) && store.getContent('car3').status === 'aguardando_aprovacao', 'aprovação recusa carrossel com uma imagem só (sairia como post único ou mosaico)');

// 6) Chat: pedido de produção vira pedido ao time; conversa e tráfego não
ok(['crie 3 posts sobre atendimento', 'faça um carrossel sobre black friday', 'preciso de um reels para sexta', 'quero 2 stories da promoção'].every(pareceProducao), 'chat reconhece pedido de produção (posts, carrossel, reels, stories)');
ok(!['como está o desempenho dos posts?', 'crie uma campanha no meta', 'o que você acha do carrossel?', 'oi, tudo bem?'].some(pareceProducao), 'pergunta, conversa e tráfego pago continuam indo para a conversa');

// 9) Peça ainda sem arte: o ajuste muda o texto, a peça volta para "Em arte" e o Luiz cria a arte já ajustada (nunca vai
//    para Aprovação sem arte)
store.addContent(base({ id: 'semarte', status: 'em_arte', titulo: 'Sem arte', formato: 'feed', formato_midia: 'ig_feed', arte_url: '', texto_arte: 'Antigo' }));
requestChanges('semarte', 'Troque o texto da arte para "Novo".', 'cliente@x');
decisao = { texto_arte: 'Novo', refazer_arte: true, resumo: 'Texto trocado.' };
r = await aplicarAjustes('semarte');
it = store.getContent('semarte');
ok(r.status === 'ok' && r.pendente === 'criativo' && it.status === 'em_arte' && it.texto_arte === 'Novo' && !it.arte_url && !it.feedback, 'sem arte: texto ajustado e a peça volta para Em arte (não vai para Aprovação sem arte)');
// 10) Teto diário no meio do ajuste: a tarefa espera o dia seguinte (não queima tentativas nem falha)
const u10 = await midia();
store.addContent(base({ id: 'teto1', titulo: 'Teto', formato: 'feed', formato_midia: 'ig_feed', arte_url: u10 }));
requestChanges('teto1', 'Troque a cor do fundo para azul.', 'cliente@x');
decisao = { briefing_arte: 'Fundo azul.', refazer_arte: true, resumo: 'Fundo azul.' };
config.imageDailyCap = 0;
const tt = pedirAjustes('teto1').tarefa;
for (let k = 0; k < 20 && !['nova_tentativa', 'concluida', 'falhou'].includes(fila.tarefa(tt.id)?.estado); k++) { await fila.ciclo(); await new Promise((ok2) => setTimeout(ok2, 50)); }
const est = fila.tarefa(tt.id);
ok(est.estado === 'nova_tentativa' && est.tentativas === 0 && Date.parse(est.proxima_em) > Date.now() + 60e3 && store.getContent('teto1').status === 'ajustes', 'teto diário no ajuste: espera o dia seguinte sem gastar tentativa; a peça segue em ajustes');
config.imageDailyCap = 50;

fila.pararWorker?.();
fs.rmSync(DIR, { recursive: true, force: true });
if (falhas) { console.log(`\n${falhas} falha(s)`); process.exit(1); }
console.log('ajustes ok');
process.exit(0);
