import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { FORMATOS } from './formatos.js';

// Persistência: Postgres quando DATABASE_URL existe (recomendado, sobrevive a deploys);
// senão arquivo JSON em DATA_DIR. ATENÇÃO: no plano gratuito do Render o disco é efêmero.
const file = () => path.join(config.dataDir, 'store.json');

let state = null;
let pool = null;
let timer = null;
let writing = Promise.resolve();

const SEED_CLIENTS = [
  ['disco', 'Disco', 2], ['michie-farfan', 'Michie Farfan', 2], ['operizy', 'Operizy', 7],
  ['senhorita-moca', 'Senhorita Moça', 3], ['lumiere', 'Lumiere', 2], ['contrafluxo-pratas', 'ContraFluxo Pratas', 2],
];
const defaultBrand = () => { try { return JSON.parse(fs.readFileSync(fileURLToPath(new URL('./brandDefault.json', import.meta.url)), 'utf8')); } catch { return {}; } };

// Kits de marca entregues junto com o código (src/kits/<id-do-cliente>.json). Só preenchem campos vazios: o que a administradora editar no painel nunca é sobrescrito.
const kitPadrao = (id) => { try { return JSON.parse(fs.readFileSync(fileURLToPath(new URL(`./kits/${id}.json`, import.meta.url)), 'utf8')); } catch { return null; } };

const normalize = (s) => {
  s.actions ||= [];
  s.audit ||= [];
  s.users ||= [];
  s.invites ||= [];
  s.content ||= [];
  s.brand ||= {};
  s.media ||= {};
  s.settings ||= {};
  s.seeded ||= [];
  s.pedidos ||= [];
  s.integracoes ||= {};
  s.cerebro ||= { memorias: [] }; s.cerebro.memorias ||= [];
  s.tenants ||= []; s.uso ||= {};
  // Arquitetura operacional: fila persistente de tarefas, estado dos provedores de IA e incidentes (Saúde Operacional).
  s.fila ||= []; s.ia ||= {}; s.incidentes ||= [];
  s.assinaturas ||= []; s.packs ||= {}; // assinaturas dos projetos e ajustes dos packs (src/saas/assinaturas.js)
  s.assinaturas = s.assinaturas.filter((a) => a.projeto_id); // formato antigo (assinatura por cliente) nunca foi para produção
  for (const u of s.users) u.tenant_id ||= 'principal';
  s.vendas ||= { leads: [], config: {}, disparos: [] };
  s.vendas.leads ||= []; s.vendas.config ||= {}; s.vendas.disparos ||= [];
  // Áreas de trabalho por cliente. O kit/pautas que existiam antes pertencem à Disco (cliente padrão).
  if (!Array.isArray(s.clientes) || !s.clientes.length) {
    s.clientes = SEED_CLIENTS.map(([id, nome, meta]) => ({
      id, nome, meta_semanal: meta, padrao: id === 'disco', contas: {}, criado_em: new Date().toISOString(),
      marca: id === 'disco' ? (Object.keys(s.brand).length ? s.brand : defaultBrand()) : { nome },
    }));
  }
  for (const c of s.clientes) {
    c.tenant_id ||= 'principal'; // projeto dono do cliente; os que já existiam são do projeto principal (Disco)
    const kit = kitPadrao(c.id);
    if (kit) { c.marca ||= {}; for (const [k, v] of Object.entries(kit)) if (!c.marca[k] || (k === 'nome' && Object.keys(c.marca).length === 1)) c.marca[k] = v; }
  }
  for (const c of s.content) if (!c.cliente_id) c.cliente_id = 'disco';
  // Pautas de vídeo criadas antes do editor de vídeo existir: saem da fila do designer e vão para "Em vídeo".
  const ehVid = (c) => FORMATOS[c.formato_midia]?.midia === 'video' || ['reels', 'tiktok', 'shorts', 'youtube'].includes(String(c.formato || '').toLowerCase());
  for (const c of s.content) if (c.status === 'em_arte' && ehVid(c)) { c.status = 'em_video'; c.roteiro ||= c.briefing_arte || ''; }
  for (const p of s.pedidos) if (!p.cliente_id) p.cliente_id = 'disco';
  return s;
};

