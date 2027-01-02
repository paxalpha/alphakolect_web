# Installing on a shared server

For a small server that already serves other sites: AlmaLinux 9 (x86-64), 2 processors, 2 GB of memory with about half
in use, 2 GB of swap, about 10 GB of free disk. A machine of its own is installed with `STAGING_INSTALL.md` instead.

**Status:** rehearsed in CI (**Shared server** workflow) on a virtual machine of that size, beside stand-in neighbours,
with invented data. **Not proved here:** any real server, a certificate from a certificate authority, a real mail
service, a control panel's own way of managing its web server, and backups kept off the machine.

## What it does to the neighbours

It never stops, edits, restarts or removes another program, site, database or package, and upgrades none: it refuses
instead. It adds:

- Docker CE (only where there is no Docker), for the one database, on `127.0.0.1`. Docker turns forwarding on and sets
  the forwarding policy to DROP: on a machine that already forwards traffic the installer refuses.
- Where Docker is added under firewalld, two firewall files of Docker's own: a `docker` zone and a `docker-forwarding`
  policy. The zones and rules already there are unchanged. `uninstall` removes each with Docker only if it was not there before the install.
- Docker's signing key, added to the keys `rpm` trusts. `uninstall` removes it with Docker; every other key stays.
- Nothing to SELinux: neither `/etc/selinux/config` nor the boot entry is written. It refuses when the file is
  missing, or when SELinux now is not what the next boot will make it, and stops with a warning not to reboot if
  installing Docker changed either.
- Its own folders, accounts (`ak-*`) and `alphakolect-pilot-*` services.
- One file in the web server's configuration folder, only on `publish`.

When the machine runs out of memory, AlphaKolect's processes are killed first and its database next, never a neighbour's.

| Part            | Memory limit |
| --------------- | ------------ |
| Database        | 192 MB       |
| API             | 200 MB       |
| Web             | 200 MB       |
| Scheduled jobs  | 96 MB        |
| Notifications   | 96 MB        |

The limits are ceilings, not what is used: the rehearsal fails when the whole installation, Docker included, adds more
than 850 MB to what the neighbours use. The measured figure is in each run's `RESULT` lines.

## Before

1. A host name pointing at the server, and its certificate and key as files on the server.
2. A mail service and a file, readable by root only, with `SMTP_URL=` and `MAIL_FROM=`. **Mail is tried once.** A
   password or invitation link sent while the mail service is down is lost: the person asks for another.
3. The release archive and its `.sha256` from the release workflow (`RELEASES_AND_STAGING.md`), copied to the server.

## The settings file

No value in it is secret. It is read line by line, never run.

```ini
HOST_NAME=books.example.org
SERVER_ADDRESS=192.0.2.10
ADMIN_EMAIL=admin@example.org
TLS_CERT=/path/to/fullchain.pem
TLS_KEY=/path/to/privkey.pem
MAIL_SETTINGS=/root/alphakolect-mail.env
# The web server already there: its program, the folder it reads sites from, and how to reload it if not "-s reload".
NGINX_BIN=/usr/sbin/nginx
NGINX_CONF_DIR=/etc/nginx/conf.d
NGINX_LOG_DIR=/var/log/nginx
NGINX_RELOAD=
# Public sign-up: closed (the default) or open. See "The first business".
SIGN_UP=closed
# Only if the sites already there listen on one address rather than on all of them.
LISTEN_ADDRESS=
```

`HOME_DIR`, `SETTINGS_DIR`, `BACKUP_DIR`, `WEB_PORT` and `DB_PORT` may be set; their defaults are in `setup-shared.sh`.
The API always uses port 14000.

## Install (operator, as root)

Check the archive **before** taking anything out of it, then take out the installer:

```sh
sha256sum -c alphakolect-v1.0.0.tar.gz.sha256
tar -xzOf alphakolect-v1.0.0.tar.gz release/infrastructure/server/setup-shared.sh > setup-shared.sh
```

```sh
bash setup-shared.sh check   shared.conf alphakolect-v1.0.0.tar.gz   # changes nothing; lists what stands in the way
bash setup-shared.sh install shared.conf alphakolect-v1.0.0.tar.gz   # answers only on this machine
bash setup-shared.sh publish shared.conf                             # answers for the host name
```

The checksum shows a damaged or altered archive. It does not show that both files are the ones the workflow made:
compare the checksum with the one in the workflow run.

