import type { Metadata } from 'next';
import styles from '../public.module.css';

export const metadata: Metadata = { title: 'Contact | AlphaKolect' };

export default function ContactPage() {
  return (
    <article className={styles.content}>
      <h1>Contact AlphaKolect</h1>
      <p>
        For support and enquiries about AlphaKolect, email{' '}
        <a href="mailto:support@alphakolect.com">support@alphakolect.com</a>.
      </p>
      <h2>Customer account questions</h2>
      <p>
        For questions about your contributions, balance or savings terms, contact the business you save with.
      </p>
    </article>
  );
}
