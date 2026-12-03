import { store } from '../store.js';
import { plano } from './planos.js';

// Empresas (tenants) do SaaS — pré-estrutura. Hoje o sistema roda com UMA empresa ("principal"), dona de todos os
// clientes e usuários; cada usuário já carrega tenant_id. Quando o cadastro de novas agências for aberto, cada rota
// passa a filtrar pelo req.tenant (ver docs/SAAS.md e db/schema-saas.sql).
export const TENANT_PADRAO = 'principal';

export function garantirTenantPadrao() {
  const l = store.bag('tenants');
  if (!l.find((t) => t.id === TENANT_PADRAO)) {
    l.push({ id: TENANT_PADRAO, nome: process.env.SAAS_NOME || 'Agência principal', plano: process.env.SAAS_PLANO || 'interno', status: 'ativo', criado_em: new Date().toISOString() });
    store.touch();
  }
  return l.find((t) => t.id === TENANT_PADRAO);
}

export const tenants = () => store.bag('tenants');
export const tenant = (id = TENANT_PADRAO) => tenants().find((t) => t.id === id) || garantirTenantPadrao();
export const tenantDe = (user) => tenant(user?.tenant_id || TENANT_PADRAO);

// Teto de gasto com IA do mês: variável AI_MONTHLY_CAP_USD (vale para a empresa principal) ou o do plano.
export function tetoIA(t = tenant()) {
  if (t.id === TENANT_PADRAO && process.env.AI_MONTHLY_CAP_USD) return Number(process.env.AI_MONTHLY_CAP_USD) || 0;
  return t.teto_ia_usd ?? plano(t.plano).teto_ia_usd;
}

