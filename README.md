# pedidos-aws

Back-end de pedidos na AWS, com TypeScript e Terraform. Projeto de demonstração, em construção: hoje tem a API com login; os eventos entram na próxima etapa. Clientes, produtos e pedidos são fictícios e não há pagamento.

```
Cliente → API Gateway (JWT do Cognito) → Lambda → DynamoDB
```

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

## Pastas

```
src/dominio       regras do pedido, sem SDK da AWS (o lint garante)
src/aplicacao     casos de uso e cursor
src/adaptadores   DynamoDB e HTTP
src/handlers      uma entrada por Lambda
infra/bootstrap   estado remoto, OIDC do GitHub, papel de deploy e trava de custo
infra/modulos     tabela, função e api
infra/ambientes   ambiente demo
docs/adr          decisões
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

`npm run test:integracao` roda contra a API publicada e precisa de `API_URL`, `USER_POOL_ID`, `CLIENT_ID` e credencial da AWS.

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
