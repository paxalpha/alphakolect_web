# Demonstration on one machine

For showing the sprint's journey with **synthetic data only** on one Windows machine. The steps follow what `.github/workflows/web-e2e.yml` does on every push; they have **not been rehearsed by hand on a PC**. This is not the pilot set-up: see `RUNBOOK_WEB.md` and the gates in `MVP_SPRINT.md` §6. Backup, restore, correction and export are not covered here.

It stays light: one PostgreSQL database, one local mail catcher, the API and the web app. No test suite is run on the machine.

All commands are for PowerShell, in the repository's folder.

## 1. Install once

| What | Why |
|---|---|
| Git | to get the code |
| Node.js 24 | runs the API and the web app |
| Docker Desktop | runs the database and the mail catcher; start it before the commands below |
| pnpm 11.20.0 | installs the packages |
| Chrome or Edge | the only browsers tested |

```powershell
npm install --global pnpm@11.20.0
```

```powershell
pnpm install --frozen-lockfile
```

## 2. Set up once

Copy the template for the local services:

```powershell
Copy-Item infrastructure/.env.example infrastructure/.env
```

Open `infrastructure/.env` and replace each of the five `<local-password>` values with a different password. This makes one, using letters, digits, `-` and `_` only:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Start the database and the mail catcher:

```powershell
docker compose -f infrastructure/compose.yaml up -d --wait
```

Create the tables. The first line asks for the value of `DB_MIGRATOR_PASSWORD`:

```powershell
$env:DB_MIGRATOR_PASSWORD = Read-Host "DB_MIGRATOR_PASSWORD"
```

```powershell
$env:DATABASE_MIGRATOR_URL = "postgresql://alphakolect_migrator:$($env:DB_MIGRATOR_PASSWORD)@127.0.0.1:5436/alphakolect"
```

```powershell
pnpm --filter @alphakolect/db migrate:deploy
```

Create the API's settings and secrets. **Do not copy `apps/api/.env.example`**: this command writes `apps/api/.env` itself.

```powershell
pnpm --filter @alphakolect/api secrets:local
```

Allow the web app's address, bind the API to loopback and switch payments off. This updates existing entries, removes duplicate entries for these three keys, and adds any that are missing.

```powershell
$apiEnv = Join-Path $PWD.Path 'apps/api/.env'
$settings = [ordered]@{
    WEB_ORIGINS = 'http://localhost:3000'
    HOST = '127.0.0.1'
    PAYMENT_PROVIDER = 'disabled'
}
$written = @{}
$lines = @(
    foreach ($line in [IO.File]::ReadAllLines($apiEnv)) {
        if ($line -match '^[ \t]*(?:export[ \t]+)?(WEB_ORIGINS|HOST|PAYMENT_PROVIDER)[ \t]*=') {
            $key = $Matches[1].ToUpperInvariant()
            if (!$written.ContainsKey($key)) {
                "$key=$($settings[$key])"
                $written[$key] = $true
            }
        } else {
            $line
        }
    }
    foreach ($key in $settings.Keys) {
        if (!$written.ContainsKey($key)) {
            "$key=$($settings[$key])"
        }
    }
)
[IO.File]::WriteAllLines($apiEnv, [string[]]$lines, [Text.UTF8Encoding]::new($false))
```

Build. The web app needs the API's address while it is built:

```powershell
$env:API_ORIGIN = "http://127.0.0.1:4000"
```

```powershell
pnpm build
```

Neither `.env` file is ever committed, sent or shown.

## 3. Start

Docker Desktop running, then:

```powershell
docker compose -f infrastructure/compose.yaml up -d --wait
```

In a first PowerShell window, the API:

```powershell
pnpm --filter @alphakolect/api start
```

In a second window, the web app:

```powershell
$env:API_ORIGIN = "http://127.0.0.1:4000"
```

```powershell
pnpm --filter @alphakolect/web start
```

Open **`http://localhost:3000`**, spelled exactly so (`127.0.0.1` will not work). Emails the system sends go nowhere; read them at `http://127.0.0.1:8025`.

## 4. Create the demonstration business

In a third window, with both running:

```powershell
node apps/web/demo/seed.mjs
```

It prints one line with a made-up business name, the owner's and the agent's email and password, the owner's second factor (`factor.secret`, the key, and ten `factor.recoveryCodes`), and the savings package's name. Keep that window open for the demonstration; run it again for another business.

## 5. The journey

1. At `http://localhost:3000/login`, sign in as the printed owner. The next screen asks for the second factor: either type the printed key into an authenticator app on a phone and enter its six digits, or choose **Use a recovery code instead** and enter one of the printed codes (each works once).
2. **Customers → Add a customer**: a made-up name and phone, the printed agent. **Save customer**, then **Enrol** on the package.
3. Record the collection as the agent. In a **private window**, open `http://localhost:3000/agent`, sign in with the printed agent's email and password, find the customer, enter `1000`, **Review**, **Confirm and record**. Reloading that page signs the agent out.

   The same can be done by script instead; there the amount is in kobo (`100000` is NGN 1,000.00):

```powershell
$env:AGENT_EMAIL = Read-Host "Agent email"
```

```powershell
$env:AGENT_PASSWORD = Read-Host "Agent password"
```

```powershell
node apps/web/demo/record-collection.mjs "The customer's name" 100000
```

4. Reload the customer: the money is **awaiting approval** and not yet in the balance.
5. **Remittances**: tick the collection, type the cash counted (`1,000`), **Review approval**, **Confirm and approve**.
6. The customer's balance is NGN 990.00: the package takes a 1% fee.

## Showing set-up from nothing

Instead of section 4: **Create a business account** on the sign-in page, confirm the address from the email at `http://127.0.0.1:8025`, sign in and set up the second factor, then **Set up**: a branch, a savings package, and an invitation for an agent, who chooses a password from their emailed link.

## 6. Stop

Press `Ctrl+C` in the API's window and in the web app's window, then:

```powershell
docker compose -f infrastructure/compose.yaml stop
```

The demonstration data stays for next time. (`docker compose down -v` would erase it.)

## 7. After getting newer code

With the database running: `pnpm install --frozen-lockfile`, then the three `Create the tables` commands of §2, then the two `build` lines. Restart both windows.

## If something fails

| What is seen | Likely cause |
|---|---|
| The API says it is "Refusing to start" | a missing or placeholder line in `apps/api/.env`; the message names it |
| The build or the web app says `API_ORIGIN is required` | that window has not set `$env:API_ORIGIN` |
| Every change is refused | the page was not opened as `http://localhost:3000`, or `WEB_ORIGINS` is missing |
| "Too many attempts" | the limits are shared by the whole machine; wait (sign-in: 15 minutes; new businesses: 10 in an hour) |
| The database does not start | Docker Desktop is not running, or port 5436 is taken |
