// Monitoring and alerts for the pilot server (docs/operations/MONITORING.md). Run once a minute by
// alphakolect-pilot-monitor.timer; settings in the environment (monitor.env.example). It looks, decides what is new,
// still failing or resolved, and tells a person by webhook or email. It reads counts, ages and states only: nothing it
// sends or prints holds a customer's details or a secret.
//
//   node infrastructure/server/monitor.mjs                # one look
//   node infrastructure/server/monitor.mjs --test-alert   # send a test, and wait for a person to type its code
//   node infrastructure/server/monitor.mjs --collect      # as root: write what only Docker can say to MONITOR_FACTS_FILE
import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { connect } from 'node:tls';
import { fileURLToPath } from 'node:url';

const HOUR = 3600;
const DAY = 24 * HOUR;

export function settingsFrom(env) {
  const number = (name, fallback) => {
    const value = Number(env[name] || fallback);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number`);
    return value;
  };
  const list = (name, fallback) =>
    (env[name] ?? fallback)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  return {
    name: env.MONITOR_NAME || 'alphakolect-pilot',
    units: list('MONITOR_UNITS', 'alphakolect-pilot-api,alphakolect-pilot-web'),
    apiUrl: env.MONITOR_API_URL ?? 'http://127.0.0.1:14000/v1/health',
    webUrl: env.MONITOR_WEB_URL ?? 'http://127.0.0.1:13000/',
    container: env.MONITOR_DB_CONTAINER ?? 'alphakolect-pilot-postgres',
    diskPaths: list('MONITOR_DISK_PATHS', '/'),
    diskPercent: number('MONITOR_DISK_PERCENT', 80),
    tlsName: env.MONITOR_TLS_NAME ?? '',
    tlsAddress: env.MONITOR_TLS_ADDRESS || '127.0.0.1',
    tlsPort: number('MONITOR_TLS_PORT', 443),
    certDays: number('MONITOR_CERT_DAYS', 14),
    backupDir: env.MONITOR_BACKUP_DIR ?? '/var/backups/alphakolect-pilot',
    backupHours: number('MONITOR_BACKUP_HOURS', 26),
    recordFile: env.MONITOR_RECORD_FILE ?? '/var/lib/alphakolect-recovery/recorded-at',
    recordSeconds: number('MONITOR_RECORD_SECONDS', 900),
    removalSeconds: number('MONITOR_REMOVAL_SECONDS', 600),
    archiving: (env.MONITOR_EXPECT_ARCHIVING || 'yes') !== 'no',
    archiveSeconds: number('MONITOR_ARCHIVE_SECONDS', 300),
    overdueSeconds: number('MONITOR_OVERDUE_SECONDS', 900),
    errorsInARow: number('MONITOR_ERRORS', 3),
    windowSeconds: number('MONITOR_WINDOW_SECONDS', 600),
    failuresBeforeAlert: number('MONITOR_FAILURES_BEFORE_ALERT', 3),
    repeatSeconds: number('MONITOR_REPEAT_HOURS', 6) * HOUR,
    webhook: env.ALERT_WEBHOOK_URL ?? '',
    emailTo: list('ALERT_EMAIL_TO', ''),
    emailFrom: env.ALERT_EMAIL_FROM ?? '',
    smtpUrl: env.ALERT_SMTP_URL ?? '',
    heartbeat: env.HEARTBEAT_URL ?? '',
    factsFile: env.MONITOR_FACTS_FILE ?? '',
    confirmSeconds: number('ALERT_CONFIRM_SECONDS', 900),
    stateDir: env.STATE_DIRECTORY || env.MONITOR_STATE_DIR || '/var/lib/alphakolect-pilot-monitor',
  };
}

const has = (settings, service) => settings.units.some((unit) => unit.endsWith(`-${service}`));
const hours = (seconds) => `${(seconds / HOUR).toFixed(1)} h`;

/**
 * What is wrong, from what was seen. Each problem has a stable id and a sentence; `steady` ones are conditions that can
 * blink (a restart, a slow answer) and are only told after several looks in a row.
 */
export function evaluate(facts, settings) {
  const problems = [];
  const add = (id, text, steady = false) => problems.push({ id, text, steady });

  for (const unit of facts.inactiveUnits) add(`unit:${unit}`, `${unit} is not running`, true);
  if (facts.api !== 200) add('api', `the API does not answer (${facts.api || 'no connection'})`, true);
  if (!facts.web || facts.web >= 500)
    add('web', `the web app does not answer (${facts.web || 'no connection'})`, true);

  // Not steady: the age it is told by already allows for several missed writings.
  if (settings.archiving && facts.removalRecordAge === null)
    add('removal-record', 'the record of removals has never been written to the off-machine store');
  else if (settings.archiving && facts.removalRecordAge > settings.recordSeconds)
    add('removal-record', `the record of removals was last written ${hours(facts.removalRecordAge)} ago`);

  const db = facts.database;
  if (!db) add('database', 'the database does not answer', true);
  else {
    if (settings.archiving) {
      if (db.archive_mode !== 'on')
        add(
          'archive-off',
          'the database is NOT archiving: a failure now loses everything since the last daily backup',
        );
      else if (db.archive_failing || db.archive_age === null || db.archive_age > settings.archiveSeconds)
        add(
          'archive',
          `no WAL has reached the off-machine store for ${db.archive_age === null ? 'ever' : `${Math.round(db.archive_age)} s`}${db.archive_failing ? ', and the last attempt failed' : ''}`,
        );
      if (db.archive_mode === 'on') {
        if (facts.baseBackupAge === null)
          add('base-backup', 'the off-machine store holds no readable base backup');
        else if (facts.baseBackupAge > settings.backupHours * HOUR)
          add('base-backup', `the newest base backup in the store is ${hours(facts.baseBackupAge)} old`);
      }
    }
    if (settings.archiving && db.removal_waiting > settings.removalSeconds)
      add(
        'removal-waiting',
        `a removal has waited ${Math.round(db.removal_waiting / 60)} minutes to be recorded off this machine, and is not final`,
      );
    if (has(settings, 'jobs') && db.overdue > settings.overdueSeconds)
      add('scheduler', `the scheduler is ${Math.round(db.overdue / 60)} minutes overdue`);
    if (db.dead_events > 0)
      add('dead-events', `${db.dead_events} outbox event(s) are dead and will not be retried`);
    if (has(settings, 'relay') && db.relay === 'held')
      add('relay-held', 'the relay is held: nothing is being sent');
    for (const task of db.attention) add(`attention:${task}`, `the scheduled task ${task} asks for a person`);
    for (const [task, times] of Object.entries(db.failing))
      if (times >= settings.failuresBeforeAlert)
        add(`task-failing:${task}`, `the scheduled task ${task} has failed ${times} times in a row`);
  }

  for (const disk of facts.disks)
    if (disk.percent >= settings.diskPercent)
      add(`disk:${disk.path}`, `the disk at ${disk.path} is ${disk.percent}% full`);
  if (settings.tlsName) {
    if (facts.certDaysLeft === null)
      add('certificate', `no certificate could be read for ${settings.tlsName}`, true);
    else if (facts.certDaysLeft < settings.certDays)
      add('certificate', `the certificate for ${settings.tlsName} ends in ${facts.certDaysLeft} day(s)`);
  }
  if (
    settings.backupDir &&
    (facts.dailyBackupAge === null || facts.dailyBackupAge > settings.backupHours * HOUR)
  )
    add(
      'daily-backup',
      facts.dailyBackupAge === null
        ? 'there is no daily backup file'
        : `the newest daily backup is ${hours(facts.dailyBackupAge)} old`,
    );

  for (const [unit, log] of Object.entries(facts.logs)) {
    if (log.auditFailures > 0)
      add(`audit:${unit}`, `${unit}: ${log.auditFailures} activity record(s) could not be written`);
    if (log.signInErrors > 0)
      add(`sign-in:${unit}`, `${unit}: ${log.signInErrors} sign-in request(s) failed with a server error`);
    if (log.errors >= settings.errorsInARow)
      add(`errors:${unit}`, `${unit} logged ${log.errors} errors in the last minutes`);
  }
  return problems;
}

/** Counts what matters in a service's recent journal lines (the API's and the workers' JSON logs). */
export function readLog(lines) {
  const counts = { errors: 0, auditFailures: 0, signInErrors: 0 };
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (entry.level >= 50) counts.errors += 1;
    if (/"audit_(denial_)?write_failure"/.test(line)) counts.auditFailures += 1;
    // A request line names the contract route it matched, never the path as sent (apps/api/src/platform/logger.ts).
    if (entry.res?.statusCode >= 500 && String(entry.route ?? '').startsWith('/v1/auth/'))
      counts.signInErrors += 1;
  }
  return counts;
}

/**
 * Given what was told before, what to tell now: new problems, ones still there after the repeat time, and ones gone.
 * Returns the messages and the state to keep if they are delivered.
 */
export function decide(problems, state, now, settings) {
  const next = {};
  const fresh = [];
  const still = [];
  for (const problem of problems) {
    const before = state[problem.id] ?? { seen: 0, told: 0 };
    const seen = before.seen + 1;
    let { told } = before;
    if (!problem.steady || seen >= settings.failuresBeforeAlert) {
      if (!told) fresh.push(problem);
      else if (now - told >= settings.repeatSeconds) still.push(problem);
      if (!told || now - told >= settings.repeatSeconds) told = now;
    }
    next[problem.id] = { seen, told, text: problem.text };
  }
  const resolved = Object.entries(state)
    .filter(([id, before]) => before.told && !next[id])
    .map(([id, before]) => ({ id, text: before.text }));
  const lines = [
    ...fresh.map((p) => `PROBLEM: ${p.text}`),
    ...still.map((p) => `STILL: ${p.text}`),
    ...resolved.map((p) => `RESOLVED: ${p.text}`),
  ];
  return { lines, state: next };
}

// ── looking ──────────────────────────────────────────────────────────────────────────────────────────────────────

const run = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024, ...options });

async function status(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'manual' });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

// The tick writes a little WAL, so that an idle database still sends a segment each minute and silence means a fault.
const FACTS = `
SELECT pg_logical_emit_message(false, 'alphakolect-monitor', 'tick') \\g /dev/null
SELECT json_build_object(
  'archive_mode', current_setting('archive_mode'),
  'archive_age', extract(epoch FROM now() - a.last_archived_time),
  'archive_failing', coalesce(a.last_failed_time > coalesce(a.last_archived_time, '-infinity'), false),
  -- A task that is switched off is never run, so it is never late.
  'overdue', (SELECT coalesce(max(extract(epoch FROM now() - s.next_run_at)), 0)
                FROM jobs.schedules s JOIN jobs.task_catalog c ON c.task = s.task WHERE c.enabled),
  'attention', (SELECT coalesce(json_agg(task ORDER BY task), '[]') FROM jobs.schedules
                 WHERE last_result ->> 'outcome' IN ('purge_due', 'copy_awaited', 'copy_waiting')),
  'dead_events', (SELECT count(*) FROM jobs.outbox_events WHERE state = 'dead'),
  -- Read through JSON, so that a database from before failures were counted still answers.
  'failing', (SELECT coalesce(json_object_agg(f.task, f.times), '{}')
                FROM (SELECT s.task, (to_jsonb(s) ->> 'consecutive_failures')::int AS times FROM jobs.schedules s) f
               WHERE f.times > 0),
  'relay', (SELECT state FROM jobs.relay_state WHERE id = 1),
  -- How long the oldest removal has waited for its record off this machine. Read through JSON, so that a database from
  -- before removals were marked still answers.
  'removal_waiting', (SELECT coalesce(extract(epoch FROM now() - min(c.anonymised_at))::int, 0)
                        FROM customers.customers c
                       WHERE c.status = 'anonymised' AND to_jsonb(c) -> 'removal_recorded_at' = 'null'::jsonb)
) FROM pg_stat_archiver a;
`;

function databaseFacts(settings) {
  const result = run(
    'docker',
    [
      'exec',
      '-i',
      settings.container,
      'psql',
      '-XqAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'alphakolect',
      '-d',
      'alphakolect',
    ],
    { input: FACTS },
  );
  if (result.status !== 0) return null;
  return JSON.parse(result.stdout.trim().split('\n').at(-1));
}

function baseBackupAge(settings, now) {
  const result = run('docker', [
    'exec',
    '-u',
    'postgres',
    settings.container,
    'pgbackrest',
    '--stanza=alphakolect',
    '--output=json',
    'info',
  ]);
  if (result.status !== 0) return null;
  const stops = JSON.parse(result.stdout)
    .flatMap((stanza) => stanza.backup ?? [])
    .map((b) => b.timestamp.stop);
  return stops.length ? now - Math.max(...stops) : null;
}

function dailyBackupAge(settings, now) {
  if (!settings.backupDir || !existsSync(settings.backupDir)) return null;
  const times = readdirSync(settings.backupDir)
    .filter((name) => name.endsWith('.dump.enc'))
    .map((name) => statSync(join(settings.backupDir, name)).mtimeMs / 1000);
  return times.length ? now - Math.max(...times) : null;
}

// How long since recovery.sh last found the store holding the record of removals that the database calls for.
function recordAge(settings, now) {
  return existsSync(settings.recordFile) ? now - statSync(settings.recordFile).mtimeMs / 1000 : null;
}

function diskUse(path) {
  const s = statfsSync(path);
  // As df shows it: of what an ordinary user can use.
  const used = s.blocks - s.bfree;
  return { path, percent: Math.ceil((used / (used + s.bavail)) * 100) };
}

function certificateDaysLeft(settings) {
  return new Promise((resolve) => {
    const socket = connect(
      // Only the date is read here; whether callers accept the certificate is the web check's business elsewhere.
      {
        host: settings.tlsAddress,
        port: settings.tlsPort,
        servername: settings.tlsName,
        rejectUnauthorized: false,
      },
      () => {
        const until = Date.parse(socket.getPeerCertificate().valid_to ?? '');
        socket.end();
        resolve(Number.isNaN(until) ? null : Math.floor((until - Date.now()) / (DAY * 1000)));
      },
    );
    socket.setTimeout(5_000, () => socket.destroy(new Error('timeout')));
    socket.on('error', () => resolve(null));
  });
}

function unitLog(unit, settings) {
  const result = run('journalctl', [
    '-u',
    unit,
    '--since',
    `-${settings.windowSeconds}s`,
    '-o',
    'cat',
    '--no-pager',
    '-n',
    '5000',
  ]);
  return readLog(result.status === 0 ? result.stdout.split('\n') : []);
}

// What can be read only through Docker: counts and ages, nothing about anybody.
function fromContainer(settings, now) {
  // An empty or odd answer from Docker is no answer, not a reason to tell nobody anything.
  const attempt = (read) => {
    try {
      return read(settings, now);
    } catch {
      process.stderr.write('what Docker printed could not be read\n');
      return null;
    }
  };
  const database = attempt(databaseFacts);
  const baseBackup = settings.archiving && database?.archive_mode === 'on' ? attempt(baseBackupAge) : null;
  return { at: now, database, baseBackupAge: baseBackup };
}

/** What --collect wrote. A file that is missing, unreadable or old counts as a database that does not answer. */
export function collected(file, now) {
  const nothing = { at: now, database: null, baseBackupAge: null };
  try {
    const facts = JSON.parse(readFileSync(file, 'utf8'));
    return now - facts.at <= 300 ? facts : nothing;
  } catch {
    return nothing;
  }
}

async function look(settings, now) {
  const { database, baseBackupAge: baseBackup } = settings.factsFile
    ? collected(settings.factsFile, now)
    : fromContainer(settings, now);
  return {
    inactiveUnits: settings.units.filter(
      (unit) => run('systemctl', ['is-active', '--quiet', unit]).status !== 0,
    ),
    api: await status(settings.apiUrl),
    web: await status(settings.webUrl),
    database,
    baseBackupAge: baseBackup,
    dailyBackupAge: dailyBackupAge(settings, now),
    removalRecordAge: recordAge(settings, now),
    disks: settings.diskPaths.map(diskUse),
    certDaysLeft: settings.tlsName ? await certificateDaysLeft(settings) : null,
    logs: Object.fromEntries(settings.units.map((unit) => [unit, unitLog(unit, settings)])),
  };
}

// ── telling ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A value inside curl's --config file, which is read from standard input so that no secret is in the arguments. */
const quoted = (value) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

function curl(lines) {
  return (
    run('curl', ['--silent', '--show-error', '--fail', '--max-time', '20', '--config', '-'], {
      input: `${lines.join('\n')}\n`,
    }).status === 0
  );
}

function sendWebhook(settings, text) {
  return curl([
    `url = ${quoted(settings.webhook)}`,
    'header = "content-type: application/json"',
    `data = ${quoted(JSON.stringify({ text }))}`,
  ]);
}

function sendEmail(settings, subject, text) {
  const url = new URL(settings.smtpUrl);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  url.username = '';
  url.password = '';
  const message = [
    `From: ${settings.emailFrom}`,
    `To: ${settings.emailTo.join(', ')}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
    '',
  ].join('\r\n');
  const file = join(settings.stateDir, 'message.eml');
  writeFileSync(file, message, { mode: 0o600 });
  return curl([
    `url = ${quoted(url.toString())}`,
    `mail-from = ${quoted(/<([^>]+)>/.exec(settings.emailFrom)?.[1] ?? settings.emailFrom)}`,
    ...settings.emailTo.map((to) => `mail-rcpt = ${quoted(to)}`),
    ...(user ? [`user = ${quoted(`${user}:${password}`)}`] : []),
    // A real provider's submission port: never a password over an unencrypted connection.
    ...(user && url.protocol === 'smtp:' ? ['ssl-reqd'] : []),
    `upload-file = ${quoted(file)}`,
  ]);
}

