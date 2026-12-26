# Hosting plan and its monthly cost

**Status: a recommendation. Nothing is bought, no account exists for it, nothing has run on it.** Prices were read on
**26 December 2026**, in US dollars, before tax. Spending is the owner's decision.

## 1. The recommendation

| Where      | What                                                                                                        | About, per month                  |
| ---------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Production | AWS London: a managed PostgreSQL 16 database with a standby (RDS Multi-AZ), one small server for the application, and a daily encrypted copy held by a second company | **US$100–155**                    |
| Staging    | One small server running everything, as the repository installs it today                                    | **US$40**, or **US$70** once it has its own managed database |
| Both       |                                                                                                             | **US$140–225**                    |

**Why.** The owner's condition of 12 October is a standby database that **takes over by itself**, continuous backups,
at most 5 minutes of activity lost and service back within 1 hour (`docs/architecture/TARGET_ARCHITECTURE.md`). One
server cannot take over from itself. A managed database does it without the team building and watching replication.
Other managed providers were not compared.

## 2. What a managed database changes

The runbooks were written for **one server** that runs the database itself. `MANAGED_DATABASE.md` holds the steps that
differ. CI rehearses them against a PostgreSQL with TLS only and no superuser; **no real service has been tried**.

| Change                                                                                          | State                                                          |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Create the database roles without a superuser                                                   | Done, rehearsed                                                |
| Accept the database's own address, over verified TLS, and no other                              | Done, rehearsed                                                |
| Keep refusing connection poolers: **do not use RDS Proxy**                                      | Refused at start where the name or port shows it (P-24)        |
| Monitoring and the daily dump against the database instead of a container                       | Done, rehearsed. The provider's own alarms are still to be set |
| After a restore, list the removed personal details that came back (rule 11.3)                   | Listing done, rehearsed                                        |
| After a restore, end sessions, expire links and hold the relay, as `recovery.sh` does           | **Not scripted: close this before real records**               |
| Rehearse a restore and a takeover on the real service, and time both                            | CI cannot; it needs the account                                |

So there are two ways to a first day with real records:

1. **Recommended:** make these changes first, then go live on the managed database. The date depends on them and on the
   owner having opened the account.
2. Go live on one server (about **US$40–75** a month), which CI has rehearsed, **only if the owner waives the automatic
   takeover in writing**, with a date to move. If that server dies, a person has to build another and restore.

Staging can be installed now either way (`STAGING_INSTALL.md`).

## 3. Against 5 minutes lost and 1 hour to recover

### The recommended plan

| What goes wrong                    | Activity lost                                    | Back in service                                          | Meets the targets?                            |
| ---------------------------------- | ------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------- |
| The database machine or zone fails | None that was committed (the standby is synchronous) | By itself, typically 60–120 seconds (AWS)            | Yes, on AWS's figures. Not rehearsed by us    |
| Data is deleted or damaged         | Up to about 5 minutes (logs are sent every 5)    | A restore makes a new database; time **not measured**    | Loss is **at the limit**, no margin. Time unproved |
| The application server dies        | None (the data is not on it)                     | A person installs the release on a new one               | Loss yes; the hour is **not proved**          |
| All of London is unavailable       | Up to 24 hours (the daily copy)                  | Not within an hour                                       | **No, neither.** Not covered by this plan     |

### One server instead (what CI rehearsed)

At most about a minute of activity is waiting to leave the machine. In CI, with a tiny database and the replacement
ready: **29.8 seconds lost, 18.1 seconds to return** (Operations run 51676769100). That does not include noticing, obtaining a machine, a real store
or real data volume, and nothing takes over by itself.

## 4. Where the money goes

Hours are 730 a month.

| Item                                                   | Unit price                  | Per month                                  |
| ------------------------------------------------------ | --------------------------- | ------------------------------------------ |
| Database with standby, `db.t4g.small` (2 GB memory)    | $0.072 an hour              | $52.56                                     |
| — or `db.t4g.medium` (4 GB), if small is not enough    | $0.145 an hour              | $105.85                                    |
| Its storage, 20 GB with standby                        | $0.266 per GB               | $5.32                                      |
| Its backups, up to 35 days                             | free up to the storage size, then $0.10 per GB | $0                      |
| Application server, `t3a.medium` (2 vCPU, 4 GB, x86)   | $0.0425 an hour             | $31.03                                     |
| Its disk, 40 GB                                        | $0.0928 per GB              | $3.71                                      |
| Its public IPv4 address                                | $0.005 an hour              | $3.65                                      |
| Second company's storage for the daily copy            | $0.015 per GB (Cloudflare R2) | under $1                                 |
| Email                                                  | an account already exists   | not priced                                 |
| **Production**                                         |                             | **about $97 (small) or $150 (medium)**     |
| Staging server, disk and address (same as above)       |                             | $38.39                                     |
| Staging database without standby, later                | $0.036 an hour + $0.133 per GB | $28.94                                  |

The ranges in section 1 round these up a little. Release builds need an **x86-64** server, so no ARM application
server. Committing to a year lowers the AWS prices; that is not counted.

**Not included or not looked up:** tax, an AWS support plan, data sent out beyond AWS's free allowance, extra charges
when a `t3`/`t4g` machine runs above its baseline processor share for long, and request charges at the second company.

## 5. What the owner must buy

1. **An AWS account** with a payment card, two-factor sign-in on the root user, and a second administrator.
2. In it, region **Europe (London)**: the database, the application server and its address; the staging server.
3. **Object storage at a second company** (Cloudflare R2 or Backblaze B2): the second copy now, and continuous
   recovery while the database is on a server.
4. **An outside "heartbeat" monitor** that pages a person when the server stops reporting. Price not looked up.

Already held, so nothing to buy: the domain (the project lead controls DNS; two new sub-domains), and an email sending
account. Certificates come free from Let's Encrypt.

## 6. What the owner must decide

| Decision                                                                 | Recommended                                                            |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Spend about US$140–225 a month                                           | Yes                                                                    |
| Hold the data in London, and the legal basis under Nigerian data protection law (gate G5) | Confirm with whoever advises on it **before** any real record. Not assessed here |
| Managed database first, or waive automatic takeover to go live sooner    | Managed first                                                          |
| Accept up to about 5 minutes lost after a mistake, and no cover for loss of the whole region | Accept for launch; review a second region afterwards |
| Who receives alerts and answers them, including at night                 | Two named people. The hour starts when something breaks, not when it is noticed |
| Who holds the account, the passwords and the backup passphrase           | The same two, in a password manager                                    |

## 7. Sources

Read 26 December 2026.

| Fact                                            | Source                                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Database and its storage, London (published 18 Dec 2026) | `https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/rds/USD/current/rds-postgresql-ondemand.json` |
| Server, London (published 24 Dec 2026)          | `https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/EU%20(London)/Linux/index.json` |
| Disk, London                                    | `https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ebs.json`                          |
| Free backup allowance                           | `https://aws.amazon.com/rds/postgresql/pricing/`                                                           |
| IPv4 address                                    | `https://aws.amazon.com/vpc/pricing/`                                                                      |
| Second company's storage                        | `https://developers.cloudflare.com/r2/pricing/` ($0.0185 for new subscriptions from 1 January 2027)        |
| Standby is synchronous                          | `https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html`                |
| Takeover typically 60–120 seconds               | `https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html`                    |
| Logs sent every five minutes                    | `https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html`                                     |
| Backups kept up to 35 days                      | `https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html` |
