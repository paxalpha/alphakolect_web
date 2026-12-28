#!/usr/bin/env bash
# CI ONLY, sourced by rehearse-recovery.sh and rehearse-monitoring.sh once the stand-in store runs: the accounts and
# buckets a real store's owner makes by hand (CONTINUOUS_RECOVERY.md). Two keys, neither the store's own: the backups'
# key owns the backups' bucket and has no right in the record's; the record's key may write and read the record's bucket,
# which has versioning and Object Lock, and delete nothing there. Needs `compose` and the rehearsal's settings.

store_setting() { sed -n "s/^$1=//p" "$ALPHAKOLECT_ETC/recovery.env"; }
as_store_owner() { # an aws command
  AWS_ACCESS_KEY_ID=$(store_setting REHEARSAL_STORE_KEY) AWS_SECRET_ACCESS_KEY=$(store_setting REHEARSAL_STORE_SECRET) \
    AWS_DEFAULT_REGION=us-east-1 aws --endpoint-url https://localhost:7070 --ca-bundle "$REHEARSAL_CERTS/store.crt" "$@"
}
store_admin() {
  compose exec -T -e SSL_CERT_FILE=/certs/store.crt recovery-store versitygw admin \
    --access "$(store_setting REHEARSAL_STORE_KEY)" --secret "$(store_setting REHEARSAL_STORE_SECRET)" \
    --endpoint-url https://recovery-store:7070 "$@"
}
record_bucket_made() { # <name>: versioned, with Object Lock, open to the record's key to write and read only
  as_store_owner s3api create-bucket --bucket "$1" --object-lock-enabled-for-bucket >/dev/null
  as_store_owner s3api put-bucket-versioning --bucket "$1" --versioning-configuration Status=Enabled
  local policy
  policy=$(mktemp)
  cat >"$policy" <<POLICY
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow", "Principal": "record-key",
    "Action": ["s3:ListBucket", "s3:ListBucketVersions", "s3:GetObject", "s3:GetObjectVersion", "s3:PutObject",
               "s3:PutObjectRetention", "s3:GetObjectRetention"],
    "Resource": ["arn:aws:s3:::$1", "arn:aws:s3:::$1/*"] },
  { "Effect": "Deny", "Principal": "record-key",
    "Action": ["s3:DeleteObject", "s3:DeleteObjectVersion", "s3:BypassGovernanceRetention"],
    "Resource": "arn:aws:s3:::$1/*" } ] }
POLICY
  as_store_owner s3api put-bucket-policy --bucket "$1" --policy "file://$policy"
  rm -f "$policy"
}

for _ in $(seq 1 60); do as_store_owner s3api list-buckets >/dev/null 2>&1 && break; sleep 1; done
store_admin create-user --access backup-key --secret "$(store_setting RECOVERY_S3_KEY_SECRET)" --role user >/dev/null
store_admin create-user --access record-key --secret "$(store_setting RECORD_S3_KEY_SECRET)" --role user >/dev/null
as_store_owner s3api create-bucket --bucket pilot-recovery >/dev/null
store_admin change-bucket-owner --bucket pilot-recovery --owner backup-key >/dev/null
record_bucket_made pilot-removals
