import { store } from '../store.js';
import { plano } from './planos.js';

// Projetos (tenants) do SaaS. Cada projeto é uma área isolada com os próprios clientes, usuários e assinatura.
// O projeto "principal" se chama Disco: é o da dona do sistema, guarda todos os clientes que já existiam (com as
// integrações deles) e é o único que usa as chaves e contas do servidor (Render). Os administradores do Disco são
// a administração geral do SaaS: veem e trocam de projeto, criam projetos e gerenciam os assinantes.
export const TENANT_PADRAO = 'principal';
const NOME_PADRAO = () => process.env.SAAS_NOME || 'Disco';

export function garantirTenantPadrao() {
  const l = store.bag('tenants');
  let t = l.find((x) => x.id === TENANT_PADRAO);
  if (!t) {
    t = { id: TENANT_PADRAO, nome: NOME_PADRAO(), plano: process.env.SAAS_PLANO || 'interno', status: 'ativo', criado_em: new Date().toISOString() };
    l.push(t); store.touch();
  } else if (t.nome === 'Agência principal') { t.nome = NOME_PADRAO(); store.touch(); } // nome antigo da pré-estrutura
  return t;
}

export const tenants = () => { garantirTenantPadrao(); return store.bag('tenants'); };
export const projetos = () => tenants().filter((t) => t.status !== 'excluido');
export const tenant = (id = TENANT_PADRAO) => tenants().find((t) => t.id === id) || garantirTenantPadrao();
export const projetoExiste = (id) => !!id && projetos().some((t) => t.id === id);
export const tenantDe = (user) => tenant(user?.tenant_id || TENANT_PADRAO);
// Administração geral do SaaS: administradores do projeto principal (Disco).
export const ehSuperAdmin = (user) => !!user && user.role === 'admin' && (user.tenant_id || TENANT_PADRAO) === TENANT_PADRAO;
export const projetoDoCliente = (c) => {
  const cl = typeof c === 'string' ? store.clientes().find((x) => x.id === c) : c;
  return cl ? cl.tenant_id || TENANT_PADRAO : null;
};
export const clientesDoProjeto = (pid, { arquivados = true } = {}) =>
  store.clientes().filter((c) => (c.tenant_id || TENANT_PADRAO) === pid && (arquivados || !c.arquivado));

const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
export function criarProjeto({ nome, by, plano: pl = 'assinante' } = {}) {
  const n = String(nome || '').trim().slice(0, 80);
  if (n.length < 2) return { error: 'Informe o nome do projeto.' };
  if (projetos().some((t) => t.nome.toLowerCase() === n.toLowerCase())) return { error: 'Já existe um projeto com esse nome.' };
  let id = slug(n) || 'projeto'; if (id === TENANT_PADRAO) id = 'projeto-' + id;
  for (let i = 2; tenants().some((t) => t.id === id); i++) id = `${slug(n)}-${i}`;
  const t = { id, nome: n, plano: pl, status: 'ativo', criado_em: new Date().toISOString(), criado_por: by };
  store.bag('tenants').push(t); store.touch();
  store.log({ type: 'projeto_criado', id, nome: n, by });
  return { projeto: t };
}
export function renomearProjeto(id, nome, by) {
  const t = projetos().find((x) => x.id === id); if (!t) return { error: 'Projeto não encontrado.' };
  const n = String(nome || '').trim().slice(0, 80); if (n.length < 2) return { error: 'Informe o nome do projeto.' };
  if (projetos().some((x) => x.id !== id && x.nome.toLowerCase() === n.toLowerCase())) return { error: 'Já existe um projeto com esse nome.' };
  t.nome = n; store.touch(); store.log({ type: 'projeto_renomeado', id, nome: n, by });
  return { projeto: t };
}

// Teto de gasto com IA do mês: variável AI_MONTHLY_CAP_USD (vale para a empresa principal) ou o do plano.
export function tetoIA(t = tenant()) {
  if (t.id === TENANT_PADRAO && process.env.AI_MONTHLY_CAP_USD) return Number(process.env.AI_MONTHLY_CAP_USD) || 0;
  return t.teto_ia_usd ?? plano(t.plano).teto_ia_usd;
}
