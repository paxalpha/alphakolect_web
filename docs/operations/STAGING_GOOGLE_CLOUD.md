# Staging on the Google Cloud free trial

For a person who has never used Google Cloud. Invented data only. Google's pages were read on 28 December 2026;
**nobody has followed these clicks**, so a button may be named a little differently.

**Who can have the free trial:** someone who has never paid for Google Cloud, Google Maps Platform or Firebase and has
never had this trial before. Government bodies cannot. If Google does not offer it to you, **stop here** and say so:
carrying on would be a paid account. ([Google's page](https://docs.cloud.google.com/free/docs/free-cloud-features),
[terms](https://cloud.google.com/terms/free-trial))

**What the trial gives:** $300 of credit for 90 days. **Where money could be taken:**

- You give a payment card to prove who you are. Google places a temporary hold on it, which is not a charge.
  Its help page says up to $1, but on 28 December 2026 the sign-up page asked for **$50**, "typically removed within a
  week". Read the amount on the page, and have it available. In some countries a bank account is checked instead.
- You are **not billed** during the trial. Charges start only if **you** press **Activate** or **Upgrade**. Never press
  either.
- When the 90 days or the credit run out, everything **stops**. Google says upgrading within 30 days _might_ bring the
  server back; do not count on it.

**So staging must be moved or upgraded before the trial ends.** Put a reminder for day 75 in your calendar now.

## 1. Sign up

1. Open `console.cloud.google.com`, sign in with a Google account and choose **Start free**.
2. Give your country, name, address and card. **Do not press "Activate" or "Upgrade"** at any time.
3. At the top, open the project list, choose **New project**, name it `alphakolect-staging` and select it.
4. Search for **Compute Engine API** and press **Enable**. Do the same for **Identity-Aware Proxy API**.

## 2. Ask to be told what is being spent

**Billing** → **Budgets & alerts** → **Create budget** (choose **Alerts only** if asked). Amount: `100` US dollars a
month. Under **Savings**, **untick everything**, "Promotions" (the free credit) above all: left ticked, the spending
shows as nothing and no alert is ever sent. Keep the thresholds 50 %, 90 %, 100 %, and finish. It sends email; it does
**not** stop or cap anything.

## 3. The server

**Compute Engine** → **VM instances** → **Create instance**.

| Where                 | Choose                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------- |
| Name                  | `alphakolect-staging`                                                                       |
| Region and zone       | `europe-west1` (Belgium), zone `europe-west1-b`                                             |
| Machine configuration | Series **E2**, machine type **Custom**: **2** vCPU, **4** GB                                |
| OS and storage        | **Change**: Ubuntu, **Ubuntu 26.04 LTS**, x86/64 (not "Minimal", not Arm), size **40** GB   |
| OS and storage → disk type | **Balanced persistent disk**                                                             |
| Data protection       | **No backups**: staging holds invented data only, and snapshots cost money                  |
| Networking            | tick **Allow HTTP traffic**; leave **Allow HTTPS traffic** unticked (step 5 does it)        |
| Networking → network interface → External IPv4 address | **Reserve static external IP address**, name it `staging` |
| Everything else       | leave as offered; install nothing, and add no startup script and no control panel           |

If that list offers no reservation, reserve the address first: **VPC network** → **IP addresses** → **Reserve external
static IP** (name `staging`, IPv4, regional, `europe-west1`), then choose it in the list.

Press **Create**. Note the **External IP**. Do not pick `e2-medium`: it has the same 4 GB but only half of each
processor. The disk is encrypted without asking.

Ubuntu 26.04 is offered ([Google's list](https://docs.cloud.google.com/compute/docs/images/os-details)). The setup
script also accepts 24.04, and CI installs on both.

## 4. Point the name at it

The server needs a name, because the certificate is issued for a name and not for a number. Use a name under a domain the
business already owns, `staging.<your domain>` (below: the staging name).

Where the domain's DNS is managed, **add one record and change nothing else**, since the other records serve live things:

| Type | Name      | Value                    |
| ---- | --------- | ------------------------ |
| A    | `staging` | the server's external IP |

**Add no AAAA record**, and if `staging` already has one, delete it: it would be tried first when the certificate is
asked for, and the server has no such address. If the domain has **CAA** records, one of them must allow
`letsencrypt.org`.

## 5. The firewall

**VPC network** → **Firewall**.

1. Delete `default-allow-ssh` and `default-allow-rdp`: they let the whole internet try to sign in.
2. **Create firewall rule** `ssh-from-google-only`: direction ingress, targets **All instances in the network**, source
   IPv4 range `35.235.240.0/20`, TCP port `22`. This is the range Google's own tunnel uses
   ([why](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding)).
3. **Create firewall rule** `https-testers`: the same, with the testers' public addresses as the source and TCP port
   `443`.
   A public address is what a web search for "what is my IP" shows from that person's connection. Put your own in too,
   written like `203.0.113.7/32`. A phone or a home line can change its address: then edit this rule.

Port 80 stays open to all (the certificate needs it).

## 6. Put the release on it and run the script

**Get the release from GitHub.** Nothing is built on your computer. If you are given the link of a run that has already
built it, open the link while signed in to GitHub and go to step 4. You are told three things by whoever asks you
to install: a **branch** name (`main`, or one that starts with `release/`), a commit's **full number** (40 characters),
and, once it is built, the **checksum** of the `.zip` file (64 characters).

1. Open `github.com/paxalpha/alphakolect_web` and sign in.
2. **Actions** tab → **Releases** in the list on the left → **Run workflow** (a button on the right). Under **Use
   workflow from**, choose the branch you were told. Paste the number into the box **Commit to build**. Press the green
   **Run workflow**.
3. After a few seconds a run named `Release archive of …` appears. Open it and wait for its green tick (about ten
   minutes). A red cross with `NOT BUILT` means that commit must not be installed: send the message to whoever asked
   you, and stop.
4. At the bottom of the run's page, under **Artifacts**, press **alphakolect-release-…**. Your browser saves a `.zip`
   file named like that, ending in the first 12 characters of the number. GitHub keeps it for 90 days.

The repository is public, so anyone signed in to GitHub can download this too. It holds the built application and no
password, key or data.

**Send it to the server.** In the Google Cloud console, check that the project at the top is `alphakolect-staging`, then
press the `>_` button at the top (**Activate Cloud Shell**). A black panel opens at the bottom: that is where you type.
If it asks to **Authorize**, press it. In the panel, press **⋮** → **Upload**, choose the `.zip` file and wait for it to
finish. Then type each block and press Enter.

**Check the file before anything in it is opened or run.** This prints 64 letters and digits, then the file's name:

```sh
sha256sum alphakolect-release-*.zip
```

They must equal the checksum you were given with the commit's number, all 64. If one differs, or you were given none, stop
and ask: do not go on with that file.

```sh
unzip -o alphakolect-release-*.zip && sha256sum -c alphakolect-*.tar.gz.sha256 && ls alphakolect-*.tar.gz
```

It must say `OK` after the name. If it says `FAILED`, stop: the archive is damaged or changed.

It must list **one** file ending in `.tar.gz` (if it lists more, delete the old ones with `rm`). Its name carries the
date and the first 12 characters of the commit. In the commands below, put that name in place of `ARCHIVE.tar.gz`.

```sh
gcloud compute scp --zone=europe-west1-b --tunnel-through-iap ARCHIVE.tar.gz ARCHIVE.tar.gz.sha256 alphakolect-staging:
```

The first time, it says it will make an SSH key and asks for a passphrase: press Enter twice, for none.

```sh
gcloud compute ssh alphakolect-staging --zone=europe-west1-b --tunnel-through-iap
```

The line you type on now ends in `@alphakolect-staging:~$`: you are on the server.

```sh
tar -xzOf ARCHIVE.tar.gz release/infrastructure/server/setup-staging.sh > setup-staging.sh
```

```sh
sudo bash setup-staging.sh ~/ARCHIVE.tar.gz
```

It takes several minutes and asks, in this order: the name you pointed at the server; whether you accept Let's Encrypt's
terms (type `yes`); your email address (nothing shows as you type); the webhook address of your test chat channel
(nothing shows); and an invented email address for the first administrator (press Enter for `admin@example.test`). It
ends with `Staging runs.` Before the certificate it asks Let's Encrypt's test service whether the name leads here,
which uses up none of the real limits, so it is safe to run again. If it ends with `NOT INSTALLED` or `FAILED`, copy that message to whoever asked you.

## 7. What is left for you

**The first sign-in.** Press **+** at the top of the Cloud Shell panel for a second tab (the first is still on the
server), type this and leave it running:

```sh
gcloud compute ssh alphakolect-staging --zone=europe-west1-b --tunnel-through-iap -- -N -L 8080:127.0.0.1:8025
```

Press the **Web Preview** button (an eye, or a square with an arrow, at the top of the panel) → **Preview on port
8080**. That is the test inbox: nothing in it reached a real person. Open the set-password mail, set a password, sign in
at `https://YOUR-NAME/platform/login` and set up the second factor with an authenticator app.

**The test alert.** In the first tab, on the server:

```sh
sudo -u ak-monitor /opt/alphakolect-pilot/tools/node/bin/node --env-file=/etc/alphakolect-pilot/monitor.env /opt/alphakolect-pilot/current/infrastructure/server/monitor.mjs --test-alert
```

A message with a 6-digit code arrives in your chat channel. Type the code. It must answer `CONFIRMED`.

**Two keys to keep.** Each command shows one secret on your screen. Copy each into your password manager, then close the
tab.

```sh
sudo cat /etc/alphakolect-pilot/backup.key; echo
```

```sh
sudo grep '^MFA_ENCRYPTION_KEY=' /etc/alphakolect-pilot/api.env
```

## What it costs after the trial

Estimates for Belgium, before tax, running all month. **The figure beside Create, and then Billing → Reports, are the
real ones.**

| What                                  | A month, about |
| ------------------------------------- | -------------- |
| The machine (E2, 2 processors, 4 GB)  | US$47          |
| The 40 GB disk                        | US$4 to 5      |
| The fixed address                     | US$4           |
| Testers' traffic                      | under US$1     |
| **Together**                          | **US$55 to 60** |

That is about US$170 for the trial's 90 days, inside the US$300. The address is Google's published US$0.005 an hour
([network prices](https://cloud.google.com/vpc/network-pricing#ipaddress)); the other two are worked from unit rates
and not quoted by Google in this form ([machine prices](https://cloud.google.com/products/compute/pricing/general-purpose),
[disk prices](https://cloud.google.com/compute/disks-image-pricing)). **Stopping** the machine stops its charge only: the
disk and the address are still billed, the unused address at a higher rate.

## Delete everything

1. **IAM & Admin** → **Manage resources**, tick `alphakolect-staging`, press **Delete**, type the project ID and press
   **Shut down**. The machine, its disk, the address and the firewall rules go with the project. Google keeps it for
   30 days, in which it can be restored; then it is gone
   ([Google's page](https://docs.cloud.google.com/resource-manager/docs/delete-restore-projects)).
2. If nothing else uses the account: **Billing** → **Account management** → **Close billing account**, so that no charge
   can follow. Google warns that a project can still be charged up to the end of the billing month.
3. Remove the **A** record for the staging name where your DNS is managed, and no other record, so that the name does
   not lead to whoever gets the address next.
4. Delete the test webhook in your chat tool, and the staging entries in your password manager.

## Before the trial ends

Either **upgrade** to a paid account (the server keeps running and you are charged from then on; unused credit lasts to
day 90), or **move**: create any clean Ubuntu server elsewhere, run the same script there and point the name at it.
Staging holds invented data only, so nothing needs to be carried across.
