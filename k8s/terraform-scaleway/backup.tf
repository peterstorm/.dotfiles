locals {
  # The bucket's region and name, shared with the node's nightly dump (machines/scaleway/backup.nix
  # reads the same file).
  backup = jsondecode(file("${path.module}/../../machines/scaleway/backup.json"))
}

# The copy that survives losing Amsterdam. The managed instance's own automated backups are block
# snapshots, which Scaleway keeps in the instance's region only; this bucket is in another EU region
# and receives a nightly pg_dump, already encrypted to the operators' age keys.
resource "scaleway_object_bucket" "database_backups" {
  name   = local.backup.bucket
  region = local.backup.region

  # The node's key may write objects but not delete them; versioning keeps an overwrite from being a
  # delete in disguise.
  versioning {
    enabled = true
  }

  # 14 days, like the snapshots. An expired object becomes a noncurrent version, removed 14 days later:
  # a dump is gone after 28 days at the latest.
  lifecycle_rule {
    id      = "expire-dumps"
    enabled = true

    expiration {
      days = 14
    }

    noncurrent_version_expiration {
      noncurrent_days = 14
    }

    abort_incomplete_multipart_upload_days = 1
  }

  lifecycle {
    prevent_destroy = true

    precondition {
      condition     = local.backup.region != var.region
      error_message = "machines/scaleway/backup.json must name a region other than the database's (var.region)."
    }
  }
}
