// Persistência: imagens fora do estado JSON, migração do estado antigo e "salvo antes de responder".
process.env.DRY_RUN = 'true';
process.env.DATA_DIR = './data/persist-test';
process.env.DATABASE_URL = '';

import fs from 'node:fs';
import path from 'node:path';
fs.rmSync('./data/persist-test', { recursive: true, force: true });
fs.mkdirSync('./data/persist-test', { recursive: true });

// Estado antigo: imagem em base64 dentro do JSON
const antiga = 'e'.repeat(32);
fs.writeFileSync('./data/persist-test/store.json', JSON.stringify({ media: { [antiga]: { type: 'image/jpeg', data: Buffer.from('imagem antiga').toString('base64'), at: new Date().toISOString() } } }));

const { store } = await import('../src/store.js');
const { salvarAntesDeResponder } = await import('../src/persistir.js');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Migração: a imagem sai do estado e continua acessível
ok(!!store.media(antiga), 'imagem antiga continua listada');
await espera(50);
ok(store.media(antiga).data === undefined && store.media(antiga).bytes === 13, 'base64 sai do estado e fica só o tamanho');
ok(fs.existsSync(path.join('./data/persist-test/blobs', antiga)), 'bytes da imagem antiga vão para o armazenamento de blobs');
ok((await store.mediaData(antiga))?.toString() === 'imagem antiga', 'bytes da imagem antiga continuam legíveis');
const salvo = JSON.parse(fs.readFileSync('./data/persist-test/store.json', 'utf8'));
ok(!JSON.stringify(salvo).includes(Buffer.from('imagem antiga').toString('base64')), 'o arquivo de estado gravado não tem mais o base64');

// 2. Imagem nova: só metadados no estado
const nova = 'f'.repeat(32);
await store.setMedia(nova, { type: 'image/jpeg', buf: Buffer.from('nova'), at: new Date().toISOString(), temp: true });
ok(store.media(nova).data === undefined && store.media(nova).temp === true && store.media(nova).bytes === 4, 'imagem nova guarda só metadados no estado');
ok((await store.mediaData(nova)).toString() === 'nova', 'bytes da imagem nova são lidos');
const arq = await store.mediaFile(nova);
ok(arq && fs.readFileSync(arq).toString() === 'nova', 'há cópia local para servir com sendFile');
// aceita também base64 (geração de imagem da OpenAI)
const b64 = '1'.repeat(32);
await store.setMedia(b64, { type: 'image/jpeg', data: Buffer.from('base64').toString('base64'), at: new Date().toISOString() });
ok((await store.mediaData(b64)).toString() === 'base64', 'setMedia aceita base64');

// 3. Sem a cópia local (ex.: depois de um deploy), lê do armazenamento
fs.rmSync(arq);
ok((await store.mediaData(nova)).toString() === 'nova', 'sem cópia local, lê do armazenamento e refaz a cópia');

// 4. Apagar remove metadados, cópia e blob
ok(store.delMedia(nova) && !store.media(nova), 'delMedia tira a imagem do estado');
await espera(20);
ok(!fs.existsSync(path.join('./data/persist-test/blobs', nova)) && (await store.mediaData(nova)) === null, 'delMedia apaga os bytes também');

// 5. Temporárias velhas são varridas com os bytes
const velha = '2'.repeat(32);
await store.setMedia(velha, { type: 'image/jpeg', buf: Buffer.from('x'), at: new Date(Date.now() - 49 * 3600e3).toISOString(), temp: true });
ok(store.limparMediaTemp(48 * 3600e3) === 1 && !store.media(velha), 'temporárias com mais de 48 h são varridas');

// 6. Vídeo em partes: grava e lê de volta sem carregar tudo
const vid = '3'.repeat(32); const orig = './data/persist-test/v.bin'; const copia = './data/persist-test/v.copia';
fs.writeFileSync(orig, Buffer.alloc(10_000, 7));
await store.blobPutFile(vid, 'video/mp4', orig, 3000);
ok(await store.blobToFile(vid, copia, 3000) && fs.readFileSync(copia).equals(fs.readFileSync(orig)), 'blob gravado e lido em partes chega igual');

// 7. Middleware: com gravação pendente, só responde depois do flush
const ordem = [];
const fake = { pendente: () => true, flush: async () => { await espera(30); ordem.push('flush'); } };
const res = { json: () => { ordem.push('resposta'); } };
salvarAntesDeResponder(fake)({ method: 'POST' }, res, () => {});
res.json({ ok: true });
await espera(60);
ok(ordem.join(',') === 'flush,resposta', 'POST só responde depois de gravar');
const ordem2 = []; const res2 = { json: () => ordem2.push('resposta') };
salvarAntesDeResponder({ pendente: () => true, flush: async () => ordem2.push('flush') })({ method: 'GET' }, res2, () => {});
res2.json({}); await espera(10);
ok(ordem2.join(',') === 'resposta', 'GET responde sem esperar gravação');
const ordem3 = []; const res3 = { json: () => ordem3.push('resposta') };
salvarAntesDeResponder({ pendente: () => true, flush: async () => { throw new Error('banco fora'); } })({ method: 'POST' }, res3, () => {});
res3.json({}); await espera(10);
ok(ordem3.join(',') === 'resposta', 'se a gravação falhar, ainda responde (não trava a requisição)');

fs.rmSync('./data/persist-test', { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo.');
process.exit(fails ? 1 : 0);
