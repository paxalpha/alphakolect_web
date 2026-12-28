# PostgreSQL 16 with pgBackRest, for continuous recovery (docs/operations/CONTINUOUS_RECOVERY.md). The package comes from
# the PostgreSQL project's own apt repository, which the base image already configures.
FROM postgres:16
RUN apt-get update \
  && apt-get install -y --no-install-recommends pgbackrest ca-certificates curl openssl \
  && rm -rf /var/lib/apt/lists/* \
  && pgbackrest version
COPY removal-record.sh /usr/local/bin/removal-record
RUN chmod 755 /usr/local/bin/removal-record
