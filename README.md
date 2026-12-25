# Zabbix Monitor AE

Projeto independente do FMZap para os dois fluxos da Agência Estado: monitoramento contínuo de alertas High e Disaster e envio agendado de checkpoint visual. Usa a API local do WhatsApp do FMZap; o serviço de WhatsApp precisa estar ativo na mesma máquina.

## Configuração

A configuração fica no `.env` desta pasta. Instale as dependências com `npm install` e configure `ZABBIX_AE_URL`, `ZABBIX_AE_DASHBOARD_URL`, `ZABBIX_AE_USER`, `ZABBIX_AE_PASS`, grupo, token da API e porta. A porta padrão da API é `3241`; `CHECK_INTERVAL` é em milissegundos. O login usa os campos padrão do Zabbix (`#name`, `#password` e `#enter`).

O `.env` local foi separado da configuração do FMZap e está ignorado pelo Git. Use `.env.example` para montar outra instalação.

## Execução

- `npm start`: mantém o monitor de alertas rodando e dispara os checkpoints automaticamente. Em dias úteis, monitora alertas entre 19h e 7h e envia checkpoints às 00h, 07h e 19h. Nos fins de semana e feriados, monitora durante todo o dia e envia checkpoints às 00h e 12h. Alertas de severidade High e Disaster aguardam cinco minutos antes do primeiro envio.
- `npm run checkpoint`: tenta disparar uma captura manual; só envia se estiver em um dos horários programados acima.

No Windows, execute a partir da pasta do projeto:

```powershell
npm.cmd install
npx.cmd puppeteer browsers install
npm.cmd start
```

Os dois primeiros comandos são da instalação inicial ou quando as dependências mudarem. O último inicia o monitor de alertas e o agendamento automático dos checkpoints. Puppeteer usa uma versão compatível do Chrome; o comando `browsers install` garante o download caso o script de instalação do pacote tenha sido bloqueado.

O checkpoint salva a imagem em `prints/Checkpoint.png`. Logs e estado do monitor também são locais e ignorados pelo Git.
