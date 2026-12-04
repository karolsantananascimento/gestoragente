// Enquadramento das artes no tamanho do feed (4:5): recorta só fundo; com conteúdo na borda, completa as laterais.
import fs from 'node:fs';
process.env.DATA_DIR = './data/enquadrar-test';
process.env.DATABASE_URL = '';
fs.rmSync('./data/enquadrar-test', { recursive: true, force: true });
const sharp = (await import('sharp')).default;
const { enquadrar, ajustarArtesDoItem, ajustarArtesPendentes, dentroDoFeed } = await import('../src/enquadrar.js');
const { store } = await import('../src/store.js');

let falhas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK  ' : 'FALHOU'} ${m}`); if (!c) falhas++; };

// Arte 2:3 como a OpenAI entrega: fundo escuro uniforme e um bloco claro (o "texto") onde for pedido.
async function arte(W, H, blocos) {
  const comp = blocos.map(([left, top, width, height]) => ({ input: { create: { width, height, channels: 3, background: '#f2f2f2' } }, left, top }));
  return sharp({ create: { width: W, height: H, channels: 3, background: '#0b0b0b' } }).composite(comp).jpeg().toBuffer();
}
const dim = async (b) => { const m = await sharp(b).metadata(); return [m.width, m.height]; };

// 1) Conteúdo só no centro → recorte central para 1080x1350
const centro = await arte(1024, 1536, [[100, 400, 824, 700]]);
const r1 = await enquadrar(centro);
ok(r1.modo === 'recorte' && (await dim(r1.buf)).join('x') === '1080x1350', 'arte 2:3 com bordas livres vira 1080x1350 por recorte');

// 2) Texto encostado no topo → não corta: reduz e completa as laterais com a cor do fundo
const topo = await arte(1024, 1536, [[100, 20, 824, 120], [100, 600, 824, 300]]);
const r2 = await enquadrar(topo);
ok(r2.modo === 'margem' && (await dim(r2.buf)).join('x') === '1080x1350', 'texto perto da borda: nada é cortado (margem lateral) e fica 1080x1350');
const { data: px } = await sharp(r2.buf).extract({ left: 5, top: 675, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
ok(px[0] < 40 && px[1] < 40 && px[2] < 40, 'a margem lateral usa a cor do fundo da arte (sem faixa branca)');
const { data: topoPx } = await sharp(r2.buf).extract({ left: 540, top: 40, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
ok(topoPx[0] > 200, 'o texto do topo continua na imagem');

// 3) Já no tamanho certo → não mexe
const certo = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#222' } }).jpeg().toBuffer();
ok((await enquadrar(certo)).modo === 'igual', 'arte já em 1080x1350 fica igual');

// 4) Story: 2:3 → 9:16 (corta as laterais)
const r4 = await enquadrar(centro, [1080, 1920]);
ok((await dim(r4.buf)).join('x') === '1080x1920', 'story sai em 1080x1920');

ok(!dentroDoFeed(1024, 1536) && dentroDoFeed(1080, 1350) && dentroDoFeed(1080, 1080), 'proporção aceita pelo feed: 2:3 fora, 4:5 e 1:1 dentro');

// 5) Carrossel pendente com lâminas 2:3 guardadas no sistema → todas viram 1080x1350, original guardado
store.clientes().push({ id: 'disco', nome: 'Disco', padrao: true, marca: {}, contas: {} });
const ids = [];
for (const b of [centro, topo, certo]) { const id = Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32); await store.setMedia(id, { type: 'image/jpeg', buf: b, at: new Date().toISOString() }); ids.push(id); }
const urls = ids.map((id) => `https://app.exemplo.com/media/${id}`);
store.addContent({ id: 'c1', cliente_id: 'disco', status: 'aguardando_aprovacao', formato_midia: 'ig_carrossel', titulo: 'Carrossel', arte_urls: urls.slice(), arte_url: urls[0], historico: [] });
store.addContent({ id: 'c2', cliente_id: 'disco', status: 'publicado', formato_midia: 'ig_carrossel', titulo: 'Já publicado', arte_urls: urls.slice(0, 2), arte_url: urls[0], historico: [] });
store.addContent({ id: 'c3', cliente_id: 'disco', status: 'aguardando_aprovacao', formato_midia: 'ig_story', titulo: 'Story', arte_urls: [], arte_url: urls[0], historico: [] });
const feitos = await ajustarArtesPendentes();
const c1 = store.getContent('c1');
ok(feitos.length === 1 && feitos[0].id === 'c1' && feitos[0].alteradas === 2, 'só o carrossel pendente é ajustado (publicado e story ficam como estão)');
const tamanhos = [];
for (const u of c1.arte_urls) tamanhos.push((await dim(await store.mediaData(u.split('/media/')[1]))).join('x'));
ok(tamanhos.every((t) => t === '1080x1350'), `todas as lâminas ficam 1080x1350 (${tamanhos.join(', ')})`);
ok(c1.arte_urls[2] === urls[2] && c1.arte_url === c1.arte_urls[0], 'lâmina que já estava certa mantém o mesmo link; capa atualizada');
ok(JSON.stringify(c1.arte_anterior) === JSON.stringify(urls), 'links originais guardados em arte_anterior');
ok(/4:5/.test(c1.historico.at(-1)?.text || ''), 'histórico registra o ajuste');
ok(store.getContent('c2').arte_urls[0] === urls[0] && store.getContent('c3').arte_url === urls[0], 'publicado e story não mudam');
ok((await ajustarArtesDoItem(c1)).alteradas === 0, 'rodar de novo não refaz nada (idempotente)');

fs.rmSync('./data/enquadrar-test', { recursive: true, force: true });
if (falhas) { console.log(`\n${falhas} falha(s)`); process.exit(1); }
console.log('enquadrar ok');
process.exit(0);
