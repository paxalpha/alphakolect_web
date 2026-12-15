import type { Metadata } from 'next';
import Link from 'next/link';
import styles from '../public.module.css';

export const metadata: Metadata = { title: 'About AlphaKolect' };

export default function AboutPage() {
  return (
    <article className={styles.content}>
      <h1>About AlphaKolect</h1>
      <p>
        AlphaKolect is a PaxAlpha LTD product for microfinance institutions and businesses that manage daily
        contributions.
      </p>
      <h2>What the business workspace covers</h2>
      <p>
        Businesses use AlphaKolect to organise branches, staff and agents, enrol customers in savings
        packages, review remittances, and view accounting records.
      </p>
      <Link href="/financial">See what financial institutions can manage</Link>
    </article>
  );
}
