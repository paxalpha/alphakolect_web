import type { Metadata } from 'next';
import { Picture } from '../../../ui/picture';
import styles from '../public.module.css';

export const metadata: Metadata = { title: 'For customers | AlphaKolect' };

export default function CustomersInformation() {
  return (
    <>
      <section className={styles.hero} aria-labelledby="customers-title">
        <div className={styles.heroInner}>
          <div>
            <h1 id="customers-title">Savings records for customers</h1>
            <p>
              Your business manages your savings package and reviews the collections recorded by its agents.
            </p>
          </div>
          <Picture
            className={styles.heroImage}
            src="/brand/customer.png"
            width={689}
            height={698}
            alt=""
            sizes="(max-width: 740px) 90vw, 420px"
          />
        </div>
      </section>
      <section className={styles.content}>
        <h2>Questions about a contribution or balance?</h2>
        <p>
          Contact the business you save with for your collection history, package terms or a correction to
          your account.
        </p>
      </section>
    </>
  );
}
