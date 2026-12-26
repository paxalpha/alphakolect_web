# Staging on the Google Cloud free trial

For a person who has never used Google Cloud. Invented data only. Checked against Google's documentation on 26 December
2026; **nobody has followed these clicks**, so a button may be named a little differently.

**What the trial gives:** $300 of credit for 90 days. You give a payment card to prove who you are, and are not charged
unless you upgrade yourself. When the 90 days or the credit run out, everything **stops**; upgrading within 30 days
brings it back, and after that it is gone.
**So staging must be moved or upgraded before the trial ends.** Put a reminder for day 75 in your calendar now.
([Google's page](https://docs.cloud.google.com/free/docs/free-cloud-features))

## 1. Sign up

1. Open `console.cloud.google.com`, sign in with a Google account and choose **Start free**.
2. Give your country, name, address and card. **Do not press "Upgrade"** or "Activate full account" at any time.
3. At the top, open the project list, choose **New project**, name it `alphakolect-staging` and select it.
4. Search for **Compute Engine API** and press **Enable**. Do the same for **Identity-Aware Proxy API**.

## 2. Ask to be told what is being spent

**Billing** → **Budgets & alerts** → **Create budget**. Amount: `100` US dollars a month. Under savings, **untick
"Promotions"** (the free credit): left ticked, the spending shows as nothing and no alert is ever sent. Keep the
thresholds 50 %, 90 %, 100 %, and finish. It sends email; it does not stop anything.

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

Press **Create**. Note the **External IP**. Do not pick `e2-medium`: it has the same 4 GB but only half of each
processor. The disk is encrypted without asking.

Ubuntu 26.04 is offered ([Google's list](https://docs.cloud.google.com/compute/docs/images/os-details)). The setup
script also accepts 24.04, and CI installs on both.

## 4. Point the name at it

Where your domain's DNS is managed, add an **A** record for the staging name (such as `staging.example.org`) with the
external IP.

## 5. The firewall

**VPC network** → **Firewall**.

1. Delete `default-allow-ssh` and `default-allow-rdp`: they let the whole internet try to sign in.
2. **Create firewall rule** `ssh-from-google-only`: direction ingress, targets **All instances in the network**, source
   IPv4 range `35.235.240.0/20`, TCP port `22`. This is the range Google's own tunnel uses
   ([why](https://docs.cloud.google.com/iap/docs/using-tcp-forwarding)).
3. **Create firewall rule** `https-testers`: the same, with the testers' public addresses as the source and TCP port
   `443`.

Port 80 stays open to all (the certificate needs it).

## 6. Put the release on it and run the script

**Get the release from GitHub.** Nothing is built on your computer.

1. Open `github.com/paxalpha/alphakolect_web` and sign in. On the **Code** tab, the latest commit on `main` must have a
   green tick. Press the two-squares button beside its short number: that copies the commit's full number.
2. **Actions** tab → **Releases** in the list on the left → **Run workflow** (on the right). Leave the branch `main`,
   paste the number into **The commit of main to build**, and press the green **Run workflow**.
3. After a few seconds a run named `Release archive of …` appears. Open it and wait for its green tick (about ten
   minutes).
4. At the bottom of the run's page, under **Artifacts**, press **release**. Your browser saves `release.zip`. GitHub
   keeps it for 90 days.

The repository is public, so anyone signed in to GitHub can download this too. It holds the built application and no
password, key or data.

**Send it to the server.** In the Google Cloud console, open **Cloud Shell** (the `>_` button at the top), use its
**⋮** → **Upload** to send `release.zip`, then:

```sh
unzip -o release.zip && ls alphakolect-*
```

It lists two files. In the commands below, put their version in place of `V`.

```sh
gcloud compute scp --zone=europe-west1-b --tunnel-through-iap alphakolect-V.tar.gz alphakolect-V.tar.gz.sha256 alphakolect-staging:
```

```sh
gcloud compute ssh alphakolect-staging --zone=europe-west1-b --tunnel-through-iap
```

You are now on the server:

```sh
tar -xzOf alphakolect-V.tar.gz release/infrastructure/server/setup-staging.sh > setup-staging.sh
```

```sh
sudo bash setup-staging.sh ~/alphakolect-V.tar.gz
```

Then do what it lists at the end. To read the test inbox (the set-password mail), run this in Cloud Shell, leave it
running, press **Web Preview** and choose port `8080`:

```sh
gcloud compute ssh alphakolect-staging --zone=europe-west1-b --tunnel-through-iap -- -N -L 8080:127.0.0.1:8025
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
3. Remove the **A** record for the staging name where your DNS is managed, so that the name does not lead to whoever
   gets the address next.
4. Delete the test webhook in your chat tool, and the staging entries in your password manager.

## Before the trial ends

Either **upgrade** to a paid account (the server keeps running and you are charged from then on; unused credit lasts to
day 90), or **move**: create any clean Ubuntu server elsewhere, run the same script there and point the name at it.
Staging holds invented data only, so nothing needs to be carried across.
