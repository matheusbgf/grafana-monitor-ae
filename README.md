# Zabbix Monitor AE

Projeto independente do FMZap para os dois fluxos da Agência Estado: monitoramento de alertas High, Disaster e P3, além de alertas identificados como pre-prod, e envio agendado de checkpoint visual. Usa a API local do WhatsApp do FMZap; o serviço de WhatsApp precisa estar ativo na mesma máquina.

## Configuração

A configuração fica no `.env` desta pasta. Configure `ZABBIX_AE_URL`, `ZABBIX_AE_DASHBOARD_URL`, `WHATSAPP_GRUPO_AE`, `API_TOKEN` e a porta. A porta padrão da API é `3241`; `CHECK_INTERVAL` é em milissegundos. O caminho `ZABBIX_AE_BROWSER_DATA_DIR` aponta para o perfil local que guarda a sessão autenticada.

O login e o MFA são concluídos manualmente pelo comando `authenticate`. A sessão fica no perfil local `data/zabbix-profile/`, ignorado pelo Git. O `.env` também é local; use `.env.example` como modelo.

## Execução

- `npm start`: mantém o monitor de alertas rodando e dispara os checkpoints automaticamente. Em dias úteis, monitora alertas entre 19h e 7h e envia checkpoints às 00h, 07h e 19h. Nos fins de semana e feriados, monitora durante todo o dia e envia checkpoints às 00h e 12h. Alertas High, Disaster, P3 ou identificados como pre-prod aguardam cinco minutos antes do primeiro envio.
- `npm run authenticate`: abre o Zabbix em uma janela visível para login e MFA. Pare `npm start` antes de autenticar para liberar o perfil do navegador.
- `npm run checkpoint`: tenta disparar uma captura manual; só envia se estiver em um dos horários programados acima.

No Windows, execute a partir da pasta do projeto:

```powershell
npm.cmd install
npx.cmd puppeteer browsers install
npm.cmd run authenticate
npm.cmd start
```

Os dois primeiros comandos são da instalação inicial ou quando as dependências mudarem. `authenticate` abre a janela para login e MFA; pressione Enter no terminal quando o dashboard do Zabbix estiver aberto. Depois, `npm.cmd start` mantém o monitor e os checkpoints na mesma sessão. Puppeteer usa uma versão compatível do Chrome; `browsers install` garante o download caso o script de instalação do pacote tenha sido bloqueado.

O Chrome do monitor precisa permanecer aberto na sessão interativa do Windows. Se a autenticação expirar, pare o monitor, rode `npm.cmd run authenticate` de novo e depois reinicie `npm.cmd start`. Não rode `npm.cmd run checkpoint` enquanto o monitor estiver ativo, pois os dois usam o mesmo perfil.

O checkpoint salva a imagem em `prints/Checkpoint.png`. Logs e estado do monitor também são locais e ignorados pelo Git.
