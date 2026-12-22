# ADR 0001: tabela única desenhada a partir das consultas

Data: 22/12/2026. Situação: aceita.

## Contexto

A API precisa de duas leituras:

1. pedido por id;
2. pedidos de um cliente, do mais novo ao mais antigo, em páginas.

Na próxima etapa, o pedido e o evento "pedido criado" precisam ser gravados na mesma transação (outbox).

## Decisão

Uma tabela DynamoDB com `PK`/`SK` e um índice global, `GSI1`.

| Item | PK | SK | GSI1PK | GSI1SK |
|---|---|---|---|---|
| Pedido | `PEDIDO#<id>` | `PEDIDO` | `CLIENTE#<sub>` | `<criadoEm>#<id>` |

| Consulta | Operação |
|---|---|
| Pedido por id | `GetItem` em `PK` + `SK` |
| Pedidos do cliente por data | `Query` no `GSI1`, ordem decrescente |

- `<sub>` é o identificador do cliente no Cognito e vem sempre do token.
- `criadoEm` é ISO 8601 em UTC, que ordena como texto. O `id` no fim desempata pedidos do mesmo milissegundo.
- Os itens ficam dentro do pedido: são lidos junto com ele e limitados pelo tamanho do catálogo.
- O índice projeta todos os atributos. Custa uma segunda gravação do pedido, mas evita recriar o índice quando a listagem precisar de outro campo.
- Cobrança sob demanda: parada, a tabela só paga armazenamento.

O cursor de paginação leva só `criadoEm` e `id`. A chave inicial é remontada com o cliente do token, então um cursor copiado ou forjado não abre a lista de outra pessoa.

## Consequências

- A listagem é eventualmente consistente: um pedido recém-criado pode demorar um instante para aparecer nela. A leitura por id é consistente, para que o pedido possa ser lido logo após a criação.
- Cliente com volume muito alto concentraria gravações em uma partição do índice. Fora do alcance desta demonstração.
- Uma consulta nova, como "pedidos por status", exige outro índice.

## Alternativas

- **Uma tabela por entidade:** também permite transação, mas são mais recursos e permissões para o mesmo resultado.
- **Chave `CLIENTE#<sub>` / `PEDIDO#<data>#<id>` na tabela principal:** dispensa o índice na listagem, mas buscar por id passaria a exigir um.
- **PostgreSQL:** mais flexível para consultas novas, porém com instância ligada o tempo todo.
