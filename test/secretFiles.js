// Secret Files do Render (/etc/secrets) valem como variáveis de ambiente quando a variável não existe.
import fs from 'node:fs';
const dir = './data/secrets-test';
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(`${dir}/WHATSAPP_TOKEN`, 'EAAteste\n');
fs.writeFileSync(`${dir}/WHATSAPP_PHONE_ID`, '999');
fs.writeFileSync(`${dir}/minusculo`, 'x');
fs.writeFileSync(`${dir}/WHATSAPP_VERIFY_TOKEN`, '   ');
process.env.SECRETS_DIR = dir;
process.env.WHATSAPP_PHONE_ID = '123'; // variável de ambiente tem prioridade
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_VERIFY_TOKEN;
const { config, secretFilesUsados } = await import('../src/config.js');
let fails = 0; const ok = (c, m) => { console.log(c ? 'ok   ' : 'FALHA', m); if (!c) fails++; };
ok(config.whatsapp.token === 'EAAteste', 'arquivo vira variável (sem a quebra de linha)');
ok(config.whatsapp.phoneId === '123', 'variável de ambiente vence o arquivo');
ok(!process.env.minusculo && !config.whatsapp.verifyToken, 'ignora nomes fora do padrão e arquivos vazios');
ok(secretFilesUsados.join() === 'WHATSAPP_TOKEN', 'informa quais arquivos foram usados');
fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `${fails} falha(s)` : 'secret files ok'); process.exit(fails ? 1 : 0);
