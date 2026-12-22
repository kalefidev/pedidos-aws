# pedidos-aws

Back-end de pedidos orientado a eventos na AWS, feito para não perder nem duplicar pedido quando uma parte falha. TypeScript, Lambda, DynamoDB, SNS/SQS, Cognito e Terraform. **Projeto de demonstração: clientes, produtos e pedidos são fictícios, o pagamento é simulado (nada é cobrado) e a notificação é só registrada, não enviada.**

**No ar:** `https://xsoxdik1gk.execute-api.us-east-2.amazonaws.com` · [OpenAPI](docs/openapi.yaml). Sem autocadastro: sem token, a resposta é 401.

![30 mensagens retidas na DLQ de estoque enquanto o consumidor estava quebrado, até o reprocessamento](docs/img/falha-filas.png)

## Problema

Criar um pedido precisa baixar estoque e notificar. Gravar no banco e publicar numa fila são duas operações: se a segunda falha, o pedido existe e ninguém fica sabendo. E as filas entregam pelo menos uma vez, então o mesmo evento pode baixar o estoque duas vezes.

## Solução

- **Outbox:** pedido e evento são gravados na mesma transação; o evento só é apagado depois de publicado.
- **Consumidores idempotentes:** o marcador "já processado" vai na mesma transação do efeito.
- **Falha isolada:** só a mensagem com erro volta para a fila; após 3 tentativas vai para a DLQ, onde dura 14 dias.
- **API:** `Idempotency-Key` obrigatória na criação, preço definido no servidor, pedido alheio responde 404.
- **Operação:** logs com id de correlação da API ao consumidor, métricas, X-Ray, painel, 7 alarmes e [runbook](docs/runbook.md).

## Arquitetura

```mermaid
flowchart LR
  cliente -->|access token| api[API Gateway<br>JWT do Cognito]
  api --> rotas[Lambdas<br>criar, buscar, listar]
  rotas --> tabela[(DynamoDB<br>pedido + outbox)]
  tabela -->|Streams| publicador[Lambda publicadora]
  publicador --> sns{{SNS}}
  sns --> fe[SQS estoque] --> estoque[Lambda reserva estoque]
  sns --> fn[SQS notificação] --> notifica[Lambda notificação]
  fe -.->|3 falhas| dlq1[DLQ]
  fn -.->|3 falhas| dlq2[DLQ]
  estoque --> tabela
  notifica --> tabela
```

O pedido nasce `RECEBIDO` e vira `CONFIRMADO` ou, sem saldo, `CANCELADO`.

## Decisões e trade-offs

| Decisão | Em troca |
|---|---|
| Tabela única desenhada pelas consultas ([ADR 0001](docs/adr/0001-tabela-unica.md)) | consulta nova pede índice novo |
| Outbox com DynamoDB Streams ([ADR 0002](docs/adr/0002-eventos.md)) | o status muda depois da resposta |
| Marcador próprio, não a idempotência do Powertools nos consumidores | mais código, sem janela entre o efeito e o marcador |
| SQS padrão, não FIFO | sem ordem garantida; a repetição é tratada pelo marcador |
| No máximo 2 Lambdas por fila | fila anda mais devagar, mas não toma todas as execuções da API |
| Uma Lambda e um papel IAM por função | mais recursos no Terraform, permissão mínima |
| Deploy por OIDC, só da `main` | há um bootstrap manual na primeira vez |

## Carga

k6, 15 requisições por segundo por 60 s (criar, ler e listar), depois de 20 s de aquecimento. Cliente: um PC no Brasil, compartilhado com outros trabalhos; API em `us-east-2`; conta limitada a 10 Lambdas simultâneas.

| Requisições | Erros na medição | p50 | p95 | p99 |
|---:|---:|---:|---:|---:|
| 902 | 0 | 190 ms | 206 ms | 232 ms |

