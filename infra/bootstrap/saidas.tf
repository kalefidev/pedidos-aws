output "bucket_estado" {
  value = aws_s3_bucket.estado.bucket
}

output "papel_deploy_arn" {
  value = aws_iam_role.deploy.arn
}
