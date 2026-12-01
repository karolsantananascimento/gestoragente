// Testa as chaves de acesso por cliente: só admin, criptografadas em disco, nunca devolvidas ao navegador, e usadas pelas integrações.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3223;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/chaves-test';
fs.rmSync(DIR, { recursive: true, force: true });

const srv = spawn('node', ['src/server.js'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: 'knasck@gmail.com', CHAVES_SECRET: 'segredo-de-teste', CHAVES_VALIDAR: 'false', META_ACCESS_TOKEN: 'TOKEN-GLOBAL-RENDER' },
  stdio: 'ignore',
});
const done = (code) => { srv.kill(); fs.rmSync(DIR, { recursive: true, force: true }); process.exit(code); };

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const SEGREDO = 'EAAB-token-secreto-do-cliente-9876';

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  let r = await call('/api/login', { method: 'POST', body: { email: 'knasck@gmail.com', password: 'senha-do-admin-1' } });
  const admin = r.data.token;
  r = await call('/api/clients', { method: 'POST', token: admin, body: { nome: 'Cliente Chave', meta_semanal: 2 } });
  const id = r.data.id;
  ok(!!id, 'cria um cliente para o teste');

  r = await call(`/api/clients/${id}/chaves`, { token: admin });
  ok(r.status === 200 && r.data.campos.every((c) => !c.definida), 'cliente novo começa sem chaves próprias');

  r = await call(`/api/clients/${id}/chaves`, { method: 'PUT', token: admin, body: { definir: { meta_token: SEGREDO, meta_ad_account_id: '123456789' } } });
  const tk = r.data.campos?.find((c) => c.id === 'meta_token'); const ac = r.data.campos?.find((c) => c.id === 'meta_ad_account_id');
  ok(r.status === 200 && tk.definida && tk.final === '••••9876' && !JSON.stringify(r.data).includes(SEGREDO), 'salva o token e devolve só os 4 últimos caracteres');
  ok(ac.valor === 'act_123456789', 'conta de anúncios é normalizada para act_…');

  r = await call(`/api/clients/${id}/chaves`, { method: 'PUT', token: admin, body: { definir: { meta_ad_account_id: 'abc' } } });
  ok(r.status === 400, 'conta de anúncios inválida é recusada');

  r = await call(`/api/clients/${id}`, { token: admin });
  ok(!JSON.stringify(r.data).includes(SEGREDO) && !('chaves' in r.data), 'dados do cliente não expõem as chaves');
  r = await call('/api/clients', { token: admin });
  ok(!JSON.stringify(r.data).includes(SEGREDO), 'lista de clientes não expõe as chaves');

  const disco = fs.readdirSync(DIR).map((f) => { try { return fs.readFileSync(`${DIR}/${f}`, 'utf8'); } catch { return ''; } }).join('');
  ok(disco.length > 0 && !disco.includes(SEGREDO), 'o token fica criptografado no armazenamento');

  // colaboradora não vê nem altera chaves
  r = await call('/api/invites', { method: 'POST', token: admin, body: { email: 'colega@x.com', role: 'member' } });
  const inv = new URL(r.data.link).searchParams.get('invite');
  r = await call('/api/accept-invite', { method: 'POST', body: { token: inv, password: 'senha-da-colega-1' } });
  const member = r.data.token;
  r = await call(`/api/clients/${id}/chaves`, { token: member });
  ok(r.status === 403, 'colaboradora não vê as chaves');
  r = await call(`/api/clients/${id}/chaves`, { method: 'PUT', token: member, body: { definir: { meta_token: 'x' } } });
  ok(r.status === 403, 'colaboradora não altera as chaves');
  r = await call(`/api/clients/${id}/chaves`);
  ok(r.status === 401, 'sem login é recusado');

  r = await call(`/api/clients/${id}/chaves`, { method: 'PUT', token: admin, body: { remover: ['meta_token'] } });
  ok(r.data.campos.find((c) => c.id === 'meta_token').definida === false, 'remover volta a usar a chave do Render');

  // Página do cliente: escolher grava página + Instagram; salvar a marca depois mantém o nome; colaboradora não troca.
  r = await call(`/api/clients/${id}/pagina`, { method: 'PUT', token: admin, body: { fb_page_id: '111222333', fb_page_nome: 'Página Teste', ig_user_id: '444555666', ig_usuario: 'perfil.teste' } });
  ok(r.status === 200 && r.data.contas.fb_page_id === '111222333' && r.data.contas.ig_usuario === 'perfil.teste', 'escolher a página grava Facebook e Instagram do cliente');
  r = await call(`/api/clients/${id}`, { method: 'PUT', token: admin, body: { contas: { fb_page_id: '111222333', ig_user_id: '444555666' }, marca: { tom_de_voz: 'direto' } } });
  ok(r.data.contas.fb_page_nome === 'Página Teste' && r.data.contas.ig_usuario === 'perfil.teste', 'salvar a marca mantém o nome da página escolhida');
  r = await call(`/api/clients/${id}/pagina`, { method: 'PUT', token: member, body: { fb_page_id: '999' } });
  ok(r.status === 403, 'colaboradora não troca a página do cliente');
  r = await call(`/api/clients/${id}/pagina`, { method: 'PUT', token: admin, body: { fb_page_id: '' } });
  ok(r.data.contas.fb_page_id === '' && r.data.contas.ig_user_id === '', 'tirar a página limpa Facebook e Instagram');
} catch (e) {
  console.error('ERRO NO TESTE:', e);
  fails++;
}

// Integrações: a chave do cliente tem prioridade; sem ela, a do Render. Os outros clientes não herdam a chave de um cliente.
try {
  process.env.CHAVES_SECRET = 'segredo-unitario'; process.env.META_ACCESS_TOKEN = 'TOKEN-GLOBAL-RENDER'; process.env.DATA_DIR = DIR + '-unit';
  fs.rmSync(DIR + '-unit', { recursive: true, force: true });
  const { store } = await import('../src/store.js');
  await store.init?.();
  const { salvarChaves, chaveDe, comCliente, clienteAtual } = await import('../src/chaves.js');
  const { contasDe } = await import('../src/platforms/social.js');
  const a = store.addCliente({ id: 'alfa', nome: 'Alfa', meta_semanal: 2, padrao: false, contas: {}, marca: { nome: 'Alfa' } });
  store.addCliente({ id: 'beta', nome: 'Beta', meta_semanal: 2, padrao: false, contas: {}, marca: { nome: 'Beta' } });
  salvarChaves(a.id, { definir: { meta_token: 'TOKEN-ALFA', linkedin_token: 'LI-ALFA' } }, 'teste');
  ok(contasDe('alfa').metaToken === 'TOKEN-ALFA', 'publicação da Alfa usa o token da Alfa');
  ok(contasDe('beta').metaToken === 'TOKEN-GLOBAL-RENDER', 'Beta, sem chave própria, usa o token do Render');
  ok(comCliente('alfa', () => clienteAtual()) === 'alfa' && clienteAtual() === '', 'contexto de cliente vale só dentro da chamada');
  ok(chaveDe('beta', 'linkedin_token') === '', 'um cliente não enxerga a chave do outro');
  salvarChaves(a.id, { definir: { meta_page_token: '"Bearer EAA-com-aspas"' } }, 'teste');
  ok(chaveDe('alfa', 'meta_page_token') === 'EAA-com-aspas', 'aspas e "Bearer " coladas junto são removidas');
  fs.rmSync(DIR + '-unit', { recursive: true, force: true });
} catch (e) {
  console.error('ERRO NO TESTE (unitário):', e);
  fails++;
}
console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram');
done(fails ? 1 : 0);
