# Grafana Monitor AE

Projeto independente do FMZap para os dois fluxos da Agência Estado: monitoramento contínuo de alertas P1/P2 e envio de checkpoint visual. Usa a API local do WhatsApp do FMZap; o serviço de WhatsApp continua precisando estar ativo na mesma máquina.

## Configuração

A configuração fica no `.env` desta pasta. Instale as dependências com `npm install` e ajuste URLs, credenciais, grupo, token da API e porta. A porta padrão da API é `3241`; `CHECK_INTERVAL` é em milissegundos.

O `.env` local foi separado da configuração do FMZap e está ignorado pelo Git. Use `.env.example` para montar outra instalação.

## Execução

- `npm start`: mantém o monitor de alertas rodando. Em dias úteis, monitora entre 19h e 7h; nos fins de semana e feriados, durante todo o dia. Alertas P1/P2 aguardam cinco minutos antes do primeiro envio.
- `npm run checkpoint`: dispara uma captura se estiver em um horário programado (dias úteis às 00h, 07h e 19h; fins de semana/feriados às 00h e 12h).

O checkpoint salva a imagem em `prints/Checkpoint.png`. Logs e estado do monitor também são locais e ignorados pelo Git.
