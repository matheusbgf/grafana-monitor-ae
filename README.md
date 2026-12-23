# Zabbix Monitor AE

Projeto independente do FMZap para os dois fluxos da Agência Estado: monitoramento contínuo de alertas High e Disaster e envio de checkpoint visual. Usa a API local do WhatsApp do FMZap; o serviço de WhatsApp continua precisando estar ativo na mesma máquina.

## Configuração

A configuração fica no `.env` desta pasta. Instale as dependências com `npm install` e configure `ZABBIX_AE_URL`, `ZABBIX_AE_DASHBOARD_URL`, `ZABBIX_AE_USER`, `ZABBIX_AE_PASS`, grupo, token da API e porta. A porta padrão da API é `3241`; `CHECK_INTERVAL` é em milissegundos. O login usa os campos padrão do Zabbix (`#name`, `#password` e `#enter`).

O `.env` local foi separado da configuração do FMZap e está ignorado pelo Git. Use `.env.example` para montar outra instalação.

## Execução

- `npm start`: mantém o monitor de alertas rodando. Em dias úteis, monitora entre 19h e 7h; nos fins de semana e feriados, durante todo o dia. Alertas de severidade High e Disaster aguardam cinco minutos antes do primeiro envio.
- `npm run checkpoint`: dispara uma captura se estiver em um horário programado (dias úteis às 00h, 07h e 19h; fins de semana/feriados às 00h e 12h).

O checkpoint salva a imagem em `prints/Checkpoint.png`. Logs e estado do monitor também são locais e ignorados pelo Git.
