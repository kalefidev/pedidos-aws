# Runbook

O que fazer quando um alarme dispara, a falha provocada que testou isso e o teste de carga. Os números são de 22/12/2026, na conta de demonstração.

## Alarmes

Todos se chamam `pedidos-aws-demo-<nome>` e publicam no tópico `pedidos-aws-demo-alarmes`, que não tem assinatura.

| Alarme | Dispara quando | Primeiro passo |
|---|---|---|
| `estoque-dlq`, `notificacao-dlq` | há mensagem na DLQ | achar o erro nos logs do consumidor, corrigir e reprocessar |
| `publicar-eventos-dlq` | o publicador desistiu de um lote | conferir o SNS e rodar `scripts/reprocessar.sh outbox` |
| `estoque-idade`, `notificacao-idade` | mensagem parada há mais de 2 minutos | ver erros e throttles do consumidor |
| `api-erros` | mais de 5% de 5xx em 5 minutos | logs da função com `level = "ERROR"` e throttles |
| `api-p95` | p95 acima de 2 s em 5 minutos | duração e partidas a frio no painel |

O alarme de idade **volta para OK quando a mensagem sai da fila para a DLQ**, com a falha ainda ativa. Quem continua aceso é o da DLQ.

## Diagnóstico

No Logs Insights, com os grupos `/aws/lambda/pedidos-aws-demo-*` selecionados:

```
filter level = "ERROR" | stats count() by erro.name, service
filter correlacaoId = "<id>" | sort @timestamp | display @timestamp, service, message, resultado, erro.name
```

O `correlacaoId` vem no cabeçalho `x-correlacao-id` da resposta da API e em toda linha de log do pedido.

## Reprocessar

Só depois de corrigir a causa. Repetir é seguro: os consumidores ignoram evento já processado.

```
scripts/reprocessar.sh estoque       # ou: notificacao
scripts/reprocessar.sh outbox
```

Se a mensagem acabou de chegar à DLQ, a contagem do SQS ainda pode ser zero, e a tarefa termina sem devolver nada: espere um minuto e rode de novo. Aconteceu no teste automático, que reprocessou 7 segundos depois da chegada.

Depois, confira: DLQ com zero mensagens, nenhum pedido novo parado em `RECEBIDO` e alarme em OK (leva uns 3 minutos depois que a fila esvazia).

## Falha provocada: consumidor de estoque

**Como quebrar:** apontar a variável `TABELA` da função `pedidos-aws-demo-reservar-estoque` para uma tabela que não existe. O papel IAM só permite a tabela certa, então toda gravação falha com `AccessDeniedException`. O `update-function-configuration` substitui todas as variáveis, por isso guarde as originais antes:

```
aws lambda get-function-configuration --function-name pedidos-aws-demo-reservar-estoque --query Environment > original.json
# copie para quebrado.json, troque o valor de TABELA e aplique
aws lambda update-function-configuration --function-name pedidos-aws-demo-reservar-estoque --environment file://quebrado.json
# desfazer (um terraform apply também desfaz)
aws lambda update-function-configuration --function-name pedidos-aws-demo-reservar-estoque --environment file://original.json
```

### Linha do tempo (UTC)

| Hora | O que aconteceu | Desde a quebra |
|---|---|---|
| 20:56:37 | linha de base: 10 pedidos, 10 confirmados | |
| 20:58:19 | consumidor quebrado; começa o envio de 30 pedidos (até 20:59:07), todos com 201 | 0 |
| 20:58:25 | primeiro `AccessDeniedException` no log | 6 s |
| 21:01:46 | primeiras mensagens vistas na DLQ; às 21:02:26 eram 30 | 3 min 27 s |
| 21:02:53 | alarme `estoque-idade` em ALARM | 4 min 34 s |
| 21:04:53 | `estoque-idade` volta a OK (as mensagens já estavam na DLQ) | 6 min 34 s |
| 21:04:55 | alarme `estoque-dlq` em ALARM | 6 min 36 s |
| 21:05 a 23:01 | **pausa do operador**: a sessão de trabalho foi interrompida e o consumidor ficou quebrado | |
| 23:01:49 | consumidor restaurado | 2 h 3 min |
| 23:01:58 | `scripts/reprocessar.sh estoque` | |
| 23:02:20 | 40 de 40 pedidos confirmados | 22 s após reprocessar |
| 23:04:55 | `estoque-dlq` volta a OK | |

Os tempos até o alarme são reais. O intervalo entre o alarme e o conserto **não** mede diagnóstico: foi a pausa. Ela mostrou, sem ser planejada, que os pedidos esperam na DLQ (até 14 dias) sem se perder.

O alarme da DLQ saiu uns 3 minutos depois de as mensagens chegarem lá: são 3 tentativas com 60 s entre elas e, depois, o atraso das métricas do SQS.