`check` and `install` ask dnf what installing Docker would do. If it would upgrade, downgrade, replace or remove any
package already there (a server with updates pending), they refuse and name the packages: the server's owner updates
those first, as a decision of their own. A name with an IPv6 address is refused: the site listens on IPv4 only.

`publish` refuses a name that another file of the web server answers for, and a `HOST_NAME` other than the one
installed. A publish that fails leaves the site file as it was.

`publish` asks the web server to test its configuration, reloads it, and asks for the name. If either fails, what
was there before is put back. **The way back:** `bash setup-shared.sh unpublish shared.conf`.

A control panel may rewrite its web server's folder. _Not proved here:_ after any change in the panel, check the site.

Alerts are not sent until a destination is put in `/etc/alphakolect-pilot/monitor.env` and `install` is run again
(`MONITORING.md`).

## The first business

Public sign-up has no check against robots yet, so the published site answers **403** to it unless `SIGN_UP=open`. To
register the one business, in this order:

1. Put `SIGN_UP=open` in the settings file and run `bash setup-shared.sh publish shared.conf`.
2. Register the business on the site's sign-up page.
3. Put `SIGN_UP=closed` back and run `publish` again.
4. Check it is closed; this must print `403`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://books.example.org/v1/auth/signup
```

Signing in, invitations, password reset and email confirmation work while it is closed. The sign-up page itself still
shows; sending it is refused.

## In the place of another site

The installer refuses a name that another site on the server answers for. `replace-site.sh` takes that site off the name,
installs, publishes and checks. On any failure it puts the old site back by itself. Only the old site's one web server
file is moved: its programs, database and files stay. **The name is off the air while the installation runs.**

Rehearsed in CI (**Replace a site** workflow) in a container, with the installation itself left out. _Not proved here:_
any real server, and how long a real installation keeps the name off the air. Back up the old application first.

```ini
OLD_SITE=/etc/nginx/conf.d/oldsite.conf
# sha256sum of that file, so that one changed since it was read is not moved.
OLD_SITE_SHA256=
INSTALLER=/root/alphakolect/setup-shared.sh
INSTALLER_SHA256=
INSTALLER_SETTINGS=/root/alphakolect/shared.conf
ARCHIVE=/root/alphakolect/alphakolect-v1.0.0.tar.gz
KEEP_DIR=/root/alphakolect/old-site
# The folder in which the certificate's renewals put their answers now.
ACME_WEBROOT=/var/www/acme
```

```sh
bash replace-site.sh check replace.conf   # changes nothing
bash replace-site.sh go    replace.conf
bash replace-site.sh back  replace.conf   # the old site answers again; the new one stays installed, unpublished
```

It also answers for `www.` by leading to the name without it, and keeps certificate renewals working for both. What was
entered in the new application stays there after `back`, and is not carried to the old one.

## Backups

A nightly encrypted copy is written to the backup folder, 35 are kept, and `install` takes the first one. **These are on
the same disk as the records.** Set up off-machine copies before the first real record (`CONTINUOUS_RECOVERY.md`; its
memory use beside neighbours is _not proved here_). Keep `/etc/alphakolect-pilot/backup.key` in the lead's password
manager: without it no copy can be read. Restore is in `OPERATIONS_RUNBOOK.md` section 1.

## Upgrade and go back

```sh
bash setup-shared.sh upgrade shared.conf alphakolect-v1.1.0.tar.gz
```

It takes a backup, applies the new migrations, changes the release, checks it, and keeps only that release and the one
before. To go back:

```sh
bash /opt/alphakolect-pilot/current/infrastructure/server/releases.sh rollback
```

A release is not put back over a migration that is not stated safe for it (`RELEASES_AND_STAGING.md`).

## Uninstall

The settings file must name the folders the installation was made with, or nothing is removed. `SETTINGS_DIR` and
`BACKUP_DIR` must not exist before the first install: they are removed whole. After an uninstall that keeps the records,
the next install looks at the machine afresh, and `uninstall --delete-data` removes the kept records without installing.

```sh
bash setup-shared.sh uninstall shared.conf                 # keeps the database, the keys and the backups
bash setup-shared.sh uninstall shared.conf --delete-data   # removes them too; this cannot be undone
```

Docker is removed only if this installer brought it and nothing else is in it by then.

## What is off

No mail catcher is installed. Payments are disabled in the API's settings. Loans and investments are off for every
business until an operator switches one on, and the overdue restriction task is disabled; both are the release's own
defaults in the database, which the installer does not touch.
