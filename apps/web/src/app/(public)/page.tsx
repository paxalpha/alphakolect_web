import type { Metadata } from 'next';
import Link from 'next/link';
import { Picture } from '../../ui/picture';
import styles from './public.module.css';

export const metadata: Metadata = {
  title: 'AlphaKolect | Collections and savings for financial institutions',
  description: 'Manage daily collections, savings packages and remittance records with AlphaKolect.',
};

export default function PublicHome() {
  return (
    <>
      <section className={styles.hero} aria-labelledby="home-title">
        <div className={styles.heroInner}>
          <div>
            <h1 id="home-title">
              Manage <span>daily collections</span> and savings
            </h1>
            <p>
              AlphaKolect helps financial institutions organise agents, customer records and savings packages
              in one business workspace.
            </p>
            <div className={styles.actions}>
              <Link href="/signup" className={styles.primary}>
                Register your business
              </Link>
              <Link href="/login" className={styles.secondary}>
                Merchant sign-in
              </Link>
            </div>
          </div>
          <Picture
            className={styles.heroImage}
            src="/brand/agent.png"
            alt=""
            width={689}
            height={698}
            sizes="(max-width: 740px) 90vw, 420px"
            priority
          />
        </div>
      </section>
      <section className={styles.content} aria-labelledby="workflow-title">
        <h2 id="workflow-title">From collection to remittance</h2>
        <div className={styles.columns}>
          <div>
            <h3>Set up savings</h3>
            <p>Create packages and enrol customers on the terms their business offers.</p>
          </div>
          <div>
            <h3>Review collections</h3>
            <p>See what agents recorded and which collections are awaiting approval.</p>
          </div>
          <div>
            <h3>Approve remittances</h3>
            <p>Check the cash handed in and see the approved activity in customer savings history.</p>
          </div>
        </div>
      </section>
    </>
  );
}
