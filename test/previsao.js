// Testa a previsão de tempo da rodada (texto + artes em paralelo) e a leitura de quantas peças um pedido pede.
import fs from 'node:fs';

const DIR = './data/previsao-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DATABASE_URL: '', DRY_RUN: 'false', OPENAI_API_KEY: 'sk-teste-local', ANTHROPIC_API_KEY: '', IMG_PARALELO: '3' });

const { pautasNoPedido, estimarRodada, IMG_PARALELO } = await import('../src/agent.js');
const { store } = await import('../src/store.js');
const { createRequest } = await import('../src/content.js');

let falhas = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) falhas++; };

ok(pautasNoPedido('Quero uma pauta de 3 posts por semana para o Instagram') === 3, '"3 posts por semana" conta 3 peças');
ok(pautasNoPedido('crie cinco carrosséis sobre atendimento') === 5, '"cinco carrosséis" conta 5 peças');
ok(pautasNoPedido('um post sobre a aula experimental') === 1, '"um post" conta 1 peça');
ok(pautasNoPedido('post sobre a promoção de sábado') === 1, 'sem número conta 1 peça');
ok(pautasNoPedido('quero 40 posts') === 12, 'teto de 12 peças por pedido');
ok(IMG_PARALELO === 3, 'artes geradas 3 por vez (IMG_PARALELO)');

await store.init?.();
const cid = store.clientes()[0]?.id;
createRequest({ cliente: cid, texto: 'Quero uma pauta de 3 posts por semana para o Instagram' }, 'teste@local');
const e = estimarRodada(cid);
ok(e.pautas === 3, `previsão conta as 3 peças do pedido (contou ${e.pautas})`);
// sem histórico: 15 s fixos + 3 × 12 s de texto + 1 lote paralelo × 88 s de arte = 139 s → 3 min (antes dizia 1 min e levou 4)
ok(e.minutos === 3, `previsão sem histórico: 3 min para 3 peças com arte (deu ${e.minutos})`);

// com histórico real do teste em produção: texto 30 s para 3 pautas, artes de ~75 s
store.log({ type: 'auto_hugo', cliente: cid, pautas_criadas: 3, ms: 255000, ms_texto: 30000 });
store.log({ type: 'auto_criativos', resultados: [{ status: 'ok', ms: 74000 }, { status: 'ok', ms: 72000 }, { status: 'ok', ms: 77000 }] });
const e2 = estimarRodada(cid);
ok(e2.minutos === 2 && /média real/.test(e2.base), `previsão com histórico: ~2 min para 3 peças com artes em paralelo (deu ${e2.minutos}, ${e2.base})`);

fs.rmSync(DIR, { recursive: true, force: true });
console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
