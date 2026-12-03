// Planos do SaaS (pré-estrutura). Os números são ponto de partida para precificação; ajuste antes de vender.
// teto_ia_usd: quanto de API de IA a empresa pode consumir no mês (0 = sem teto). Os demais limites ainda são só informativos.
export const PLANOS = {
  interno: { nome: 'Interno (agência dona do sistema)', preco_brl: 0, clientes: 0, usuarios: 0, teto_ia_usd: 0, imagens_mes: 0 },
  starter: { nome: 'Starter', preco_brl: 297, clientes: 3, usuarios: 2, teto_ia_usd: 15, imagens_mes: 60 },
  pro: { nome: 'Pro', preco_brl: 597, clientes: 10, usuarios: 5, teto_ia_usd: 50, imagens_mes: 200 },
  agencia: { nome: 'Agência', preco_brl: 1197, clientes: 30, usuarios: 15, teto_ia_usd: 150, imagens_mes: 600 },
};
export const plano = (id) => PLANOS[id] || PLANOS.interno;
