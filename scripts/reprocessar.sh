#!/usr/bin/env bash
# Reenvia o que falhou, depois de corrigida a causa. Repetir é seguro: os consumidores são idempotentes.
# Uso: scripts/reprocessar.sh estoque|notificacao   devolve as mensagens da DLQ à fila de origem
#      scripts/reprocessar.sh outbox                publica de novo os eventos parados no outbox
set -euo pipefail
export AWS_REGION=us-east-2 AWS_PAGER=
prefixo=pedidos-aws-demo

aws_texto() { aws "$@" --output text | tr -d '\r'; }
url_da_fila() { aws_texto sqs get-queue-url --queue-name "$prefixo-$1" --query QueueUrl; }

case "${1:-}" in
  estoque | notificacao)
    dlq=$(url_da_fila "$1-dlq")
    arn=$(aws_texto sqs get-queue-attributes --queue-url "$dlq" --attribute-names QueueArn --query Attributes.QueueArn)
    # Devagar, para não disputar as poucas Lambdas da conta com a API.
    aws_texto sqs start-message-move-task --source-arn "$arn" --max-number-of-messages-per-second 5 >/dev/null
    echo "devolvendo as mensagens de $prefixo-$1-dlq para $prefixo-$1"
    ;;
  outbox)
    # O aviso na DLQ do publicador não traz o evento; quem manda é o outbox.
    ids=$(aws_texto dynamodb query --table-name "$prefixo" --consistent-read \
      --key-condition-expression 'PK = :o' --expression-attribute-values '{":o":{"S":"OUTBOX"}}' \
      --query 'Items[].SK.S')
    total=0
    for id in $ids; do
      # Tocar no item gera um novo registro no Stream. A condição não recria o que acabou de ser publicado.
      if erro=$(aws dynamodb update-item --table-name "$prefixo" \
        --key "{\"PK\":{\"S\":\"OUTBOX\"},\"SK\":{\"S\":\"$id\"}}" \
        --update-expression 'SET reenviadoEm = :agora' --condition-expression 'attribute_exists(PK)' \
        --expression-attribute-values "{\":agora\":{\"S\":\"$(date -u +%FT%TZ)\"}}" 2>&1); then
        total=$((total + 1))
      elif [[ "$erro" != *ConditionalCheckFailed* ]]; then
        echo "$erro" >&2
        exit 1
      fi
    done
    echo "$total evento(s) reenviado(s)"
    aws sqs purge-queue --queue-url "$(url_da_fila publicar-eventos-dlq)"
    ;;
  *)
    sed -n '3,4s/^# *//p' "$0" >&2
    exit 2
    ;;
esac
