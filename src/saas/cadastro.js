import { store } from '../store.js';
import { config } from '../config.js';
import { criarProjeto, projetos } from './tenants.js';
import { criarAssinatura, pack, packs, limitesDe } from './assinaturas.js';

// Cadastro pela página de vendas (/vendas) com a conta Google: a pessoa ganha um projeto próprio, um teste grátis do pack
// de entrada e entra como administradora do painel desse projeto. Quem já tem conta só faz login.
// CADASTRO_ABERTO=false desliga (o botão passa a pedir contato); CADASTRO_TESTE_DIAS define o teste (padrão 7 dias);
// CADASTRO_PACK escolhe o pack do teste (padrão "conteudo", o que já funciona inteiro no painel do assinante).
export const cadastroAberto = () => String(process.env.CADASTRO_ABERTO ?? 'true').toLowerCase() !== 'false';
export const diasDeTeste = () => Math.min(30, Math.max(1, Number(process.env.CADASTRO_TESTE_DIAS) || 7));
export const packDoTeste = () => (pack(process.env.CADASTRO_PACK) ? process.env.CADASTRO_PACK : 'conteudo');
const LIMITE_POR_DIA = () => Math.max(1, Number(process.env.CADASTRO_LIMITE_DIA) || 30); // trava contra abuso (custo de IA)

const norm = (e) => String(e || '').trim().toLowerCase();
const slug = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Planos que a página de vendas mostra (só os que estão à venda). Sem dados internos.
export const planosPublicos = () => Object.values(packs()).filter((p) => p.ativo !== false && p.preco_brl > 0)
  .map((p) => ({ id: p.id, nome: p.nome, preco_brl: p.preco_brl, modulos: p.modulos, posts_mes: p.posts_mes, videos_mes: p.videos_mes, contas: p.contas ?? 1, usuarios: p.usuarios, descricao: p.descricao }));

// Nome de projeto livre: se já existir, acrescenta um número (não revela quem é o outro assinante).
function nomeLivre(n) {
  const usados = new Set(projetos().map((t) => t.nome.toLowerCase()));
  if (!usados.has(n.toLowerCase())) return n;
  for (let i = 2; ; i++) if (!usados.has(`${n} (${i})`.toLowerCase())) return `${n} (${i})`;
}

// email e nome vêm do Google (já verificados). empresa: nome do negócio digitado na página.
// Devolve { email, novo } para o servidor emitir a sessão, ou { error }.
export function cadastroAutoatendimento({ email, nome, empresa } = {}) {
  const e = norm(email);
  if (!e) return { error: 'A conta Google não informou e-mail.' };
  const existente = store.users().find((u) => u.email === e);
  if (existente || e === config.adminEmail) {
    if (existente?.status === 'pendente') return { error: 'Seu cadastro está aguardando a liberação da administradora.' };
    return { email: e, novo: false };
  }
  if (!cadastroAberto()) return { error: 'Os cadastros pela página estão fechados no momento. Fale com a gente pelo WhatsApp.', fechado: true };
  const hoje = new Date().toISOString().slice(0, 10);
  if (store.users().filter((u) => u.via === 'vendas' && String(u.createdAt).startsWith(hoje)).length >= LIMITE_POR_DIA()) return { error: 'Muitos cadastros hoje. Tente amanhã ou fale com a gente pelo WhatsApp.' };
  const n = String(empresa || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (n.length < 2) return { error: 'Informe o nome do seu negócio.', pedir_empresa: true };

  const p = criarProjeto({ nome: nomeLivre(n), by: e });
  if (p.error) return p;
  const pid = p.projeto.id;
  const pk = packDoTeste();
  const a = criarAssinatura({ projeto_id: pid, pack: pk, dias_teste: diasDeTeste(), obs: 'Cadastro pela página de vendas (Google).' }, e);
  if (a.error) { const l = store.bag('tenants'); l.splice(l.indexOf(p.projeto), 1); store.touch(); return a; }
  // primeiro cliente (conta) com o nome do negócio; a meta semanal acompanha o saldo do pack
  let id = slug(n) || 'cliente';
  if (store.clientes().some((c) => c.id === id)) id = `${id}-${pid}`.slice(0, 60);
  for (let i = 2; store.clientes().some((c) => c.id === id); i++) id = `${slug(n)}-${i}`;
  const meta = Math.min(21, Math.max(1, Math.round((limitesDe(a.assinatura).posts_mes || 4) / 4.3)));
  store.addCliente({ id, nome: n, tenant_id: pid, meta_semanal: meta, padrao: false, contas: {}, marca: { nome: n }, criado_em: new Date().toISOString() });
  store.addUser({ email: e, nome: String(nome || '').trim().slice(0, 80), role: 'admin', status: 'ativo', tenant_id: pid, via: 'vendas', createdAt: new Date().toISOString(), lastLoginAt: new Date().toISOString() });
  store.log({ type: 'cadastro_vendas', email: e, projeto: pid, pack: pk, cliente: id });
  return { email: e, novo: true, projeto: { id: pid, nome: p.projeto.nome } };
}

