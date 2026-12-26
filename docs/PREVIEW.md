# Private preview

The web application in your own GitHub Codespace, before there is a server. Every person, name and amount in it is
invented. Payments are switched off.

## Steps

1. On <https://github.com/paxalpha/alphakolect_web>, choose the branch you were given, then press **Code**, **Codespaces**, **Create codespace**. Pick the 2-core machine if asked.
2. Wait about ten minutes, until the terminal at the bottom says `The preview is running`.
3. In that terminal type `bash .devcontainer/show.sh` and press Enter: it lists the people, their passwords and their six-digit codes.
4. Open the **Ports** tab and click the globe beside **AlphaKolect**. Leave its visibility **Private**.
5. Sign in as the business owner. The platform administrator signs in at the same address followed by `/platform/login`.
6. When asked for a code, run step 3 again for a fresh one.
7. Emails the application sends are not delivered: read them at **Caught emails** in the Ports tab.
8. When you have finished, go to <https://github.com/codespaces>, open the **...** menu and choose **Stop codespace**.

## What it costs

GitHub charges the person who creates the codespace: the organisation is on the Free plan, which cannot pay for
codespaces. A personal Free account includes 120 core-hours and 15 GB-month of storage each month (Pro: 180 and 20),
which is 60 hours on a 2-core machine. With no payment method on the account, use stops when the allowance is used up
and nothing is charged. GitHub's pages do not say in one sentence that the personal allowance covers a repository owned
by an organisation; they say its creator pays from their own account.

Sources, read on 26 December 2026:

- <https://docs.github.com/en/billing/concepts/product-billing/github-codespaces>
- <https://docs.github.com/en/codespaces/managing-codespaces-for-your-organization/choosing-who-owns-and-pays-for-codespaces-in-your-organization>
- <https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace>

A codespace stops by itself after 30 idle minutes and is deleted after 30 days stopped. Stopping keeps the data.

## What is in it

One business with two branches, an owner, a cashier, two field agents, eight customers, collections approved and
waiting, a withdrawal, target savings, ledger entries dated over the past three weeks, a support ticket with its
answer, and a platform administrator. Field agents and customers belong to the phone apps: the web application has no
customer sign-in.

## For developers

- `.devcontainer/setup.sh` installs and builds once; `.devcontainer/start.sh` runs at every start: database, mail
  catcher, API, web app, scheduler, relay, and the first time the data (`apps/web/demo/preview-seed.mjs`).
- Passwords are generated inside the workspace, kept in files that git ignores, and printed only by
  `.devcontainer/show.sh`. No provider key is used.
- To start again with new data, delete the codespace and create another.
- CI (`Private preview`) makes the same dev container and signs every kind of user in.
