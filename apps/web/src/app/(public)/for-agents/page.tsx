import type { Metadata } from 'next';
import { Picture } from '../../../ui/picture';
import styles from '../public.module.css';

export const metadata: Metadata = { title: 'For agents | AlphaKolect' };

export default function AgentsInformation() {
  return (
    <>
      <section className={styles.hero} aria-labelledby="agents-title">
        <div className={styles.heroInner}>
          <div>
            <h1 id="agents-title">Daily collections for agents</h1>
            <p>
              Agents work with the customers assigned to them. A business invites its agents and reviews the
              cash they hand in.
            </p>
          </div>
          <Picture
            className={styles.heroImage}
            src="/brand/agent.png"
            width={689}
            height={698}
            alt=""
            sizes="(max-width: 740px) 90vw, 420px"
          />
        </div>
      </section>
      <section className={styles.content}>
        <h2>Ask your business about agent access</h2>
        <p>Your business manages your invitation, customer assignments and remittance instructions.</p>
      </section>
    </>
  );
}