/** True when a person was reached by at least one of the destinations set. */
function tell(settings, lines) {
  const subject = `[${settings.name}] ${lines[0]}`;
  const text = `${settings.name}\n\n${lines.join('\n')}\n\nSee docs/operations/MONITORING.md.`;
  let reached = false;
  if (settings.webhook) {
    if (sendWebhook(settings, text)) reached = true;
    else process.stderr.write('the alert webhook could not be reached\n');
  }
  if (settings.emailTo.length && settings.smtpUrl && settings.emailFrom) {
    if (sendEmail(settings, subject, text)) reached = true;
    else process.stderr.write('the alert email could not be sent\n');
  }
  return reached;
}

/**
 * An alert is only proved to work when a person has seen it: each destination is sent its own code, which is never shown
 * here, and the command succeeds only when the codes are typed back.
 */
async function testAlert(settings) {
  const folder = mkdtempSync(join(tmpdir(), 'alert-test-'));
  const give = (message) => {
    rmSync(folder, { recursive: true, force: true });
    process.stderr.write(`NOT CONFIRMED: ${message}\n`);
    process.exit(1);
  };
  const destinations = [];
  if (settings.webhook) destinations.push(['webhook', (text) => sendWebhook(settings, text)]);
  if (settings.emailTo.length && settings.smtpUrl && settings.emailFrom)
    destinations.push([
      'email',
      (text) => sendEmail({ ...settings, stateDir: folder }, `[${settings.name}] TEST of the alerts`, text),
    ]);
  if (!destinations.length) give('no destination is set in monitor.env');
  const sent = destinations.map(([name, send]) => {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const text = `${settings.name}\n\nTEST of the alerts: nothing is wrong. Confirm on the server with the code ${code}`;
    if (!send(text)) give(`the test could not be sent by ${name}`);
    return [name, code];
  });
  const timer = setTimeout(() => give('no code was typed in time'), settings.confirmSeconds * 1000);
  const reader = createInterface({ input: process.stdin });
  const typed = reader[Symbol.asyncIterator]();
  for (const [name, code] of sent) {
    process.stdout.write(`Type the code that arrived by ${name}: `);
    const { value, done } = await typed.next();
    if (done || value.trim() !== code) give(`that is not the code sent by ${name}`);
  }
  clearTimeout(timer);
  reader.close();
  rmSync(folder, { recursive: true, force: true });
  const names = sent.map(([name]) => name).join(' and ');
  process.stdout.write(
    `\nCONFIRMED ${new Date().toISOString()}: a person received the test alert by ${names}\n`,
  );
}

