-- Esquema alvo do SaaS (pré-estrutura; ainda NÃO é aplicado automaticamente).
-- Hoje o estado inteiro vive em app_state (uma linha JSONB). A migração move cada coleção para a sua tabela,
-- com tenant_id em tudo e Row Level Security, para várias agências usarem o mesmo banco sem ver dados umas das outras.
-- Ordem sugerida: criar as tabelas -> script de cópia a partir de app_state -> trocar leitura/escrita no store.js por coleção.

create table if not exists tenants (
  id text primary key,
  nome text not null,
  plano text not null default 'starter',
  status text not null default 'ativo',          -- ativo | inadimplente | cancelado
  teto_ia_usd numeric,                           -- null = o do plano
  stripe_customer_id text,
  criado_em timestamptz not null default now()
);

create table if not exists usuarios (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references tenants(id),
  email text not null,
  nome text,
  papel text not null default 'membro',          -- admin | membro | cliente
  senha_hash text,
  criado_em timestamptz not null default now(),
  unique (tenant_id, email)
);

create table if not exists clientes (
  id text not null,
  tenant_id text not null references tenants(id),
  nome text not null,
  meta_semanal int not null default 3,
  marca jsonb not null default '{}',
  contas jsonb not null default '{}',            -- credenciais criptografadas por cliente (pgcrypto/KMS)
  arquivado boolean not null default false,
  criado_em timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists conteudos (
  id text primary key,
  tenant_id text not null references tenants(id),
  cliente_id text not null,
  status text not null,
  titulo text,
  formato_midia text,
  data_publicacao timestamptz,
  dados jsonb not null default '{}',             -- legenda, briefing, slides, histórico…
  atualizado_em timestamptz not null default now()
);
create index if not exists conteudos_tenant_status on conteudos (tenant_id, cliente_id, status);

create table if not exists pedidos (
  id text primary key,
  tenant_id text not null references tenants(id),
  cliente_id text not null,
  status text not null,
  dados jsonb not null default '{}',
  em timestamptz not null default now()
);

create table if not exists memorias (               -- segundo cérebro
  id text primary key,
  tenant_id text not null references tenants(id),
  cliente_id text,
  titulo text not null,
  texto text not null,
  tags text[] not null default '{}',
  agente text,
  por text,
  em timestamptz not null default now()
);
create index if not exists memorias_busca on memorias using gin (to_tsvector('portuguese', titulo || ' ' || texto));

create table if not exists uso_ia (                 -- medição para cobrança e tetos
  id bigserial primary key,
  tenant_id text not null references tenants(id),
  cliente_id text,
  origem text not null,                          -- chat | auto_hugo | felipe | segmentacao
  modelo text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cache_read_tokens int not null default 0,
  cache_write_tokens int not null default 0,
  custo_usd numeric(12,6) not null default 0,
  em timestamptz not null default now()
);
create index if not exists uso_ia_mes on uso_ia (tenant_id, em);

create table if not exists auditoria (
  id bigserial primary key,
  tenant_id text not null references tenants(id),
  tipo text not null,
  dados jsonb not null default '{}',
  em timestamptz not null default now()
);

create table if not exists jobs (                   -- fila (ou use pg-boss/BullMQ): rotina diária, agendamentos, Felipe
  id bigserial primary key,
  tenant_id text not null references tenants(id),
  tipo text not null,
  payload jsonb not null default '{}',
  status text not null default 'pendente',       -- pendente | rodando | ok | erro
  tentativas int not null default 0,
  executar_em timestamptz not null default now(),
  criado_em timestamptz not null default now()
);
create index if not exists jobs_fila on jobs (status, executar_em);

-- Isolamento entre agências: cada conexão define app.tenant e só enxerga as próprias linhas.
-- alter table clientes enable row level security;
-- create policy por_tenant on clientes using (tenant_id = current_setting('app.tenant'));
-- (repetir para conteudos, pedidos, memorias, uso_ia, auditoria, jobs, usuarios)
