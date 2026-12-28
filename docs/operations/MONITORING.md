# Monitoring and alerts

A small program looks at the server once a minute and tells a person what is new, still wrong after six hours, or
resolved, by **webhook and/or email**. It reads counts, ages and states only: nothing it sends holds a customer's
details or a secret.

**Status:** rehearsed in CI with a local webhook and mail server. _Not installed anywhere, and no real destination has
received an alert._

## What is watched

| Alert                      | Told when                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------- |
| API, web, a service down   | three looks in a row                                                               |
| Database                   | it does not answer, three looks in a row                                           |
| Continuous recovery        | archiving off; no WAL in the store for 5 minutes or the last attempt failed        |
| Base backup / daily backup | none readable, or the newest is over 26 hours old                                  |
| Record of removals | with archiving expected: never written, or not written for 15 minutes |
| Removal waiting | with archiving expected: a removal not recorded off the machine for 10 minutes |
| Disk                       | 80% full                                                                           |
| Certificate                | under 14 days left                                                                 |
| Scheduler                  | a task that is switched on is 15 minutes overdue                                   |
| Outbox                     | any dead event; the relay held                                                     |
| A task asking for a person | the audit purge is due, or a purge report copy is awaited                          |
| Failures in a row          | a scheduled task failed 3 times, or a service logged 3 errors within 10 minutes    |
| Activity record, sign-in   | a record could not be written; a sign-in, refresh or second-factor request got 500 |

To keep a quiet database sending, each look writes a few bytes to the log that is archived; so five minutes of silence
means a fault.

## Where alerts go (the owner fills this in)

`/etc/alphakolect-pilot/monitor.env`, from `infrastructure/server/monitor.env.example`. **Set at least one
destination**: with none, the unit fails instead of losing the alert.

- `ALERT_WEBHOOK_URL`: a channel people read, on their phones.
- `ALERT_EMAIL_TO`, `ALERT_EMAIL_FROM`, `ALERT_SMTP_URL`: an inbox someone answers. Use a different mail provider or
  account from the application's if you can, so one fault does not silence both.
- `HEARTBEAT_URL`: an outside "dead man's switch" service. **A monitor on the server cannot report that the server is
  down**: this can, and should page a person when the signal stops. Add an outside check of the public address too.

## Installing (operator, _not proved here_)

```sh
cd /opt/alphakolect-pilot/current
E=/etc/alphakolect-pilot
install -m 600 infrastructure/server/monitor.env.example $E/monitor.env
# edit $E/monitor.env: the destinations, MONITOR_TLS_NAME, and the services that are installed
cp infrastructure/server/systemd/later/alphakolect-pilot-monitor.{service,timer} /etc/systemd/system/
bash infrastructure/server/accounts.sh      # the monitor's account, which reads monitor.env and no other file
systemctl daemon-reload
systemctl start alphakolect-pilot-monitor && journalctl -u alphakolect-pilot-monitor -n 20 --no-pager
systemctl enable --now alphakolect-pilot-monitor.timer
```

Then **prove it reaches a person**: stop the web service for four minutes, and confirm the alert and the "resolved"
message arrive on the owner's own phone. Do this before the first real record.

## Proving that an alert reaches a person

One command, on the server, after `monitor.env` is filled in and again whenever a destination changes:

```sh
sudo -u ak-monitor /opt/alphakolect-pilot/tools/node/bin/node --env-file=/etc/alphakolect-pilot/monitor.env /opt/alphakolect-pilot/current/infrastructure/server/monitor.mjs --test-alert
```

It sends a test to every destination set, each with its own code, and waits up to 15 minutes. The person who receives
them types the codes back. Only then does it print `CONFIRMED`, with the time: copy that line into the release record. A
wrong or missing code ends in `NOT CONFIRMED`.

## When an alert arrives

| It says                     | Look at                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| not running, does not answer | `systemctl status <unit>`, `journalctl -u <unit> -n 100`                                 |
| no WAL has reached          | `recovery.sh info`, the database's log, the store's status page. Data is at risk now.    |
| NOT archiving               | the database was started without `recovery.sh up`: start it with it                      |
| disk full                   | `df -h`; old releases, backups and the `aside` volume after a restore                    |
| scheduler overdue           | `journalctl -u alphakolect-pilot-jobs`                                                   |
| dead events                 | `docs/operations/BACKGROUND_SERVICES.md`; the event's `error_code`                       |
| has failed 3 times in a row | the platform team's "Background work" screen, or `last_error_code` in `jobs.schedules` |
| activity record not written | treat as a security matter: the action happened without its record                       |

## Logs

The API logs a request's id, method, matched route and status, never an address, a header or the path as sent. The
proxy logs method, path and status, with no address, user agent or query string. The rehearsal plants a marker in
passwords, addresses, tokens, cookies and query strings and finds it in no journal, database log or alert. Not covered:
the web app's own log under real use, the proxy's error log (nginx writes the caller's address in some errors and its
format cannot be changed), and the server's SSH and system logs.

The proxy writes no error message about a request: nginx would put the caller's address and request line in it, so its
error log is set to `emerg` for the pilot's site, and both of the site's server blocks use the access log format without
addresses. A request that failed shows there as 4xx or 5xx, and the API's log says why. **Not covered:** the server's
own shared nginx logs for connections that never reach the pilot's site, and another proxy (the Caddy example).