function collect(settings) {
  mkdirSync(dirname(settings.factsFile), { recursive: true, mode: 0o755 });
  // Gone first: if this collection fails, the look must not read the one before as this one.
  rmSync(settings.factsFile, { force: true });
  const facts = fromContainer(settings, Math.floor(Date.now() / 1000));
  writeFileSync(`${settings.factsFile}.new`, JSON.stringify(facts), { mode: 0o644 });
  renameSync(`${settings.factsFile}.new`, settings.factsFile);
}

async function main() {
  const settings = settingsFrom(process.env);
  const now = Math.floor(Date.now() / 1000);
  mkdirSync(settings.stateDir, { recursive: true });
  const stateFile = join(settings.stateDir, 'state.json');
  const before = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const problems = evaluate(await look(settings, now), settings);
  const { lines, state } = decide(problems, before, now, settings);
  for (const problem of problems) process.stdout.write(`problem: ${problem.text}\n`);
  if (lines.length && !tell(settings, lines)) {
    // Kept unsaid, so that the next look tries again.
    process.stderr.write(
      'FAILED: there is something to tell and nobody was reached. Set a destination in monitor.env.\n',
    );
    process.exit(1);
  }
  writeFileSync(`${stateFile}.new`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${stateFile}.new`, stateFile);
  // The outside "still alive" signal: when it stops, the machine or this monitor is down, and that service says so.
  if (settings.heartbeat && !curl([`url = ${quoted(settings.heartbeat)}`, 'output = "/dev/null"']))
    process.stderr.write('the heartbeat could not be sent\n');
  process.stdout.write(`looked: ${problems.length} problem(s), ${lines.length} line(s) told\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--collect')) collect(settingsFrom(process.env));
  else await (process.argv.includes('--test-alert') ? testAlert(settingsFrom(process.env)) : main());
}
