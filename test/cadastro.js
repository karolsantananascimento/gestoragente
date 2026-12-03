// Cadastro pela página de vendas: a conta Google (já verificada) cria projeto + teste grátis + primeiro cliente + acesso
// de administrador; quem já tem conta só entra; nome de projeto repetido não revela o outro assinante; dá para fechar.
import fs from 'node:fs';

const DIR = './data/cadastro-test';
fs.rmSync(DIR, { recursive: true, force: true });
Object.assign(process.env, { DATA_DIR: DIR, DRY_RUN: 'true', APP_PASSWORD: 'x-senha-admin', ADMIN_EMAIL: 'admin@teste.local', SECRETS_DIR: './nao-existe', CADASTRO_TESTE_DIAS: '7' });
for (const k of ['DATABASE_URL', 'CADASTRO_ABERTO', 'CADASTRO_PACK', 'CADASTRO_LIMITE_DIA', 'SAAS_NOME']) delete process.env[k];

const { store } = await import('../src/store.js');
const { garantirTenantPadrao, projetos } = await import('../src/saas/tenants.js');
const { assinaturaDoProjeto } = await import('../src/saas/assinaturas.js');
const { cadastroAutoatendimento, planosPublicos } = await import('../src/saas/cadastro.js');
const { loginByVerifiedEmail } = await import('../src/users.js');

let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'OK  ' : 'FALHA'} ${m}`); if (!c) fails++; };
try {
  await store.init(); garantirTenantPadrao();

  const pl = planosPublicos();
  ok(pl.some((p) => p.id === 'conteudo' && p.preco_brl === 550) && !pl.some((p) => p.id.startsWith('agencia')), 'planos públicos: só os à venda (agência fica de fora enquanto sem preço)');
  ok(!JSON.stringify(pl).includes('historico'), 'planos públicos sem dados internos');

  let r = cadastroAutoatendimento({ email: 'Ana@Studio.com', nome: 'Ana Lima', empresa: '' });
  ok(r.pedir_empresa === true, 'conta nova sem nome do negócio: pede o nome');

  r = cadastroAutoatendimento({ email: 'Ana@Studio.com', nome: 'Ana Lima', empresa: '  Studio Bella  Forma ' });
  ok(r.novo === true && r.projeto?.nome === 'Studio Bella Forma', 'cria o projeto com o nome do negócio');
  const pid = r.projeto.id;
  const a = assinaturaDoProjeto(pid);
  ok(a?.pack === 'conteudo' && a.status === 'teste' && a.fim_teste, 'projeto nasce com teste grátis do pack Conteúdo');
  const cli = store.clientes().filter((c) => c.tenant_id === pid);
  ok(cli.length === 1 && cli[0].nome === 'Studio Bella Forma', 'primeiro cliente com o nome do negócio');
  const u = loginByVerifiedEmail('ana@studio.com');
  ok(u?.role === 'admin' && u.tenant_id === pid, 'a pessoa entra como administradora do próprio projeto');

  r = cadastroAutoatendimento({ email: 'ana@studio.com', nome: 'Ana', empresa: 'Outro nome' });
  ok(r.novo === false && projetos().length === 2, 'quem já tem conta só entra (não cria outro projeto)');

  r = cadastroAutoatendimento({ email: 'bia@outra.com', nome: 'Bia', empresa: 'Studio Bella Forma' });
  ok(r.novo && r.projeto.nome === 'Studio Bella Forma (2)', 'nome repetido ganha um número, sem acusar o outro assinante');
  ok(store.clientes().filter((c) => c.nome === 'Studio Bella Forma').length === 2 && new Set(store.clientes().map((c) => c.id)).size === store.clientes().length, 'clientes com o mesmo nome em projetos diferentes têm ids únicos');

  r = cadastroAutoatendimento({ email: 'admin@teste.local', empresa: 'Qualquer' });
  ok(r.novo === false && projetos().length === 3, 'administradora geral não vira assinante');

  process.env.CADASTRO_ABERTO = 'false';
  r = cadastroAutoatendimento({ email: 'caio@x.com', empresa: 'Caio Pets' });
  ok(r.fechado === true && projetos().length === 3, 'CADASTRO_ABERTO=false fecha o cadastro');
  ok(cadastroAutoatendimento({ email: 'ana@studio.com' }).novo === false, 'com o cadastro fechado, quem já tem conta segue entrando');
  delete process.env.CADASTRO_ABERTO;

  process.env.CADASTRO_LIMITE_DIA = '2';
  r = cadastroAutoatendimento({ email: 'dani@x.com', empresa: 'Dani Doces' });
  ok(!!r.error && projetos().length === 3, 'limite de cadastros por dia');
  delete process.env.CADASTRO_LIMITE_DIA;
} catch (e) { console.error(e); fails++; }
await new Promise((r) => setTimeout(r, 300));
fs.rmSync(DIR, { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s).` : '\nTudo certo.');
process.exit(fails ? 1 : 0);
