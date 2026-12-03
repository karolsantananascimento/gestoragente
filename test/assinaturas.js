// Projetos e assinaturas (SaaS): o Disco é o projeto principal com todos os clientes; a administração geral cria projetos
// e assinantes. Cada assinante entra no painel do próprio projeto, só enxerga os próprios clientes, cria clientes até o
// número de contas do pack, faz pedidos dentro do saldo do mês e nunca alcança nada do Disco nem de outro projeto.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3240;
const BASE = `http://localhost:${PORT}`;
const DIR = './data/assinaturas-test';
const ADMIN = 'admin@teste.local';
fs.rmSync(DIR, { recursive: true, force: true });

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALHA'} ${msg}`); if (!cond) fails++; };
const env = { ...process.env, PORT: String(PORT), DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'senha-do-admin-1', MCP_TOKEN: 'tok', ADMIN_EMAIL: ADMIN, SUPER_ADMINS: 'socio@teste.local, Socia@Teste.local', AUTO_TEAM_DAILY: 'false', SECRETS_DIR: './nao-existe', PUBLIC_URL: BASE };
for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'META_ACCESS_TOKEN', 'META_AD_ACCOUNT_ID', 'RENDER_EXTERNAL_URL', 'DATABASE_URL', 'RESEND_API_KEY', 'SAAS_NOME']) delete env[k];
const srv = spawn('node', ['src/server.js'], { env, stdio: 'ignore' });
const done = (code) => { srv.kill(); fs.rmSync(DIR, { recursive: true, force: true }); process.exitCode = code; setTimeout(() => process.exit(code), 200).unref(); };
const call = async (p, { method = 'GET', body, token, projeto } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(projeto ? { 'x-projeto': projeto } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dias = (n) => { const d = new Date(hoje + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const aceitar = async (link, senha = 'senha-cliente-1') => (await call('/api/accept-invite', { method: 'POST', body: { token: new URL(link).searchParams.get('invite'), password: senha } })).data.token;
const MARCA = { identidade: 'Academia de bairro', tom_de_voz: 'Animado', estilo_visual: 'Fotos reais', estilo_comunicacao: 'Frases curtas' };

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  const admin = (await call('/api/login', { method: 'POST', body: { email: ADMIN, password: 'senha-do-admin-1' } })).data.token;
  ok(!!admin, 'admin entra');

  // 1) Disco: projeto principal com todos os clientes que já existiam
  let r = await call('/api/me', { token: admin });
  ok(r.data.super === true && r.data.projeto?.nome === 'Disco' && r.data.projeto.principal, 'administradora é a administração geral e está no projeto Disco');
  ok(r.data.projetos?.some((p) => p.nome === 'Disco'), 'lista de projetos traz o Disco');
  const discoClientes = (await call('/api/clients', { token: admin })).data.clientes || [];
  ok(discoClientes.some((c) => c.id === 'disco'), 'clientes que já existiam continuam no Disco');

  // 2) Catálogo de packs, com os packs de agência (5, 7 e 15 contas) sem preço e fora de venda
  r = await call('/api/assinaturas', { token: admin });
  const pk = Object.fromEntries((r.data.packs || []).map((p) => [p.id, p]));
  ok(['conteudo', 'trafego', 'vendas', 'pack360'].every((x) => pk[x]?.contas === 1), 'packs simples: 1 conta');
  ok(pk.agencia5?.contas === 5 && pk.agencia7?.contas === 7 && pk.agencia15?.contas === 15 && pk.agencia5.ativo === false, 'packs de agência com 5, 7 e 15 contas, fora de venda até ter preço');
  r = await call('/api/packs/conteudo', { method: 'PUT', token: admin, body: { posts_mes: 2, videos_mes: 1 } });
  ok(r.status === 200 && r.data.pack.posts_mes === 2, 'administradora ajusta o limite do pack (2 peças/mês para o teste)');
  r = await call('/api/packs/agencia5', { method: 'PUT', token: admin, body: { preco_brl: 2200, ativo: true, contas: 3 } });
  ok(r.status === 200 && r.data.pack.preco_brl === 2200 && r.data.pack.contas === 3, 'administradora define preço e contas do pack de agência (3 contas no teste)');

  // 3) Projeto interno (sem assinatura) criado pela administração geral
  r = await call('/api/projetos', { method: 'POST', token: admin, body: { nome: 'Loja Beta' } });
  const beta = r.data.projeto?.id;
  ok(r.status === 200 && beta === 'loja-beta' && r.data.projeto.clientes === 1, 'administradora cria o projeto "Loja Beta" (já com o primeiro cliente)');
  ok((await call('/api/projetos', { method: 'POST', token: admin, body: { nome: 'loja beta' } })).status === 400, 'não repete nome de projeto');
  r = await call('/api/clients', { method: 'POST', token: admin, projeto: beta, body: { nome: 'Cliente da Beta' } });
  ok(r.status === 200, 'cria cliente dentro do projeto Beta (seletor de projeto)');
  ok((await call('/api/clients', { token: admin, projeto: beta })).data.clientes.map((c) => c.nome).sort().join() === 'Cliente da Beta,Loja Beta', 'no projeto Beta só aparecem os clientes dele');
  ok(!(await call('/api/clients', { token: admin })).data.clientes.some((c) => c.nome === 'Cliente da Beta'), 'cliente da Beta não aparece no Disco');

  // 4) Novo assinante (pack simples): projeto, assinatura, primeiro cliente e convite do dono
  r = await call('/api/assinaturas', { method: 'POST', token: admin, body: { novo_projeto: 'Academia Alfa', pack: 'conteudo', dias_teste: 7, email: 'dona@alfa.test' } });
  const a1 = r.data.assinatura;
  ok(r.status === 200 && a1?.projeto === 'Academia Alfa' && a1.status === 'teste' && a1.valor_brl === 550, 'assinante novo: projeto criado, pack Conteúdo, 7 dias de teste, valor do pack');
  ok(a1.contas.length === 1 && a1.contas[0].nome === 'Academia Alfa', 'projeto nasce com o primeiro cliente (nome do projeto)');
  ok(a1.situacao.codigo === 'teste' && a1.fim_teste === dias(7), 'situação "em teste" até o 7º dia');
  ok(!!r.data.convite?.link && r.data.convite.papel === 'admin', 'convite do dono do projeto como administrador');
  ok((await call('/api/assinaturas', { method: 'POST', token: admin, body: { projeto_id: a1.projeto_id, pack: 'vendas' } })).status === 400, 'não cria segunda assinatura para o mesmo projeto');
  ok((await call('/api/assinaturas', { method: 'POST', token: admin, body: { projeto_id: 'principal', pack: 'vendas' } })).status === 400, 'o Disco não tem assinatura');
  const u1 = await aceitar(r.data.convite.link);
  ok(!!u1, 'dono do projeto aceita o convite e entra');

  // 5) Painel do assinante: só o projeto dele
  r = await call('/api/me', { token: u1 });
  ok(r.data.role === 'admin' && r.data.super === false && r.data.projeto?.nome === 'Academia Alfa' && !r.data.projetos, 'assinante entra no painel do próprio projeto, sem lista de projetos');
  r = await call('/api/clients', { token: u1 });
  const alfa = r.data.clientes?.[0]?.id;
  ok(r.data.clientes?.length === 1 && r.data.clientes[0].nome === 'Academia Alfa', 'assinante vê só o cliente dele');
  ok((await call('/api/clients', { token: u1, projeto: 'principal' })).data.clientes.length === 1, 'cabeçalho de projeto é ignorado para o assinante');
  ok((await call('/api/clients/disco', { token: u1 })).status === 404, 'cliente do Disco: não encontrado');
  ok((await call('/api/content?cliente=disco', { token: u1 })).status === 404, 'conteúdo do Disco: não encontrado');
  ok((await call('/api/brand?cliente=disco', { token: u1 })).status === 404, 'marca do Disco: não encontrada');
  r = await call('/api/content', { token: u1 });
  ok(r.status === 200 && (r.data.items || []).every((i) => i.cliente_id === alfa), 'lista de conteúdo sem cliente informado traz só o do projeto');
  r = await call('/api/requests', { token: u1 });
  ok(r.status === 200 && (r.data.pedidos || []).every((p) => p.cliente_id === alfa), 'lista de pedidos traz só o do projeto');
  for (const [m, p] of [['GET', '/api/assinaturas'], ['GET', '/api/projetos'], ['POST', '/api/chat'], ['GET', '/api/audit'], ['GET', '/api/clients/disco/chaves'], ['GET', '/api/vendas'], ['GET', '/api/prontidao'], ['PUT', '/api/packs/conteudo'], ['GET', '/api/pending']])
    ok((await call(p, { method: m, token: u1, body: m === 'GET' ? undefined : {} })).status === 403, `assinante não alcança ${m} ${p}`);
  // conteúdo do Disco pelo id
  await call('/api/requests', { method: 'POST', token: admin, body: { cliente: 'disco', texto: 'Post de teste do Disco' } });
  const discoItem = (await call('/api/content', { method: 'POST', token: admin, body: { cliente: 'disco', titulo: 'Peça do Disco', legenda: 'Legenda de teste', briefing_arte: 'Arte simples', canais: ['instagram'], data_publicacao: dias(3) + 'T12:00' } })).data.item;
  ok(!!discoItem, 'administradora cria peça no Disco sem trava de assinatura');
  ok((await call(`/api/content/${discoItem.id}/approve`, { method: 'POST', token: u1, body: { modo: 'agendar' } })).status === 404, 'assinante não aprova peça do Disco');
  ok((await call(`/api/content/${discoItem.id}`, { method: 'DELETE', token: u1 })).status === 404, 'assinante não apaga peça do Disco');
  ok((await call('/api/requests', { method: 'POST', token: u1, body: { cliente: 'disco', texto: 'pedido no Disco' } })).status === 404, 'assinante não cria pedido no Disco');

  // 6) Contas do pack simples: 1 cliente só
  r = await call('/api/clients', { method: 'POST', token: u1, body: { nome: 'Segunda conta' } });
  ok(r.status === 400 && /1 conta/.test(r.data.error), 'pack simples não deixa criar segundo cliente');
  ok((await call('/api/clients', { token: u1 })).data.pode_criar === false, 'painel sabe que não pode criar cliente');

  // 7) Marca e pedidos dentro do saldo do mês
  ok((await call('/api/brand', { method: 'PUT', token: u1, body: MARCA })).status === 200, 'assinante preenche a marca do cliente dele');
  r = await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'Post sobre a aula experimental' } });
  ok(r.status === 200 && r.data.pedido?.cliente_id === alfa, 'pedido sem cliente informado vai para o cliente do projeto');
  ok((await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'Reels do treino', formato_midia: 'reels' } })).status === 200, 'segundo pedido (vídeo) dentro do saldo');
  r = await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'Mais um post' } });
  ok(r.status === 403 && /2 peças/.test(r.data.error), 'terceiro pedido barrado: saldo de 2 peças do mês acabou');

  // 8) Equipe do projeto, limitada pelo pack (2 acessos)
  r = await call('/api/invites', { method: 'POST', token: u1, body: { email: 'social@alfa.test', role: 'member' } });
  ok(r.status === 200 && !!r.data.link, 'assinante convida colaborador para o projeto');
  ok((await call('/api/invites', { method: 'POST', token: u1, body: { email: 'mais@alfa.test', role: 'member' } })).status === 400, 'terceiro acesso barrado pelo limite do pack');
  r = await call('/api/users', { token: u1 });
  ok(r.data.users.every((u) => u.email !== ADMIN) && r.data.users.some((u) => u.email === 'dona@alfa.test') && !r.data.cadastros.length, 'equipe do projeto não mostra a equipe do Disco nem cadastros');
  ok((await call(`/api/users/${encodeURIComponent(ADMIN)}`, { method: 'DELETE', token: u1 })).status === 404, 'assinante não remove usuário do Disco');
  const u1b = await aceitar(r.data.invites[0] ? `${BASE}/?invite=x` : '', 'x').catch(() => null);
  ok(!u1b, 'convite inválido não entra');

  // 9) Pack de agência: cria clientes até o número de contas
  r = await call('/api/assinaturas', { method: 'POST', token: admin, body: { novo_projeto: 'Agência Gama', pack: 'agencia5', email: 'dono@gama.test' } });
  ok(r.status === 200 && r.data.assinatura.limites.contas === 3 && r.data.assinatura.status === 'ativa', 'assinante de agência criado (3 contas no teste)');
  const u2 = await aceitar(r.data.convite.link);
  ok((await call('/api/me', { token: u2 })).data.projeto?.contas === 3, 'painel da agência sabe o limite de contas');
  ok((await call('/api/clients', { method: 'POST', token: u2, body: { nome: 'Cliente Um' } })).status === 200, 'agência cria o 2º cliente');
  ok((await call('/api/clients', { method: 'POST', token: u2, body: { nome: 'Academia Alfa' } })).status === 200, 'agência pode ter cliente com o mesmo nome de outro projeto');
  r = await call('/api/clients', { method: 'POST', token: u2, body: { nome: 'Cliente Quatro' } });
  ok(r.status === 400 && /3 conta/.test(r.data.error), '4º cliente barrado pelo limite de contas');
  r = await call('/api/clients', { token: u2 });
  ok(r.data.clientes.length === 3 && !r.data.clientes.some((c) => c.id === alfa), 'agência vê só os 3 clientes dela (não o da Alfa com o mesmo nome)');
  const gamaAlfa = r.data.clientes.find((c) => c.nome === 'Academia Alfa').id;
  ok(gamaAlfa !== alfa, 'cliente homônimo ganha id próprio');
  ok((await call(`/api/clients/${alfa}`, { token: u2 })).status === 404, 'agência não abre o cliente da Alfa pelo id');
  ok((await call('/api/clients/' + gamaAlfa + '/arquivar', { method: 'POST', token: u2 })).status === 200, 'agência arquiva um cliente');
  ok((await call('/api/clients', { method: 'POST', token: u2, body: { nome: 'Cliente Quatro' } })).status === 200, 'cliente arquivado libera a conta');
  ok((await call('/api/clients/' + gamaAlfa + '/restaurar', { method: 'POST', token: u2 })).status === 400, 'restaurar acima do limite é barrado');

  // 10) Administração geral entra em qualquer projeto
  r = await call('/api/clients', { token: admin, projeto: a1.projeto_id });
  ok(r.data.clientes.length === 1 && r.data.clientes[0].id === alfa, 'administradora abre o projeto da Alfa pelo seletor');

  // 11) Pagamento, atraso e suspensão
  r = await call(`/api/assinaturas/${a1.id}/pagamentos`, { method: 'POST', token: admin, body: { valor: 550, forma: 'Pix' } });
  ok(r.status === 200 && r.data.assinatura.status === 'ativa' && r.data.assinatura.proximo_vencimento > hoje, 'pagamento no teste ativa a assinatura e avança o vencimento');
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { proximo_vencimento: dias(-10), limites: { posts_mes: 50 } } });
  r = await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'Post com assinatura suspensa' } });
  ok(r.status === 403 && /Pagamento vencido/.test(r.data.error), 'mais de 7 dias de atraso: pedidos suspensos');
  ok((await call('/api/conta', { token: u1 })).data.situacao?.codigo === 'suspensa', 'assinante vê a situação "suspensa" na conta dele');
  await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { proximo_vencimento: dias(-3) } });
  ok((await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'Post com atraso leve' } })).status === 200, 'até 7 dias de atraso: segue liberado');

  // 12) Painel de assinantes
  r = await call('/api/assinaturas', { token: admin });
  ok(r.data.resumo.ativas === 2 && r.data.resumo.mrr === 2750, 'painel: 2 assinaturas ativas, MRR de R$ 2.750');
  ok(r.data.projetos_sem_assinatura.some((p) => p.id === beta) && !r.data.projetos_sem_assinatura.some((p) => p.id === 'principal'), 'projeto interno aparece sem assinatura; o Disco não');
  r = await call('/api/projetos', { token: admin });
  ok(r.data.projetos.length === 4 && r.data.projetos.find((p) => p.id === a1.projeto_id)?.clientes === 1, 'lista de projetos com número de clientes');
  r = await call(`/api/assinaturas/${a1.id}`, { method: 'PATCH', token: admin, body: { status: 'cancelada' } });
  ok(r.status === 200 && (await call('/api/requests', { method: 'POST', token: u1, body: { texto: 'x' } })).status === 403, 'cancelar bloqueia os pedidos do projeto');
  ok((await call('/api/requests', { method: 'POST', token: admin, body: { cliente: 'disco', texto: 'O Disco segue normal' } })).status === 200, 'o Disco segue normal');
  // Caixa "Peça algo ao seu time" da visão geral: texto livre (sem palavra de comando) vira pedido registrado
  {
    const antes = (await call('/api/requests?cliente=disco', { token: admin })).data.pedidos?.length ?? 0;
    const rc = await call('/api/chat', { method: 'POST', token: admin, body: { message: 'Um vídeo mostrando os bastidores do evento de sábado', cliente: 'disco', pedir: true } });
    const depois = (await call('/api/requests?cliente=disco', { token: admin })).data.pedidos?.length ?? 0;
    ok(rc.status === 200 && rc.data.pedido?.id && depois === antes + 1, 'pedido livre da visão geral fica registrado');
    ok(/Pedido registrado/.test(rc.data.reply || ''), 'a resposta confirma o pedido registrado');
  }

  // 13) Portal do cliente final continua respondendo
  ok((await fetch(BASE + '/portal')).status === 200, 'portal do cliente final responde em /portal');

  // Página inicial = página de vendas; o painel fica em /painel; convites antigos (/?invite=) ainda abrem o painel
  const html = async (p) => (await fetch(BASE + p)).text();
  ok((await html('/')).includes('Seu marketing rodando'), 'endereço principal abre a página de vendas');
  ok(!(await html('/')).includes('data-m="admin"') && !(await html('/')).includes('Área do administrador</a>'), 'página de vendas não mostra o acesso da administração');
  ok((await html('/admin')).includes('PG_ADMIN'), '/admin abre o acesso da administração');
  ok((await html('/painel')).includes('id="loginForm"'), '/painel abre o painel');
  ok((await html('/?invite=abc')).includes('id="loginForm"'), 'link de convite antigo (/?invite=) continua abrindo o painel');
  // Cada página tem endereço próprio: /<cliente>/<página>[/<visão>] e /portal/<aba>
  const cli1 = (await call('/api/clients', { token: admin })).data.clientes[0].id;
  ok((await html(`/${cli1}/conteudo/calendario`)).includes('id="loginForm"'), `/${cli1}/conteudo/calendario abre o painel`);
  ok((await html(`/${cli1}/assinantes`)).includes('id="loginForm"'), `/${cli1}/assinantes abre o painel`);
  ok((await fetch(`${BASE}/${cli1}/pagina-que-nao-existe`)).status === 404, 'página inexistente responde 404');
  ok((await fetch(`${BASE}/cliente-que-nao-existe/conteudo`)).status === 404, 'cliente inexistente responde 404');
  ok((await fetch(BASE + '/portal/pedidos')).status === 200, '/portal/pedidos abre o portal');
  r = await call('/api/invites', { method: 'POST', token: admin, body: { email: 'socio@teste.local', role: 'member' } });
  ok(r.status === 200 && r.data.link.includes('/painel?invite='), 'convites novos apontam para /painel');

  // Administração geral (SUPER_ADMINS): mesmo convidado como colaborador, vira administrador do Disco e vê os assinantes
  const socio = await aceitar(r.data.link, 'senha-do-socio-1');
  r = await call('/api/me', { token: socio });
  ok(r.data.role === 'admin' && r.data.super === true && r.data.projeto.principal, 'sócio em SUPER_ADMINS é administração geral');
  ok((await call('/api/assinaturas', { token: socio })).status === 200, 'sócio vê e controla os assinantes');

  // Cadastro com e-mail e senha pela página: projeto próprio em teste grátis, já logado
  r = await call('/api/cadastro', { method: 'POST', body: { nome: 'Rita', empresa: 'Rita Doces', email: 'rita@doces.com', password: 'senha-rita-1' } });
  ok(r.status === 200 && r.data.token && r.data.novo, 'cadastro com e-mail e senha cria a conta e já entra');
  const rita = r.data.token;
  r = await call('/api/me', { token: rita });
  ok(r.data.role === 'admin' && !r.data.super && r.data.projeto.nome === 'Rita Doces' && r.data.projeto.situacao?.codigo === 'teste', 'cadastro cai no próprio projeto, em teste grátis, sem acesso geral');
  ok((await call('/api/clients', { token: rita })).data.clientes.map((c) => c.nome).join() === 'Rita Doces', 'projeto novo já tem o primeiro cliente');
  ok((await call('/api/assinaturas', { token: rita })).status === 403, 'assinante do cadastro não vê outros assinantes');
  ok((await call('/api/login', { method: 'POST', body: { email: 'rita@doces.com', password: 'senha-rita-1' } })).status === 200, 'depois entra com a senha criada');
  ok((await call('/api/cadastro', { method: 'POST', body: { nome: 'X', empresa: 'Outra', email: 'rita@doces.com', password: 'qualquer-1' } })).status === 409, 'e-mail já cadastrado não cria outra conta nem entra sem a senha');
  r = await call('/api/cadastro', { method: 'POST', body: { nome: 'Y', empresa: 'Y Ltda', email: 'socia@teste.local', password: 'qualquer-1' } }); ok(r.status === 409, 'e-mail da administração geral (mesmo sem conta ainda) não vira assinante');
  ok((await call('/api/cadastro', { method: 'POST', body: { nome: 'Zé', empresa: 'Zé', email: 'ze@x.com', password: 'curta' } })).status === 400, 'senha curta é recusada');
} catch (e) {
  console.error(e); fails++;
}
console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
done(fails ? 1 : 0);
