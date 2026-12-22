#!/usr/bin/env bash
# Teste de carga curto: uma rodada para aquecer e outra para medir, com um cliente temporário no Cognito.
# Uso: carga/rodar.sh   (credencial da AWS, k6 e `terraform init` feito em infra/ambientes/demo)
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_REGION=us-east-2 AWS_PAGER=
infra/bootstrap/trava-custo.sh

saida() { terraform -chdir=infra/ambientes/demo output -raw "$1"; }
aws_texto() { aws "$@" --output text | tr -d '\r'; }
pool=$(saida user_pool_id)
email="carga-$(date +%s)@example.com"
senha="Aa1!$(head -c 24 /dev/urandom | base64 | tr -d '/+=')"

aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$email" --message-action SUPPRESS >/dev/null
trap 'aws cognito-idp admin-delete-user --user-pool-id "$pool" --username "$email"' EXIT
aws cognito-idp admin-set-user-password --user-pool-id "$pool" --username "$email" --password "$senha" --permanent

API_URL=$(saida url)
TOKEN=$(aws_texto cognito-idp initiate-auth --client-id "$(saida client_id)" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters "USERNAME=$email,PASSWORD=$senha" --query AuthenticationResult.AccessToken)
export API_URL TOKEN # o k6 lê do ambiente; o token não vai para a linha de comando

echo "== aquecimento"
DURACAO=20s k6 run --quiet carga/pedidos.js >/dev/null
echo "== medição, $(date -u +%FT%TZ)"
DURACAO=60s k6 run --quiet carga/pedidos.js
echo "== fim, $(date -u +%FT%TZ)"
