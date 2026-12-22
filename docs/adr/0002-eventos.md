# ADR 0002: eventos sem perda nem duplicata

Data: 22/12/2026. Situação: aceita.

## Contexto

Criar o pedido dispara reserva de estoque e notificação. Gravar no banco e publicar numa fila são duas operações: se a segunda falha, o pedido existe e ninguém fica sabendo. Além disso, Stream, SNS e SQS entregam **pelo menos uma vez**, então o mesmo evento pode chegar repetido.

## Decisão

**Não perder: outbox.** O pedido e o evento são gravados na mesma transação. O DynamoDB Streams entrega o item do outbox à Lambda publicadora, que envia ao SNS e só depois apaga o item. O que está no outbox é exatamente o que ainda não foi publicado.

**Não duplicar: marcador na mesma transação do efeito.** Cada consumidor grava "evento X processado" junto com o que faz. Se o marcador já existe, a transação inteira é recusada e nada muda.

**Não travar: falha parcial e DLQ.** O consumidor devolve só as mensagens que falharam. Depois de 3 tentativas a mensagem vai para a DLQ da fila.

| Item | PK | SK | Some quando |
|---|---|---|---|
| Evento a publicar | `OUTBOX` | `<id do evento>` | é publicado |
| Chave de idempotência | `IDEMPOTENCIA#<sub>` | `<chave>` | 1 dia (TTL) |
| Saldo | `ESTOQUE#<produto>` | `ESTOQUE` | nunca |
| Evento já processado pelo estoque | `PROCESSADO#<id do evento>` | `ESTOQUE` | 30 dias (TTL) |
| Notificação | `PEDIDO#<id>` | `NOTIFICACAO#<id do evento>` | nunca |

A reserva debita todos os itens do pedido ou nenhum, com a condição "saldo maior ou igual à quantidade". Passou: `CONFIRMADO`. Faltou saldo em algum item: `CANCELADO`.

**Sem laço.** Os consumidores gravam na mesma tabela que alimenta o Stream. O filtro do gatilho só deixa passar itens com `PK = OUTBOX`, e nenhum consumidor grava nessa chave.

## Consequências

- O status muda depois da resposta: o cliente recebe `RECEBIDO` e consulta o pedido para saber o resultado.
- O marcador vence em 30 dias, mais que os 18 dias que uma mensagem pode ficar entre a fila (4) e a DLQ (14).
- O outbox usa uma partição só, com teto de cerca de 1.000 gravações por segundo. Muito acima do limite de 20 requisições por segundo da API.
- O saldo de um produto é um item só. Pedidos simultâneos do mesmo produto disputam esse item e tentam de novo em caso de conflito.
- Cada consumidor roda no máximo 2 Lambdas ao mesmo tempo, porque a conta só permite 10 no total.

## Alternativas

- **Publicar direto da Lambda que cria o pedido:** mais simples, mas perde o evento se ela cair entre a gravação e o envio.
- **Idempotência do Powertools:** guarda o marcador em uma gravação separada do efeito. Se a Lambda cair entre as duas, a repetição pode baixar o estoque de novo.
- **Fila FIFO:** remove repetição só numa janela de 5 minutos e não dispensa o marcador.
