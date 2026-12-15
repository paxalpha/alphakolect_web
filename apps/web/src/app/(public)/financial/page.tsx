import type { Metadata } from 'next';
import Link from 'next/link';
import styles from '../public.module.css';

export const metadata: Metadata = { title: 'For financial institutions | AlphaKolect' };

export default function FinancialPage() {
  return (
    <article className={styles.content}>
      <h1>For financial institutions</h1>
      <p>Oversee contributions, remittances and the records behind them.</p>
      <div className={styles.columns}>
        <div>
          <h2>Business administration</h2>
          <p>Manage branches, staff roles and agent assignments from your business workspace.</p>
        </div>
        <div>
          <h2>Collections oversight</h2>
          <p>Review recorded contributions and approve the collections covered by a remittance.</p>
        </div>
        <div>
          <h2>Accounting and reporting</h2>
          <p>Review ledger accounts, journal entries and financial reports according to your role.</p>
        </div>
      </div>
      <Link href="/contact">Contact AlphaKolect about your business</Link>
    </article>
  );
}
