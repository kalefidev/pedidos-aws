# pedidos-aws

Back-end de pedidos na AWS, com TypeScript e Terraform. Projeto de demonstração, em construção: hoje tem a API com login, o processamento por eventos e a operação (logs, métricas, traces, alarmes e painel). Clientes, produtos e pedidos são fictícios, não há pagamento e a notificação é só registrada, não enviada.

```
Cliente → API Gateway (JWT do Cognito) → Lambda → DynamoDB (pedido + evento, 1 transação)
DynamoDB Streams → Lambda publicadora → SNS → SQS estoque     → Lambda que reserva o estoque
                                            → SQS notificação → Lambda que registra a notificação
```

O pedido nasce `RECEBIDO` e vira `CONFIRMADO` ou, sem saldo, `CANCELADO`. Evento repetido não tem efeito, e mensagem que falha 3 vezes vai para a DLQ da fila sem travar as outras. O porquê de cada escolha está no [ADR 0002](docs/adr/0002-eventos.md).

## API

| Rota | O que faz |
|---|---|
| `POST /pedidos` | Cria um pedido. O preço vem do catálogo do servidor. Exige `Idempotency-Key`: repetir a chave com o mesmo corpo devolve a mesma resposta; com outro corpo, 422. |
| `GET /pedidos/{id}` | Lê um pedido. Pedido de outro cliente responde 404, igual a inexistente. |
| `GET /pedidos?limite=20&cursor=...` | Lista os pedidos do cliente, do mais novo ao mais antigo. |

Todas exigem `Authorization: Bearer <access token>`. Não há autocadastro: os usuários são criados pelo administrador.

```json
{ "itens": [{ "produtoId": "teclado", "quantidade": 1 }] }
```

Produtos: `teclado`, `mouse`, `monitor`, `headset`, `webcam`.

## Operação

- **Logs** em JSON, retidos por 7 dias. O `correlacaoId` é o id da requisição no API Gateway: volta no cabeçalho `x-correlacao-id` e segue no evento até os consumidores. No Logs Insights, com os grupos `/aws/lambda/pedidos-aws-demo-*` selecionados: `filter correlacaoId = "..." | sort @timestamp`.
- **Métricas de negócio** no namespace `PedidosAws`: pedidos publicados, confirmados e cancelados.
- **X-Ray** nas Lambdas, com as chamadas ao DynamoDB e ao SNS. O trace não atravessa o Stream do DynamoDB; do pedido ao consumidor, quem liga os pontos é o `correlacaoId`.
- **Alarmes:** mensagem em DLQ, mensagem parada há mais de 2 minutos, 5xx acima de 5% e p95 da API acima de 2 s. Publicam no tópico `pedidos-aws-demo-alarmes`, que não tem assinatura: para receber e-mail, inscreva o seu endereço e confirme.
- **Painel** `pedidos-aws-demo` no CloudWatch.

O [runbook](docs/runbook.md) tem o que fazer em cada alarme, o relato de uma falha provocada no consumidor de estoque (30 pedidos parados na DLQ e recuperados, nenhum perdido) e os números do teste de carga, que roda com `carga/rodar.sh`.

## Pastas

```
src/dominio       regras do pedido, sem SDK da AWS (o lint garante)
src/aplicacao     casos de uso e cursor
src/adaptadores   DynamoDB e HTTP
src/handlers      uma entrada por Lambda
infra/bootstrap   estado remoto, OIDC do GitHub, papel de deploy e trava de custo
infra/modulos     tabela, função, fila e api
infra/ambientes   ambiente demo
carga             teste de carga (k6)
docs/adr          decisões
docs/runbook.md   alarmes, falha provocada e carga
scripts           reprocessamento da DLQ e do outbox, gráficos do painel
```

## Rodar os testes

```
npm ci
npm run lint
npm run tipos
npm test
npm run test:banco   # precisa do DynamoDB Local; endereço em DYNAMODB_LOCAL (padrão http://localhost:8000)
bash tests/trava-custo.test.sh
```

`npm run test:integracao` roda contra a API publicada e precisa de `API_URL`, `USER_POOL_ID`, `CLIENT_ID` e credencial da AWS. `npm run test:eventos` usa as mesmas variáveis e prova na AWS que evento repetido não baixa estoque duas vezes, que 20 pedidos para 5 unidades dão 5 confirmados e que mensagem inválida não trava as outras. Leva cerca de 4 minutos, mexe na tabela e nas filas e por isso roda à mão, com credencial de administrador.

## Reprocessar o que falhou

Corrigida a causa:

```
scripts/reprocessar.sh estoque       # devolve as mensagens da DLQ à fila (ou: notificacao)
scripts/reprocessar.sh outbox        # publica de novo os eventos parados no outbox
```

Repetir é seguro: os consumidores ignoram evento já processado.

## Deploy

Todo merge na `main` publica pelo GitHub Actions, que troca o token OIDC por uma credencial temporária. Não há chave da AWS no GitHub. O papel de deploy só é aceito vindo da `main` deste repositório, só mexe em recursos do projeto e só cria papéis IAM com um limite de permissão que ele não consegue alterar.

Antes de cada `apply`, `infra/bootstrap/trava-custo.sh` confere se a conta está no plano Free e ativa. Qualquer outra resposta interrompe o deploy.

### Primeira vez

O bucket de estado é criado pelo próprio bootstrap, então a primeira execução usa estado local e depois migra:

```
cd infra/bootstrap
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
terraform plan -out=bootstrap.tfplan
./trava-custo.sh terraform apply bootstrap.tfplan
rm backend_override.tf
terraform init -migrate-state -backend-config="bucket=<bucket_estado>"
```

Depois, grave as saídas nos secrets `TF_STATE_BUCKET` e `AWS_DEPLOY_ROLE_ARN` do repositório.

### Remover tudo

Em `infra/ambientes/demo`, aplique com `-var proteger_exclusao=false` e rode `terraform destroy`.
