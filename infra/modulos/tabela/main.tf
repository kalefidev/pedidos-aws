variable "nome" {
  type = string
}

variable "proteger_exclusao" {
  type = bool
}

# Chaves e consultas: docs/adr/0001-tabela-unica.md
resource "aws_dynamodb_table" "esta" {
  name                        = var.nome
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "PK"
  range_key                   = "SK"
  deletion_protection_enabled = var.proteger_exclusao

  # Alimenta o publicador do outbox. Só a imagem nova: a antiga não é usada.
  stream_enabled   = true
  stream_view_type = "NEW_IMAGE"

  ttl {
    attribute_name = "expiraEm"
    enabled        = true
  }

  attribute {
    name = "PK"
    type = "S"
  }
  attribute {
    name = "SK"
    type = "S"
  }
  attribute {
    name = "GSI1PK"
    type = "S"
  }
  attribute {
    name = "GSI1SK"
    type = "S"
  }

  global_secondary_index {
    name            = "GSI1"
    projection_type = "ALL"

    key_schema {
      attribute_name = "GSI1PK"
      key_type       = "HASH"
    }
    key_schema {
      attribute_name = "GSI1SK"
      key_type       = "RANGE"
    }
  }
}

output "nome" {
  value = aws_dynamodb_table.esta.name
}

output "arn" {
  value = aws_dynamodb_table.esta.arn
}

output "stream_arn" {
  value = aws_dynamodb_table.esta.stream_arn
}
