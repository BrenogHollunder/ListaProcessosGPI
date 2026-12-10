# Gerenciador de Processos de Entrada — TRB

Aplicação web em React, TypeScript e Node.js para controle, triagem e acompanhamento de processos de entrada, com dashboard por destino, cadastro individual ou em lote, exportação de resumo e integração opcional via Playwright para consulta de detalhamentos e prefeitura de origem no portal GPI.

## Funcionalidades

- **Painel:** visão geral com totais e gráfico de barras por destino.
- **Acompanhamento:** listagem ordenada por data e horário, com filtros por número, prefeitura, ano, destino, data e período (manhã/tarde), além de visualização completa do detalhamento em modal e backup manual em JSON.
- **Cadastro individual e em lote:** aceita formatos como `000123/2026` ou `SAC Nº 000123/2026 - Cidade Exemplo` (extraindo número e prefeitura automaticamente), com validação contra duplicidade.
- **Mensagem para encaminhamento:** gera lista formatada e copiável por período de cadastro.
- **Sincronização opcional com GPI (Playwright):** busca automaticamente o detalhamento mais recente (`Feedback`, `Encaminhar ao Teste e Validação.` ou detalhamento inicial do protocolo) e a prefeitura de origem.
- **Temas:** suporte a modo claro/escuro com preferência salva no navegador e cenários temáticos.
- **Persistência e acesso:** armazenamento local em `data.json` (padrão) ou Firebase Realtime Database com transações, e autenticação por sessão (administrador e consulta) em produção.

## Stack

- **Frontend:** React, TypeScript, Vite
- **Backend:** Node.js HTTP nativo, TypeScript, Firebase Admin SDK (opcional)
- **Automação:** Playwright (opcional, uso local)

## Como executar localmente

1. Instale o Node.js (versão 20.19+ ou 22.12+).
2. Instale as dependências:
   ```bash
   npm install
   ```
3. (Opcional) Para usar a sincronização com o portal GPI, copie `.env.example` para `.env`, preencha `GPI_URL`, `GPI_USERNAME` e `GPI_PASSWORD` e instale o Chromium do Playwright:
   ```bash
   npx playwright install chromium
   ```
4. Inicie o ambiente de desenvolvimento:
   ```bash
   npm run dev
   ```

## Scripts

- `npm run dev` — inicia API (`tsx watch`) e frontend Vite em paralelo.
- `npm run build` — compila frontend e servidor para produção (`dist/` e `server-dist/`).
- `npm start` — inicia o servidor compilado em produção.
- `npm test` — executa os testes de integração da API.

## Publicação (Render + Firebase)

O arquivo `render.yaml` já define o serviço Node.js. Em produção, configure as variáveis de ambiente privadas no painel do provedor (nunca no código):

- `STORAGE_PROVIDER=firebase`
- `FIREBASE_DATABASE_URL`
- `FIREBASE_SERVICE_ACCOUNT` (JSON da conta de serviço com `project_id`, `client_email` e `private_key`)
- `ADMIN_PASSWORD` e `VIEWER_PASSWORD` (senhas fortes e diferentes)

## Créditos das imagens sazonais

As imagens sazonais em `public/images/seasons/` (primavera, verão, outono e inverno) são do Pexels sob a [licença gratuita do Pexels](https://www.pexels.com/license/):

- Primavera: [Kevin Yung](https://www.pexels.com/photo/mount-fuji-with-cherry-blossoms-in-spring-36537725/)
- Verão: [Andras Stefuca](https://www.pexels.com/photo/majestic-mount-fuji-with-serene-lake-view-38944348/)
- Outono: [Javey Du](https://www.pexels.com/photo/stunning-autumn-view-of-mount-fuji-30227210/)
- Inverno: [Jeffry Surianto](https://www.pexels.com/photo/stunning-sunset-view-of-mount-fuji-and-lake-28411838/)
