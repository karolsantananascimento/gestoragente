// Assinaturas por pack: a administradora cria o assinante e convida o cliente; o cliente entra, só enxerga a própria
// área, faz pedidos dentro do saldo do pack, aprova as próprias peças e vê a assinatura. Pagamento, atraso e suspensão.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3240;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/assinaturas-test';
const ADMIN = 'admin@teste.local';
fs.rmSync(DIR, { recursive: true, force: true });

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe', PUBLIC_URL: BASE };
for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'RENDER_EXTERNAL_URL', 'DATABASE_URL', 'RESEND_API_KEY']) delete env[k];
const srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' });
const done = (code) => { srv.kill(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };
const call = async (p, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dias = (n) => { const d = new Date(hoje + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  const admin = (await call('/api/login', { method: 'POST', body: { email: ADMIN, password: 'senha-do-admin-1' } })).data.token;
  ok(!!admin, 'admin entra');

  // 1) Catálogo de packs
  let r = await call('/api/assinaturas', { token: admin });
  const ids = r.data.packs?.map((p) => p.id) || [];
  ok(r.status === 200 && ['conteudo', 'trafego', 'vendas', 'pack360'].every((x) => ids.includes(x)), 'packs Conteúdo, Tráfego, Vendas e Pack 360 no catálogo');
  ok(r.data.packs.find((p) => p.id === 'pack360').preco_brl === 1350, 'Pack 360 custa R$ 1.350');
  r = await call('/api/packs/conteudo', { method: 'PUT', token: admin, body: { posts_mes: 2, videos_mes: 1 } });
  ok(r.status === 200 && r.data.pack.posts_mes === 2 && r.data.pack.preco_brl === 550, 'administradora ajusta o limite do pack (2 peças/mês para o teste)');
  ok((await call('/api/packs/conteudo', { method: 'PUT', token: admin, body: { posts_mes: 1, videos_mes: 3 } })).status === 400, 'vídeos por mês não passam do total de peças');

  // 2) Novo assinante: cria o cliente, a assinatura e o convite de acesso
  r = await call('/api/assinaturas', { method: 'POST', token: admin, body: { novo_cliente: 'Academia Alfa', pack: 'conteudo', dias_teste: 7, email: 'dona@alfa.test' } });
  const a1 = r.data.assinatura; const conv = r.data.convite;
  ok(r.status === 200 && a1?.cliente_id === 'academia-alfa' && a1.status === 'teste' && a1.valor_brl === 550, 'assinante novo: cliente criado, pack Conteúdo, 7 dias de teste, valor do pack');
  ok(a1.situacao.codigo === 'teste' && a1.fim_teste === dias(7), 'situação "em teste" até o 7º dia');
  ok(!!conv?.link && conv.link.includes('/?invite='), 'convite de acesso gerado com link');
  ok((await call('/api/assinaturas', { method: 'POST', token: admin, body: { cliente_id: 'academia-alfa', pack: 'vendas' } })).status === 400, 'não cria segunda assinatura para o mesmo cliente');
  const cliBeta = (await call('/api/clients', { method: 'POST', token: admin, body: { nome: 'Loja Beta', meta_semanal: 2 } })).data;
  r = await call('/api/assinaturas', { method: 'POST', token: admin, body: { cliente_id: cliBeta.id, pack: 'pack360', vencimento: dias(10) } });
  const a2 = r.data.assinatura;
  ok(r.status === 200 && a2.status === 'ativa' && a2.situacao.codigo === 'em_dia' && a2.pack.modulos.length === 3, 'cliente existente no Pack 360, ativo e em dia');

  // 3) Cliente aceita o convite e entra
  const token = new URL(conv.link).searchParams.get('invite');
  ok((await call('/api/invite-info?token=' + token)).data.cliente === 'Academia Alfa', 'convite mostra o nome do cliente');
  r = await call('/api/accept-invite', { method: 'POST', body: { token, password: 'senha-da-alfa-1' } });
  const cli = r.data.token;
  ok(r.status === 200 && r.data.user.role === 'cliente', 'cliente cria a senha e entra com papel "cliente"');
  r = await call('/api/me', { token: cli });
  ok(r.data.cliente_id === 'academia-alfa' && r.data.cliente === 'Academia Alfa', '/api/me diz de qual cliente é o acesso');

  // 4) Isolamento: só a própria área
  r = await call('/api/clients', { token: cli });
  ok(r.data.clientes.length === 1 && r.data.clientes[0].id === 'academia-alfa', 'lista de clientes mostra só o dele');
  ok((await call('/api/clients/' + cliBeta.id, { token: cli })).status === 404, 'não abre outro cliente');
  r = await call('/api/brand?cliente=' + cliBeta.id, { token: cli });
  ok(r.status === 200 && r.data.nome === 'Academia Alfa', 'pedir a marca de outro cliente devolve a dele mesmo');
  for (const [m, p] of [['GET', '/api/assinaturas'], ['GET', '/api/users'], ['GET', '/api/audit'], ['POST', '/api/chat'], ['GET', '/api/pending'], ['POST', '/api/clients'], ['GET', '/api/prontidao'], ['POST', '/api/team/run']]) {
    ok((await call(p, { method: m, token: cli, body: m === 'POST' ? { message: 'oi', nome: 'x' } : undefined })).status === 403, `cliente barrado em ${m} ${p}`);
  }
  ok((await call('/api/vendas', { token: cli })).status === 403, 'pack Conteúdo não abre o módulo de vendas');

  // 5) Marca: o cliente cuida da própria
  r = await call('/api/brand?cliente=' + cliBeta.id, { method: 'PUT', token: cli, body: { identidade: 'Academia de bairro', tom_de_voz: 'Próximo', estilo_visual: 'Laranja e preto', estilo_comunicacao: 'Direto' } });
  ok(r.status === 200 && r.data.identidade === 'Academia de bairro', 'cliente edita a própria marca');
  ok(!(await call('/api/brand?cliente=' + cliBeta.id, { token: admin })).data.identidade, 'a marca do outro cliente não muda');

  // 6) Pedidos dentro do saldo do pack (2 peças, 1 vídeo)
  r = await call('/api/requests', { method: 'POST', token: cli, body: { cliente: cliBeta.id, texto: 'Post sobre a aula experimental grátis de sábado', formato_midia: 'ig_feed' } });
  ok(r.status === 200 && r.data.pedido.cliente_id === 'academia-alfa', 'pedido entra sempre no cliente do login');
  r = await call('/api/requests', { method: 'POST', token: cli, body: { texto: 'Reels mostrando a aula de muay thai', formato_midia: 'reels' } });
  ok(r.status === 200, 'segundo pedido (vídeo) dentro do saldo');
  r = await call('/api/requests', { method: 'POST', token: cli, body: { texto: 'Mais um post sobre os horários da academia', formato_midia: 'ig_feed' } });
  ok(r.status === 403 && /2 peças do mês/.test(r.data.error), 'terceiro pedido barrado: saldo do mês acabou');
  r = await call(`/api/conta`, { token: cli });
  ok(r.data.assinatura.uso.pecas === 2 && r.data.assinatura.uso.videos === 1 && r.data.assinatura.limites.posts_mes === 2, 'Minha conta mostra o saldo usado (2 de 2, 1 vídeo)');
  ok(!r.data.assinatura.historico && !r.data.assinatura.obs, 'cliente não vê observações internas nem histórico da agência');
  r = await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { limites: { posts_mes: 5 } } });
  ok(r.status === 200 && r.data.assinatura.limites.posts_mes === 5 && r.data.assinatura.limites.proprios, 'administradora dá limite próprio a um assinante');
  ok((await call('/api/requests', { method: 'POST', token: cli, body: { texto: 'Post com os horários da academia', formato_midia: 'ig_feed' } })).status === 200, 'com o limite maior, o pedido entra');
  const ped = (await call('/api/requests', { token: cli })).data.pedidos;
  ok(ped.length === 3 && ped.every((p) => p.cliente_id === 'academia-alfa'), 'cliente vê só os pedidos dele');

  // 7) Aprovação: só das próprias peças
  const item = (await call('/api/content', { method: 'POST', token: admin, body: { cliente: 'academia-alfa', titulo: 'Aula grátis', legenda: 'Venha treinar', briefing_arte: 'Foto do tatame', canais: ['instagram'], formato_midia: 'ig_feed', data_publicacao: '2027-03-10T18:00' } })).data.item;
  const itemBeta = (await call('/api/content', { method: 'POST', token: admin, body: { cliente: cliBeta.id, titulo: 'Promo Beta', legenda: 'Oferta', briefing_arte: 'Vitrine', canais: ['instagram'], formato_midia: 'ig_feed', data_publicacao: '2027-03-10T18:00' } })).data.item;
  await call(`/api/content/${item.id}/art`, { method: 'POST', token: admin, body: { arte_url: 'https://exemplo.com/arte.jpg' } });
  r = await call('/api/content', { token: cli });
  ok(r.data.items.length >= 1 && r.data.items.every((i) => i.cliente_id === 'academia-alfa'), 'quadro de conteúdo só com as peças dele');
  ok((await call(`/api/content/${itemBeta.id}/changes`, { method: 'POST', token: cli, body: { nota: 'muda' } })).status === 404, 'não pede ajuste em peça de outro cliente');
  ok((await call(`/api/content/${itemBeta.id}/approve`, { method: 'POST', token: cli, body: {} })).status === 404, 'não aprova peça de outro cliente');
  r = await call(`/api/content/${item.id}/approve`, { method: 'POST', token: cli, body: { modo: 'agendar' } });
  ok(r.status === 200 && ['aprovado', 'agendado'].includes(r.data.item?.status), 'cliente aprova a própria peça');
  ok((await call(`/api/content/${item.id}`, { method: 'DELETE', token: cli })).status === 403, 'cliente não apaga peças');

  // 8) Pagamento, atraso e suspensão
  r = await call(`/api/assinaturas/${a1.id}/pagamentos`, { method: 'POST', token: admin, body: { forma: 'Pix' } });
  ok(r.status === 200 && r.data.assinatura.status === 'ativa' && r.data.assinatura.pagamentos[0].valor === 550, 'pagamento registrado: teste vira assinatura ativa');
  ok(r.data.assinatura.proximo_vencimento > dias(7), 'próximo vencimento vai para depois do fim do teste');
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { proximo_vencimento: dias(-3) } });
  r = await call('/api/conta', { token: cli });
  ok(r.data.situacao.codigo === 'atrasada' && !r.data.situacao.bloqueia, 'vencido há 3 dias: atrasada, ainda funciona com aviso');
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { proximo_vencimento: dias(-10) } });
  r = await call('/api/requests', { method: 'POST', token: cli, body: { texto: 'Post de teste depois do atraso', formato_midia: 'ig_feed' } });
  ok(r.status === 403 && /vencido há 10 dias/.test(r.data.error), 'vencido há 10 dias: suspensa, pedido barrado');
  ok((await call('/api/conta', { token: cli })).status === 200, 'mesmo suspenso, o cliente entra e vê a conta');
  r = await call(`/api/assinaturas/${a1.id}/pagamentos`, { method: 'POST', token: admin, body: { valor: 550 } });
  ok(r.data.assinatura.situacao.codigo === 'em_dia' || r.data.assinatura.situacao.codigo === 'atrasada', 'pagamento empurra o vencimento');
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { status: 'pausada' } });
  ok((await call('/api/requests', { method: 'POST', token: cli, body: { texto: 'Post com a assinatura pausada', formato_midia: 'ig_feed' } })).status === 403, 'assinatura pausada barra pedidos');

  // 9) Acessos do pack e painel de assinantes
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { status: 'ativa', proximo_vencimento: dias(20) } });
  r = await call(`/api/assinaturas/${a1.id}/convites`, { method: 'POST', token: admin, body: { email: 'socio@alfa.test' } });
  ok(r.status === 200 && r.data.assinatura.convites.length === 1, 'segundo acesso convidado (pack permite 2)');
  r = await call(`/api/assinaturas/${a1.id}/convites`, { method: 'POST', token: admin, body: { email: 'terceiro@alfa.test' } });
  ok(r.status === 400 && /permite 2/.test(r.data.error), 'terceiro acesso barrado pelo limite do pack');
  r = await call(`/api/assinaturas/${a1.id}/usuarios/${encodeURIComponent('socio@alfa.test')}`, { method: 'DELETE', token: admin });
  ok(r.status === 200 && r.data.assinatura.convites.length === 0, 'administradora cancela o convite pendente');
  r = await call(`/api/assinaturas/${a1.id}/usuarios/${encodeURIComponent('dona@alfa.test')}`, { method: 'DELETE', token: admin });
  ok(r.status === 200 && r.data.assinatura.usuarios.length === 0, 'administradora remove o acesso do cliente');
  ok((await call('/api/me', { token: cli })).status === 401, 'acesso removido deixa de entrar na hora');
  r = await call(`/api/assinaturas/${a2.id}`, { method: 'PATCH', token: admin, body: { pack: 'conteudo' } });
  ok(r.data.assinatura.pack.id === 'conteudo' && r.data.assinatura.valor_brl === 550, 'troca de pack atualiza o valor para o do pack novo');
  r = await call('/api/assinaturas', { token: admin });
  ok(r.data.resumo.ativas === 2 && r.data.resumo.mrr === 1100, 'painel: 2 assinaturas ativas, MRR de R$ 1.100');
  ok(r.data.assinaturas.find((x) => x.id === a1.id).historico.length >= 3, 'histórico registra as mudanças');
  ok(!r.data.clientes_sem_assinatura.some((c) => c.id === 'academia-alfa'), 'lista de clientes sem assinatura não repete assinantes');
  await call(`/api/assinaturas/${a2.id}`, { method: 'PATCH', token: admin, body: { status: 'cancelada' } });
  r = await call('/api/assinaturas', { token: admin });
  ok(r.data.resumo.canceladas === 1 && r.data.resumo.mrr === 550 && r.data.clientes_sem_assinatura.some((c) => c.id === cliBeta.id), 'cancelar tira do MRR e o cliente volta a poder assinar');

  // 10) Convite de cliente só pela assinatura; colaboradores seguem como antes
  ok((await call('/api/invites', { method: 'POST', token: admin, body: { email: 'x@y.test', role: 'cliente' } })).status === 400, 'convite de cliente sem cliente definido é recusado');
  ok((await call('/portal')).status === 200, 'portal do cliente responde em /portal');
} catch (e) { console.error(e); fails++; }

console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
done(fails ? 1 : 0);
