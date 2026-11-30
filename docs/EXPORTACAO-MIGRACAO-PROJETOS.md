# Exportacao de projetos para o Sisramos

## Escopo

Exportacao de produto, somente leitura, pela lista de Projetos. O botao
`Exportar migracao` abre a escolha entre todos os projetos dos filtros atuais
e uma selecao manual dentro desse conjunto. O estado, busca, responsavel e demais
filtros da lista continuam valendo. Para incluir concluidos e arquivados, use
o filtro `Todos`. Nenhum importador foi adicionado ao MVP.

O download e um unico JSON UTF-8 com Content-Type `application/json; charset=utf-8`:
`sisramos-migracao-projetos-YYYY-MM-DD.json`. A data do nome usa America/Sao_Paulo;
`exportedAt` usa ISO-8601 UTC.

## Contrato

- `schemaVersion: 1`, `source: central-de-projetos-mvp`, `tables.projects`.
- Somente projetos solicitados, com todas as etapas na ordem `step_order`.
- Nomes de cliente/empresa preservados, sem normalizacao de caixa ou acentos.
- CNPJ somente com digitos; e-mail e CNPJ ficam `null` quando nao cadastrados.
- Na base atual nao existem as colunas `clients.cnpj` e `app_users.email`.
  Caso essas colunas sejam adicionadas, o exportador passa a le-las. Nao infere
  valores de observacoes ou textos dos projetos.
- Cliente sem nome usa a empresa cadastrada como identificador. Sem nenhum nome,
  `client_name` fica vazio; o projeto ainda e incluido para o Sisramos decidir.
- Responsavel vinculado usa o nome/e-mail do cadastro; sem vinculo, usa o nome
  historico do projeto. Clientes e responsaveis sao apenas pistas para MATCH.
- Documento canonico tem prioridade sobre estrutura legada; dentro de cada
  armazenamento, a versao draft tem prioridade, igual a jornada do MVP.
  Sem documento armazenado, `document` e `null`. Nao se inicializam estruturas
  durante a exportacao.
- `document.blocks` conserva configuracao, valores preenchidos, regras e arquivos
  como links. Prompts vinculados sao materializados com o texto atual completo;
  nao dependem da biblioteca do MVP apos a importacao.
- Categorias com blocos (checklist, prompt, materiais) prevalecem sobre as tabelas
  legadas equivalentes. Titulos repetidos de blocos/itens nao sao aglutinados.
  Checklists de varios blocos sao concatenados na ordem visual, com numeracao
  sequencial no array de exportacao; a ordem interna original permanece no documento.
- As chaves locais de blocos/itens sao remapeadas para `local-N`, inclusive os
  vinculos e checkboxes. `source_id` em projeto/etapa e apenas rastreabilidade.
- Campos opcionais adicionais: `steps[].contexts` preserva contextos legados;
  valores e links de arquivos ficam nos respectivos blocos. Sumarios vinculados
  carregam seus textos em `config.summary`.
- Referencias workspace: `directory` vira `file`, `conversation` vira `link`,
  `support` permanece `support`. Caminhos de servidor sao texto, nao binarios.
  Referencias originadas em etapas usam a mesma classificacao da jornada e incluem
  links legados ainda visiveis no Local de trabalho, sem repetir destinos manuais.
- Nenhuma tabela de users, companies, empresas ou auth e incluida. Metadados de
  autenticacao e binarios embutidos sao excluidos; credenciais em URLs assinadas
  sao removidas. Esses links podem exigir nova autorizacao no destino.
- URLs dos arquivos no MVP nao sao uma copia dos arquivos. A origem precisa
  continuar disponivel ate que o Sisramos trate seus anexos.

## API e acesso

- `GET /api/migrations/projects/access?userId=...`: capacidade do perfil atual.
- `POST /api/migrations/projects`: `{ "userId": "...", "projectIds": ["..."] }`.
- Aceita 1 a 10000 IDs; remove duplicacoes de selecao.
- Revalida acesso no POST, mesmo quando o botao estiver visivel.
- Snapshot dos dados em um batch D1 de leitura, sem usar backup, R2 ou operacoes
  de escrita. Falha de leitura, projeto removido ou documento invalido cancelam
  o arquivo inteiro; nao ha download parcial nem toast de sucesso nesse caso.
