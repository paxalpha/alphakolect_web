# The scheduler, the relay and the payments worker

Three processes run beside the API, each under systemd with its own database role and its own settings file.

| Service                    | Does                                    | Database role           | Settings     |
| -------------------------- | --------------------------------------- | ----------------------- | ------------ |
| `alphakolect-pilot-jobs`   | runs the scheduled tasks                | `alphakolect_core_jobs` | `jobs.env`   |
| `alphakolect-pilot-relay`  | turns outbox events into notifications  | `alphakolect_platform`  | `relay.env`  |
| `alphakolect-pilot-worker` | talks to the payment provider (**off**) | `alphakolect_worker`    | `worker.env` |

Each refuses to start on another role's address, and ends with status 78, which systemd does not restart.

**Status:** rehearsed on a CI runner's systemd with synthetic settings. _Not installed on any server._

## Restart and health

- A process that dies is restarted after 10 seconds, for as long as it takes: a database that is away does not leave a
  service stopped.
- Each one tells systemd it is alive while it waits between passes. A pass that hangs stops those signals, and systemd
  kills and restarts the process (`WatchdogSec`: 5 minutes, 15 for the worker).
- Health is therefore `systemctl is-active` and `systemctl show -p NRestarts`. Whether the work itself is overdue or
  failing is monitoring's job.

The rehearsal (**Operations** workflow, job _Scheduler, relay and worker_) kills and hangs each service, takes the
database away, gives one the wrong role and searches the journals for passwords. It shortens the watchdog to 15 seconds.
It runs the worker with the fake provider in a test configuration, because payments are off: the worker has not been
run under systemd with a real provider.

## Installing the scheduler and the relay (operator, _not proved here_)

After the API is installed (`docs/mvp/SERVER_DEPLOYMENT.md`):

```sh
cd /opt/alphakolect-pilot/current
N=/opt/alphakolect-pilot/tools/node/bin/node
E=/etc/alphakolect-pilot
$N infrastructure/server/make-secrets.mjs jobs --database-env $E/database.env --out $E/jobs.env
$N infrastructure/server/make-secrets.mjs relay --database-env $E/database.env --out $E/relay.env
chown root:akpilot $E/jobs.env $E/relay.env && chmod 640 $E/jobs.env $E/relay.env
cp infrastructure/server/systemd/later/alphakolect-pilot-{jobs,relay}.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now alphakolect-pilot-jobs alphakolect-pilot-relay
systemctl status alphakolect-pilot-jobs alphakolect-pilot-relay --no-pager
```

**The relay starts held**: it claims nothing until the database owner releases it. Release it when what it would send
has been checked, as the database superuser: `SELECT jobs.relay_release(<epoch in jobs.relay_state>);`. Hold it again
at any time with `SELECT jobs.relay_hold('the reason');`.

**The payments worker is not installed.** Payments are disabled, and turning them on is a separate decision with its own
checks. Its unit and `make-secrets.mjs worker` are kept for that day.