### Nenhum pedido perdido

| Contagem | Antes | Durante | Depois |
|---|---|---|---|
| pedidos do exercício confirmados | 10 de 10 | 10 de 40 (30 em `RECEBIDO`) | 40 de 40 |
| tabela inteira: confirmados / cancelados / recebidos | 467 / 15 / 4 | 467 / 15 / 34 | 497 / 15 / 4 |
| saldo de teclado | 913 | 913 | 883 (exatamente 30 a menos) |
| mensagens na `estoque-dlq` | 0 | 30 | 0 |
| eventos no outbox | 0 | 0 | 0 |

Foram 90 linhas de erro (30 pedidos, 3 tentativas). A notificação é outra fila e continuou funcionando: 40 notificações para os 40 pedidos. Os 4 pedidos em `RECEBIDO` já existiam antes do exercício: são do primeiro deploy, de antes de haver eventos.

Gráficos do CloudWatch (horário de Brasília, UTC-3):

![Mensagens visíveis nas filas: 30 na DLQ de estoque até o reprocessamento](img/falha-filas.png)
![Idade da mensagem mais antiga na fila de estoque](img/falha-idade.png)
![Pedidos publicados, confirmados e cancelados](img/falha-pedidos.png)

## Teste de carga

`carga/rodar.sh`: k6, 15 requisições por segundo por 60 s (1/3 cria, 1/3 lê um pedido, 1/3 lista), depois de 20 s de aquecimento. Cliente: um PC no Brasil, **compartilhado** com outros trabalhos, contra a API em `us-east-2`.

Limites da conta e do projeto: **10 Lambdas simultâneas na conta inteira**, API Gateway com 20 requisições por segundo (rajada de 40) e no máximo 2 Lambdas por fila.

| Medido no cliente | p50 | p95 | p99 | máximo |
|---|---|---|---|---|
| todas (902 requisições) | 190 ms | 206 ms | 232 ms | 314 ms |
| criar (304) | 197 ms | 211 ms | 232 ms | 305 ms |
| ler (300) | 185 ms | 198 ms | 204 ms | 313 ms |
| listar (297) | 187 ms | 204 ms | 256 ms | 314 ms |

- **Erros na medição:** 0 (nenhum 429, nenhum 5xx).
- **No API Gateway**, no minuto que só tem medição: p50 de 22 ms e p95 de 36 ms. A diferença para o cliente é rede.
- **Throttles:** 5 no minuto que mistura aquecimento e medição (2 em `buscar-pedido`, 2 no publicador, 1 na notificação), com o pico de 10 execuções simultâneas e 2 respostas 5xx. O k6 não viu erro na medição; os assíncronos são repetidos pela própria AWS.
- **Fluxo assíncrono:** 409 pedidos publicados e 409 confirmados nas duas rodadas, sem acúmulo nas filas.

![Requisições na API](img/carga-requisicoes.png)
![Latência da API](img/carga-latencia.png)
![Execuções simultâneas na conta](img/carga-concorrencia.png)

### Partida a frio

Medida à parte: 5 vezes por rota, mudando a descrição da função para descartar os ambientes (mais 1 partida espontânea de cada).

| Função | Init (mediana, máximo) | Init antes do X-Ray | Resposta no cliente (mediana) |
|---|---|---|---|
| `criar-pedido` | 353 ms, 457 ms | 312 ms | 1,48 s |
| `buscar-pedido` | 333 ms, 399 ms | 321 ms | 1,28 s |
| `listar-pedidos` | 354 ms, 448 ms | 318 ms | 1,35 s |

O tempo no cliente inclui abrir uma conexão nova: sem tocar em Lambda (um 401), o mesmo PC levava cerca de 0,5 s. A comparação "antes" tem poucas amostras (3 a 9), então os 10 a 40 ms a mais do tracing são só uma indicação.

## Custo da observação

| Recurso | Usado | Faixa gratuita |
|---|---|---|
| métricas em alarmes (resolução padrão) | 7 | 10 |
| painéis | 1, com 34 métricas | 3, com 50 cada |
| métricas personalizadas | 3 | 10 |
| traces do X-Ray no dia dos testes | 1.279 | 100 mil por mês |
| log das Lambdas no dia dos testes | 2,7 MB | 5 GB por mês |

A exceção são os gráficos deste arquivo: `GetMetricWidgetImage` é sempre cobrado (US$ 0,02 por mil métricas). Gerar todos custou menos de US$ 0,001 do crédito do plano Free, sem cobrança. Para refazer: `node scripts/graficos.mjs <início> <fim> <pasta> <trecho do título>`.

A maior parte do consumo gratuito continua sendo o SQS: cada fila é consultada cerca de 6 vezes por minuto mesmo vazia, algo como 520 mil chamadas por mês, de 1 milhão gratuito.