- Respostas de exportacao sao `no-store` e enviam `Content-Disposition`.

O MVP usa selecao de perfil, **nao autenticacao forte**; nao possui papeis
admin/gestor. A restricao implementada e uma lista de perfis ativos configurada
somente no servidor, pela variavel `MIGRATION_EXPORT_USER_IDS` (IDs separados por
virgulas). Variavel ausente/vazia bloqueia todos. Nao ha Patrick ou outro usuario
com acesso implicito no codigo e nao se confia em papeis enviados pelo navegador.

Essa lista organiza a permissao no modelo atual do MVP, mas nao prova a identidade:
um ID de perfil pode ser imitado por quem acessa a API aberta. Para restricao real
de admin/gestor, e necessario autenticar as requisicoes. Em 30/11/2026, o
responsavel aprovou a opcao de autorizar somente Patrick no modelo atual,
aceitando essa limitacao. Por isso `wrangler.jsonc` configura explicitamente
`user-patrick`; nenhum outro perfil foi autorizado e nao houve alteracao de usuarios.

Em desenvolvimento, configure `.dev.vars` (ignorado pelo Git) no Worker local.
Em producao, `scripts/deploy-cloudflare-assets-mime.mjs` inclui explicitamente
essa variavel de `wrangler.jsonc` nos bindings do fluxo existente
`bun run cf:deploy:assets`. Sem a variavel, falha fechado. Para revogar a liberacao,
esvazie a lista e publique novamente.

## Verificacao

```powershell
bun run test
bun run build
bun run build:worker
node node_modules/typescript/bin/tsc --noEmit --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --types @cloudflare/workers-types worker/projectMigration.ts
```

Teste real de navegador com base SQLite em memoria (usa as migrations, sem dados
de producao). Requer Node, Bun, Edge e Playwright acessivel:

```powershell
$env:PLAYWRIGHT_MODULE = 'CAMINHO/DO/playwright'
bun scripts/verify-project-migration.ts
```

O teste verifica download, schema basico, filtros, selecao, toast, erro, perfil
nao autorizado, Escape/retorno do foco, API em outra porta e viewports
desktop/celular. Screenshots ficam na pasta ignorada
`tmp/migration-verification`. Servidor e navegador sao encerrados ao terminar.

Para uma demonstracao manual isolada, rode `bun scripts/verify-project-migration.ts
--preview` depois do build e abra a URL local exibida. Escolha `Gestora Teste`.
O processo fica ativo ate ser encerrado; os dados ficticios existem apenas em
memoria, sem conexao com producao.

Nao foi testado um import real no Sisramos: o importador de destino nao faz parte
deste repositorio. Os dados exportados devem ser tratados como conteudo de
projetos, nunca como autorizacao para criar ou alterar cadastros mestres.

## Publicacao validada em 30/11/2026

- Versao Worker: `2b4a1907-c7cd-40f3-841b-4c974c4538f4`.
- Deployment: `d91561c5-53b5-4ea5-82fa-32b2a5932587`, 100% do trafego.
- 118 testes automatizados aprovados; builds frontend/Worker aprovados.
- No navegador publicado: download de 1 projeto selecionado e dos 83 projetos
  filtrados, com conferencia dos IDs esperados, nome do arquivo e toast.
- Patrick autorizado; os outros 5 perfis ativos receberam capacidade falsa e
  HTTP 403 no POST. O botao ficou oculto no perfil nao autorizado verificado.
- Desktop e celular sem transbordamento horizontal no dialogo; nenhuma excecao
  JavaScript observada. Nenhuma alteracao de dados operacionais foi executada.

Verificacao remota explicita, somente leitura, com Playwright:

```powershell
node scripts/verify-project-migration-production.mjs --production-read-only
```

O script permite apenas GETs e o POST de exportacao. Downloads sao inspecionados
na pasta temporaria do navegador e descartados ao fecha-lo, sem JSON de producao
no repositorio. Screenshots ficam somente na pasta ignorada `tmp/migration-verification`.
