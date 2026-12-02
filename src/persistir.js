// Toda requisição que altera dados só responde depois de o estado estar gravado no banco. Sem isso, um "salvo" na
// resposta podia sumir se o processo caísse nos segundos seguintes (a gravação é adiada para agrupar mudanças).
export const salvarAntesDeResponder = (st) => (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (!st.pendente()) return json(body);
    st.flush().catch((e) => console.error('[store] gravação antes da resposta:', e.message)).finally(() => json(body));
    return res;
  };
  next();
};