No minuto que mistura aquecimento e medição houve 5 throttles e 2 respostas 5xx. Os 409 pedidos publicados nas duas rodadas foram confirmados. Partida a frio (init mediano): 333 a 354 ms. [Detalhes e gráficos](docs/runbook.md#teste-de-carga).

## Incidente provocado

O consumidor de estoque foi quebrado de propósito: 30 pedidos foram aceitos (201) e pararam na DLQ, e o alarme da DLQ disparou em **6 min 36 s**. O conserto só veio cerca de 2 h depois, por uma pausa no exercício, então esse intervalo **não** é tempo de recuperação. Reprocessada a DLQ, 40 de 40 pedidos ficaram confirmados, com o estoque baixado uma vez cada ([linha do tempo](docs/runbook.md#falha-provocada-consumidor-de-estoque)).

## Custo

A demonstração roda no plano Free, que não gera cobrança: o uso desconta de crédito. Lido em 22/12/2026, o budget de gasto zero marcava US$ 0,00; o consumo recente podia ainda não ter sido lançado.

**Estimativa** do ambiente parado, por mês, pelos preços oficiais de `us-east-2` ([SQS](https://aws.amazon.com/sqs/pricing/), [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/)):

| Item | Sem faixa gratuita | Com a faixa gratuita permanente |
|---|---:|---:|
| 1 painel | US$ 3,00 | 0 (até 3) |
| 7 alarmes | US$ 0,70 | 0 (até 10) |
| cerca de 520 mil consultas às filas vazias | US$ 0,21 | 0 (até 1 milhão) |
| **Total** | **cerca de US$ 3,91** | **US$ 0,00** |

Com tráfego somam-se API Gateway, Lambda, DynamoDB, SNS, logs e traces, cobrados por uso.

## Testes

```bash
npm ci
npm run lint && npm run tipos
npm test                         # regras, sem AWS
npm run test:banco               # DynamoDB Local em http://localhost:8000 (ou DYNAMODB_LOCAL)
bash tests/trava-custo.test.sh
```

O CI roda esses comandos, além de `terraform fmt`, `validate`, checkov e o lint do OpenAPI. Depois de cada deploy, `npm run test:integracao` usa a API publicada (401, 403, 404 de pedido alheio, idempotência, paginação e o caminho assíncrono). `npm run test:eventos` prova na AWS que evento repetido não baixa estoque duas vezes, que 20 pedidos para 5 unidades dão 5 confirmados e que mensagem inválida não trava as outras; leva cerca de 4 minutos, mexe em dados e roda à mão. Os dois pedem `API_URL`, `USER_POOL_ID`, `CLIENT_ID` e credencial da AWS.

## Como publicar na própria conta

**Precisa de:** Node 24, Terraform 1.17, AWS CLI v2 recente com credencial de administrador, GitHub CLI e bash (no Windows, Git Bash).

**Antes de começar:**

- **Região:** `us-east-2` está fixa em `infra/`, `.github/workflows/deploy.yml`, `scripts/`, `carga/` e `tests/integracao/`. Para outra, troque em todos.
- **Trava de custo:** o deploy só segue se a conta estiver no plano **Free** e ativa. Em conta paga ele para; para aceitar cobrança, tire `infra/bootstrap/trava-custo.sh` do passo "Apply" do workflow e dos comandos abaixo.
- **OIDC do GitHub:** só existe um provedor por conta. Se a sua já tem, rode o `terraform import` do passo 2.
- O prefixo `pedidos-aws` é fixo. O bucket de estado ganha um sufixo aleatório.

**1. Copie o repositório** (fork) e clone o seu.

**2. Bootstrap** (bucket de estado, OIDC e papel de deploy). A primeira execução usa estado local, porque o bucket ainda não existe:

```bash
gh repo set-default SEU_USUARIO/pedidos-aws
repo=$(gh api repos/SEU_USUARIO/pedidos-aws/actions/oidc/customization/sub --jq '.sub_claim_prefix | ltrimstr("repo:")')

cd infra/bootstrap
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
terraform init
# Só se a conta já tiver o provedor:
# terraform import -var "repositorio_oidc=$repo" aws_iam_openid_connect_provider.github arn:aws:iam::SUA_CONTA:oidc-provider/token.actions.githubusercontent.com
terraform plan -var "repositorio_oidc=$repo" -out=bootstrap.tfplan
./trava-custo.sh terraform apply bootstrap.tfplan

bucket=$(terraform output -raw bucket_estado)
rm backend_override.tf
terraform init -migrate-state -backend-config="bucket=$bucket"
gh secret set TF_STATE_BUCKET --body "$bucket"
gh secret set AWS_DEPLOY_ROLE_ARN --body "$(terraform output -raw papel_deploy_arn)"
cd ../..
```

**3. Deploy.** Ative o Actions na aba do fork e rode:

```bash
gh workflow run deploy --ref main
gh run watch
```

Ele compila, aplica o Terraform, confere que o segundo plan não tem mudanças e testa a API. Daí em diante, todo merge na `main` publica.

**4. Use a API.** Crie um usuário (troque o e-mail e a senha; mínimo de 12 caracteres com maiúscula, minúscula, número e símbolo):

```bash
cd infra/ambientes/demo
terraform init -backend-config="bucket=$bucket"
url=$(terraform output -raw url); pool=$(terraform output -raw user_pool_id); app=$(terraform output -raw client_id)
export AWS_REGION=us-east-2
email=voce@example.com; senha='Troque-esta-senha-1'
aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$email" --message-action SUPPRESS
aws cognito-idp admin-set-user-password --user-pool-id "$pool" --username "$email" --password "$senha" --permanent
token=$(aws cognito-idp initiate-auth --client-id "$app" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters "USERNAME=$email,PASSWORD=$senha" --query AuthenticationResult.AccessToken --output text)

curl -X POST "$url/pedidos" -H "authorization: Bearer $token" -H "idempotency-key: primeiro-pedido" \
  -d '{"itens":[{"produtoId":"teclado","quantidade":1}]}'
curl "$url/pedidos" -H "authorization: Bearer $token"
```

**Remover:** em `infra/ambientes/demo`, rode `terraform apply -var proteger_exclusao=false` e depois `terraform destroy -var proteger_exclusao=false` (com `npm run build` feito). O bootstrap fica; o bucket de estado é protegido contra remoção.

Reprocessar o que falhou: `scripts/reprocessar.sh estoque|notificacao|outbox` ([runbook](docs/runbook.md#reprocessar)).

## Limites conhecidos

- A conta permite **10 Lambdas simultâneas**: um pico gera throttle.
- O trace do X-Ray **não atravessa o Stream** do DynamoDB; quem liga os pontos é o `correlacaoId`.
- O X-Ray SDK, usado pelo Powertools Tracer, está em modo de manutenção.
- **5 dos 7 alarmes nunca dispararam** de verdade, e o tópico de alarmes não tem assinatura.
- Sem autocadastro no Cognito.
- `POST /pedidos` aceita só o catálogo fixo (`teclado`, `mouse`, `monitor`, `headset`, `webcam`).
- Publicar do zero em uma segunda conta **não foi testado**: o bootstrap e o ambiente só passaram por `terraform plan` com estado vazio.

## O que eu faria a seguir

1. Trocar o X-Ray SDK por OpenTelemetry.
2. Exercitar os 5 alarmes que nunca dispararam e assinar o tópico.
3. Pedir mais execuções simultâneas e repetir a carga com um cliente dedicado.
4. Tornar região e prefixo variáveis.

## Pastas

```
src/dominio, src/aplicacao   regras e casos de uso, sem SDK da AWS (o lint garante)
src/adaptadores, src/handlers   DynamoDB, HTTP e uma entrada por Lambda
infra/                       bootstrap, módulos e ambiente demo
carga/, scripts/             teste de carga (k6), reprocessamento e gráficos
docs/                        ADRs, runbook e OpenAPI
```

## Licença

[MIT](LICENSE).
