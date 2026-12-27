// node --test infrastructure/server/monitor.test.mjs   (run in the Operations workflow)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collected, decide, evaluate, readLog, settingsFrom } from './monitor.mjs';

const settings = settingsFrom({
  MONITOR_UNITS: 'alphakolect-pilot-api,alphakolect-pilot-jobs,alphakolect-pilot-relay',
  MONITOR_TLS_NAME: 'pilot.test',
});
const healthy = () => ({
  inactiveUnits: [],
  api: 200,
  web: 307,
  database: {
    archive_mode: 'on',
    archive_age: 40,
    archive_failing: false,
    overdue: 0,
    attention: [],
    dead_events: 0,
    failing: { 'jobs.purge_reminder_state': 2 },
    relay: 'running',
    removal_waiting: 0,
  },
  baseBackupAge: 3600,
  dailyBackupAge: 3600,
  removalRecordAge: 60,
  disks: [{ path: '/', percent: 40 }],
  certDaysLeft: 60,
  logs: { 'alphakolect-pilot-api': { errors: 0, auditFailures: 0, signInErrors: 0 } },
});
const ids = (facts, with_ = settings) => evaluate(facts, with_).map((problem) => problem.id);

test('facts collected as root are used only while they are fresh and readable', () => {
  const folder = mkdtempSync(join(tmpdir(), 'facts-'));
  const file = join(folder, 'database.json');
  const nothing = (at) => ({ at, database: null, baseBackupAge: null });
  assert.deepEqual(collected(file, 1000), nothing(1000));
  writeFileSync(file, JSON.stringify({ at: 1000, database: { relay: 'held' }, baseBackupAge: 5 }));
  assert.equal(collected(file, 1300).database.relay, 'held');
  assert.deepEqual(collected(file, 1301), nothing(1301));
  writeFileSync(file, 'half a line');
  assert.deepEqual(collected(file, 1000), nothing(1000));
  rmSync(folder, { recursive: true, force: true });
});

test('a healthy server has nothing to tell', () => {
  assert.deepEqual(ids(healthy()), []);
});

test('each thing that can be wrong is named', () => {
  const cases = {
    'unit:alphakolect-pilot-jobs': (f) => f.inactiveUnits.push('alphakolect-pilot-jobs'),
    api: (f) => (f.api = 0),
    web: (f) => (f.web = 502),
    database: (f) => (f.database = null),
    'archive-off': (f) => (f.database.archive_mode = 'off'),
    archive: (f) => (f.database.archive_age = 301),
    'base-backup': (f) => (f.baseBackupAge = 27 * 3600),
    'removal-record': (f) => (f.removalRecordAge = 1801),
    'removal-waiting': (f) => (f.database.removal_waiting = 601),
    scheduler: (f) => (f.database.overdue = 901),
    'dead-events': (f) => (f.database.dead_events = 2),
    'task-failing:jobs.purge_reminder_state': (f) => (f.database.failing['jobs.purge_reminder_state'] = 3),
    'relay-held': (f) => (f.database.relay = 'held'),
    'attention:jobs.purge_reminder_state': (f) => f.database.attention.push('jobs.purge_reminder_state'),
    'disk:/': (f) => (f.disks[0].percent = 80),
    certificate: (f) => (f.certDaysLeft = 13),
    'daily-backup': (f) => (f.dailyBackupAge = null),
    'audit:alphakolect-pilot-api': (f) => (f.logs['alphakolect-pilot-api'].auditFailures = 1),
    'sign-in:alphakolect-pilot-api': (f) => (f.logs['alphakolect-pilot-api'].signInErrors = 1),
    'errors:alphakolect-pilot-api': (f) => (f.logs['alphakolect-pilot-api'].errors = 3),
  };
  for (const [id, breakIt] of Object.entries(cases)) {
    const facts = healthy();
    breakIt(facts);
    assert.deepEqual(ids(facts), [id], id);
  }
});

test('archiving that fails, or has never worked, is told', () => {
  for (const change of [{ archive_failing: true }, { archive_age: null }]) {
    const facts = healthy();
    Object.assign(facts.database, change);
    assert.deepEqual(ids(facts), ['archive'], JSON.stringify(change));
  }
});

test('a record of removals that was never written is told', () => {
  assert.deepEqual(ids({ ...healthy(), removalRecordAge: null }), ['removal-record']);
});

test('what is not installed is not reported', () => {
  const small = settingsFrom({ MONITOR_EXPECT_ARCHIVING: 'no', MONITOR_BACKUP_DIR: '' });
  const facts = healthy();
  Object.assign(facts, {
    certDaysLeft: null,
    dailyBackupAge: null,
    baseBackupAge: null,
    removalRecordAge: null,
  });
  Object.assign(facts.database, { archive_mode: 'off', overdue: 100_000, relay: 'held' });
  assert.deepEqual(ids(facts, small), []);
});

test('a condition that can blink is told only after three looks, once, then again after six hours, then as resolved', () => {
  const down = [{ id: 'api', text: 'the API does not answer', steady: true }];
  let state = {};
  const look = (problems, now) => {
    const result = decide(problems, state, now, settings);
    state = result.state;
    return result.lines;
  };
  assert.deepEqual(look(down, 0), []);
  assert.deepEqual(look(down, 60), []);
  assert.deepEqual(look(down, 120), ['PROBLEM: the API does not answer']);
  assert.deepEqual(look(down, 180), []);
  assert.deepEqual(look(down, 120 + 6 * 3600), ['STILL: the API does not answer']);
  assert.deepEqual(look([], 30_000), ['RESOLVED: the API does not answer']);
  assert.deepEqual(look([], 30_060), []);
});

test('a condition that cannot blink is told at once, and one that passed untold is not called resolved', () => {
  const dead = [{ id: 'dead-events', text: '1 outbox event(s) are dead', steady: false }];
  assert.deepEqual(decide(dead, {}, 0, settings).lines, ['PROBLEM: 1 outbox event(s) are dead']);
  const blink = decide([{ id: 'web', text: 'x', steady: true }], {}, 0, settings);
  assert.deepEqual(decide([], blink.state, 60, settings).lines, []);
});

test('journal lines are counted, and nothing else is read from them', () => {
  const lines = [
    'not json',
    '{"level":30,"msg":"request completed","route":"/v1/auth/login","res":{"statusCode":401}}',
    '{"level":50,"msg":"request errored","route":"/v1/auth/refresh","res":{"statusCode":500}}',
    '{"level":50,"signal":"audit_write_failure","msg":"audit_write_failure"}',
    '{"level":50,"signal":"audit_denial_write_failure","msg":"audit_denial_write_failure"}',
    '{"level":50,"msg":"request errored","route":"/v1/merchant/branches","res":{"statusCode":500}}',
    'null',
  ];
  assert.deepEqual(readLog(lines), { errors: 4, auditFailures: 2, signInErrors: 1 });
});