function load() {
  if (state) return state;
  try { state = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { state = {}; }
  state = normalize(state);
  migrarMidias().catch((e) => console.error('[store] falha ao migrar imagens:', e.message));
  return state;
}

// Imagens (capas, lâminas, artes geradas): os BYTES ficam fora do estado JSON, na tabela media_blob (ou DATA_DIR/blobs),
// com uma cópia em disco local para servir rápido. No estado fica só { type, at, temp, bytes }.
// Antes os bytes ficavam em base64 dentro do estado: cada imagem engordava o JSON gravado inteiro a cada mudança,
// a memória estourava, o processo caía e as gravações dos últimos segundos se perdiam.
const cacheMidia = (id) => path.join(os.tmpdir(), `gestoragente-mcache-${id}`);
const ID_BLOB = /^[a-f0-9]{32}$/;
function gravarCacheMidia(id, buf) {
  try { const tmp = `${cacheMidia(id)}.${process.pid}.part`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, cacheMidia(id)); } catch (e) { console.error('[store] cache da imagem:', e.message); }
}
function apagarCacheMidia(id) { try { fs.unlinkSync(cacheMidia(id)); } catch {} }

// Move para fora do estado as imagens que ainda estão em base64 (estado antigo). Grava o blob antes de tirar do JSON.
let migrando = null;
function migrarMidias() {
  if (migrando) return migrando;
  migrando = (async () => {
    const md = state.media; let n = 0;
    for (const [id, m] of Object.entries(md)) {
      if (!m || typeof m.data !== 'string') continue;
      const buf = Buffer.from(m.data, 'base64');
      if (ID_BLOB.test(id)) { gravarCacheMidia(id, buf); await store.blobPut(id, m.type || 'image/jpeg', buf); }
      else continue; // id fora do padrão: fica como está (não é servido por /media)
      delete m.data; m.bytes = buf.length; n++;
    }
    if (n) { console.log(`[store] ${n} imagem(ns) movida(s) para fora do estado`); save(); await store.flush(); }
  })().finally(() => { migrando = null; });
  return migrando;
}

// Gravação no Postgres: no máximo UMA em andamento. Se houver novas mudanças enquanto grava, regrava uma vez ao final
// com o estado mais recente. (Antes cada gravação ficava na fila com uma cópia de ~11 MB do estado: com o banco lento
// as cópias se acumulavam e o servidor estourava a memória.)
let inflight = false;
let dirty = false;
async function saveNow() {
  if (pool) {
    dirty = true;
    if (inflight) return writing;
    inflight = true;
    writing = (async () => {
      try {
        while (dirty) {
          dirty = false;
          try {
            await pool.query(
              `insert into app_state (key, value, updated_at) values ('state', $1::jsonb, now())
               on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(state)]);
          } catch (e) { console.error('[store] falha ao salvar no Postgres:', e.message); }
        }
      } finally { inflight = false; }
    })();
    return writing;
  }
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(state, null, 2));
  } catch (e) {
    console.error('[store] falha ao salvar:', e.message);
  }
}

let pendingSave = false;
function save() {
  if (!pool) return saveNow();
  pendingSave = true;
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; pendingSave = false; saveNow(); }, 1500); // agrupa gravações seguidas
}

export const store = {
  // Chamar uma vez antes de subir o servidor.
  async init() {
    if (!config.databaseUrl) { load(); return 'arquivo'; }
    const local = /localhost|127\.0\.0\.1/.test(config.databaseUrl);
    pool = new pg.Pool({ connectionString: config.databaseUrl, max: 3, ssl: local ? false : { rejectUnauthorized: false } });
    // Conexão ociosa derrubada pelo banco (reinício, pausa, manutenção) emite 'error' no pool; sem este handler o Node encerra o processo.
    pool.on('error', (e) => console.error('[store] conexão ociosa com o Postgres encerrada:', e.message));
    // Banco pausado/reiniciando (ex.: Supabase gratuito pausa por inatividade): tenta de novo por ~3 min antes de desistir.
    // Não cai para arquivo local de propósito: o painel apareceria vazio e as gravações seguintes não iriam para o banco.
    let r;
    for (let tentativa = 1; ; tentativa++) {
      try {
        await pool.query('create table if not exists app_state (key text primary key, value jsonb not null, updated_at timestamptz default now())');
        await pool.query('create table if not exists media_blob (id text primary key, type text not null, bytes integer not null, data bytea not null, created_at timestamptz default now())');
        r = await pool.query("select value from app_state where key = 'state'");
        break;
      } catch (e) {
        if (tentativa >= 18) throw e;
        console.error(`[store] banco indisponível (${e.message}); nova tentativa ${tentativa}/18 em 10s`);
        await new Promise((ok) => setTimeout(ok, 10_000));
      }
    }
    state = normalize(r.rows[0]?.value || {});
    await migrarMidias();
    return 'postgres';
  },
  // Grava agora o que estiver pendente. As rotas que alteram dados chamam antes de responder (ver server.js):
  // assim "salvo" na resposta quer dizer salvo no banco, mesmo que o processo caia logo depois.
  async flush() {
    if (!pool) return;
    clearTimeout(timer); timer = null;
    if (pendingSave) { pendingSave = false; await saveNow(); }
    await writing;
  },
  pendente: () => !!(pool && (pendingSave || inflight)),
  // Saúde do armazenamento: latência de uma consulta trivial (Postgres) ou acesso à pasta de dados (arquivo).
  async ping() {
    const t0 = Date.now();
    try {
      if (pool) await pool.query('select 1');
      else { fs.mkdirSync(config.dataDir, { recursive: true }); fs.accessSync(config.dataDir, fs.constants.W_OK); }
      return { ok: true, ms: Date.now() - t0, modo: pool ? 'postgres' : 'arquivo', conexoes: pool ? { total: pool.totalCount, ociosas: pool.idleCount, esperando: pool.waitingCount, max: 3 } : null };
    } catch (e) { return { ok: false, ms: Date.now() - t0, modo: pool ? 'postgres' : 'arquivo', erro: String(e.message).slice(0, 200) }; }
  },
  mode: () => (pool ? 'postgres' : 'arquivo'),

  actions: () => load().actions,
  audit: () => load().audit,
  addAction(a) { load().actions.unshift(a); save(); return a; },
  getAction: (id) => load().actions.find((a) => a.id === id),
  updateAction(id, patch) {
    const a = load().actions.find((x) => x.id === id);
    if (a) { Object.assign(a, patch); save(); }
    return a;
  },
  log(entry) {
    const s = load();
    s.audit.unshift({ at: new Date().toISOString(), ...entry });
    s.audit = s.audit.slice(0, 1000);
    save();
  },

  // --- usuários e convites ---
  users: () => load().users,
  invites: () => load().invites,
  addUser(u) { load().users.push(u); save(); return u; },
  updateUser(email, patch) {
    const u = load().users.find((x) => x.email === email);
    if (u) { Object.assign(u, patch); save(); }
    return u;
  },
  removeUser(email) { const s = load(); s.users = s.users.filter((u) => u.email !== email); save(); },
  addInvite(i) { load().invites.unshift(i); save(); return i; },
  updateInvite(id, patch) {
    const i = load().invites.find((x) => x.id === id);
    if (i) { Object.assign(i, patch); save(); }
    return i;
  },

  // --- conteúdo (Hugo → Luiz → aprovação → Mariana) e marca ---
  content: () => load().content,
  getContent: (id) => load().content.find((c) => c.id === id),
  addContent(c) { load().content.unshift(c); save(); return c; },
  updateContent(id, patch) {
    const c = load().content.find((x) => x.id === id);
    if (c) { Object.assign(c, patch); save(); }
    return c;
  },
  removeContent(ids) { const s = load(); const set = new Set(ids); s.content = s.content.filter((c) => !set.has(c.id)); save(); return set.size; },
  saveContent() { save(); },
  // Coleções genéricas (segundo cérebro, empresas do SaaS, consumo de IA). Quem altera chama touch() para gravar.
  bag: (k) => load()[k],
  touch() { save(); },
  settings: () => ({ meta_semanal: 3, ...load().settings }),
  setSettings(p) { Object.assign(load().settings, p); save(); return this.settings(); },
  seeded: () => load().seeded,
  markSeeded(id) { load().seeded.push(id); save(); },
  pedidos: () => load().pedidos,
  addPedido(x) { load().pedidos.unshift(x); load().pedidos = load().pedidos.slice(0, 200); save(); return x; },
  updatePedido(id, patch) { const x = load().pedidos.find((p) => p.id === id); if (x) { Object.assign(x, patch); save(); } return x; },
  // Metadados da imagem ({ type, at, temp, bytes }); os bytes vêm de mediaData().
  media: (id) => load().media[id],
  // Guarda uma imagem. Aceita m.buf (Buffer) ou m.data (base64). Os bytes vão para a cópia local na hora
  // e para o banco antes de a promessa resolver: quem devolve o link ao usuário deve aguardar.
  async setMedia(id, m) {
    const { data, buf: b, ...meta } = m;
    const buf = b || Buffer.from(String(data || ''), 'base64');
    gravarCacheMidia(id, buf);
    load().media[id] = { ...meta, bytes: buf.length };
    save();
    if (ID_BLOB.test(id)) await store.blobPut(id, meta.type || 'image/jpeg', buf);
  },
  // Bytes da imagem: cópia local; sem ela (ex.: depois de um deploy), busca no banco e refaz a cópia.
  async mediaData(id) {
    const m = load().media[id];
    if (!m) return null;
    try { return fs.readFileSync(cacheMidia(id)); } catch {}
    if (typeof m.data === 'string') return Buffer.from(m.data, 'base64'); // ainda não migrada
    const b = await store.blobGet(id);
    if (!b) return null;
    gravarCacheMidia(id, b.data);
    return b.data;
  },
  // Caminho da cópia local da imagem (para servir com sendFile).
  async mediaFile(id) {
    try { fs.accessSync(cacheMidia(id)); return cacheMidia(id); } catch {}
    return (await store.mediaData(id)) ? cacheMidia(id) : null;
  },
  delMedia(id) {
    const md = load().media; if (!(id in md)) return false;
    delete md[id]; save(); apagarCacheMidia(id);
    store.blobDel(id).catch((e) => console.error('[store] apagar imagem:', e.message));
    return true;
  },
  // Arquivos grandes (vídeos das pautas): ficam FORA do estado JSON. No Postgres, tabela própria (media_blob); sem banco, em DATA_DIR/blobs.
  async blobPut(id, type, buf) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('id inválido');
    if (pool) { await pool.query('insert into media_blob (id, type, bytes, data) values ($1, $2, $3, $4) on conflict (id) do update set type = excluded.type, bytes = excluded.bytes, data = excluded.data', [id, type, buf.length, buf]); return; }
    const dir = path.join(config.dataDir, 'blobs'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, id), buf); fs.writeFileSync(path.join(dir, `${id}.type`), type);
  },
  // Grava um arquivo grande em partes, sem carregar tudo na memória de uma vez (vídeos de até 60 MB).
  async blobPutFile(id, type, arquivo, parte = 4 * 1024 * 1024) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('id inválido');
    if (!pool) { const dir = path.join(config.dataDir, 'blobs'); fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(arquivo, path.join(dir, id)); fs.writeFileSync(path.join(dir, `${id}.type`), type); return; }
    const total = fs.statSync(arquivo).size;
    const fd = fs.openSync(arquivo, 'r');
    try {
      await pool.query("insert into media_blob (id, type, bytes, data) values ($1, $2, $3, ''::bytea) on conflict (id) do update set type = excluded.type, bytes = excluded.bytes, data = ''::bytea", [id, type, total]);
      const buf = Buffer.alloc(Math.min(parte, Math.max(total, 1)));
      for (let pos = 0; pos < total;) {
        const n = fs.readSync(fd, buf, 0, buf.length, pos);
        await pool.query('update media_blob set data = data || $2 where id = $1', [id, n === buf.length ? buf : buf.subarray(0, n)]);
        pos += n;
      }
    } catch (e) { await pool.query('delete from media_blob where id = $1', [id]).catch(() => {}); throw e; }
    finally { fs.closeSync(fd); }
  },
  // Copia um blob para um arquivo em partes (o bytea inteiro de um vídeo viraria uma string hex do dobro do tamanho).
  async blobToFile(id, destino, parte = 4 * 1024 * 1024) {
    if (!/^[a-f0-9]{32}$/.test(String(id || ''))) return false;
    if (!pool) { try { fs.copyFileSync(path.join(config.dataDir, 'blobs', id), destino); return true; } catch { return false; } }
    const r = await pool.query('select octet_length(data) as n from media_blob where id = $1', [id]);
    if (!r.rows[0]) return false;
    const total = Number(r.rows[0].n); const tmp = `${destino}.${process.pid}.part`;
    const fd = fs.openSync(tmp, 'w');
    try {
      for (let pos = 0; pos < total; pos += parte) {
        const c = await pool.query('select substring(data from $2 for $3) as d from media_blob where id = $1', [id, pos + 1, parte]);
        fs.writeSync(fd, c.rows[0].d);
      }
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, destino);
    return true;
  },
  async blobGet(id) {
    if (!/^[a-f0-9]{32}$/.test(String(id || ''))) return null;
    if (pool) { const r = await pool.query('select type, data from media_blob where id = $1', [id]); return r.rows[0] ? { type: r.rows[0].type, data: r.rows[0].data } : null; }
    const dir = path.join(config.dataDir, 'blobs');
    try { return { type: fs.readFileSync(path.join(dir, `${id}.type`), 'utf8'), data: fs.readFileSync(path.join(dir, id)) }; } catch { return null; }
  },
  async blobDel(id) {
    if (!/^[a-f0-9]{32}$/.test(String(id || ''))) return false;
    if (pool) return (await pool.query('delete from media_blob where id = $1', [id])).rowCount > 0;
    const dir = path.join(config.dataDir, 'blobs'); let ok = false;
    for (const f of [id, `${id}.type`]) { try { fs.unlinkSync(path.join(dir, f)); ok = true; } catch {} }
    return ok;
  },
  // Apaga imagens temporárias (criativos de campanha enviados e nunca usados) mais velhas que maxMs.
  limparMediaTemp(maxMs) { const md = load().media; let n = 0; for (const [id, m] of Object.entries(md)) if (m?.temp && Date.now() - new Date(m.at).getTime() > maxMs && store.delMedia(id)) n++; return n; },
  // Kit da marca: o que foi salvo no painel; se estiver vazio, usa o kit padrão do repositório (src/brandDefault.json).
  clientes: () => load().clientes,
  cliente: (idOuNome) => {
    const k = String(idOuNome || '').trim().toLowerCase();
    if (!k) return load().clientes.find((c) => c.padrao) || load().clientes[0];
    const slug = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    // id exato primeiro: com vários projetos, dois clientes podem ter o mesmo nome (o id é sempre único)
    return load().clientes.find((c) => c.id === k) || load().clientes.find((c) => slug(c.nome) === slug(k) || slug(c.id) === slug(k));
  },
  addCliente(c) { load().clientes.push(c); save(); return c; },
  saveClientes() { save(); },
  vendas() { return load().vendas; },
  saveVendas() { save(); },
  integ(k) { return load().integracoes[k] || null; },
  setInteg(k, v) { const i = load().integracoes; if (v) i[k] = v; else delete i[k]; save(); },
  // Kit de marca do cliente (sem argumento = cliente padrão).
  brand: (idOuNome) => (store.cliente(idOuNome)?.marca) || {},
  setBrand(b, idOuNome) { const c = store.cliente(idOuNome); if (c) { c.marca = b; save(); } return b; },
};
