import Link from 'next/link';
import { Picture } from '../../ui/picture';
import styles from './public.module.css';

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.site}>
      <a className={styles.skip} href="#public-main">
        Skip to content
      </a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link href="/" className={styles.brand}>
            <Picture src="/brand/alphakolect.png" width={32} height={32} alt="" />
            AlphaKolect
          </Link>
          <nav aria-label="Public navigation" className={styles.nav}>
            <Link href="/about">About</Link>
            <Link href="/financial">Financial institutions</Link>
            <Link href="/for-agents">Agents</Link>
            <Link href="/for-customers">Customers</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/login">Sign in</Link>
          </nav>
        </div>
      </header>
      <main id="public-main" tabIndex={-1} className={styles.main}>
        {children}
      </main>
      <footer className={styles.footer}>
        <div className={styles.frame}>AlphaKolect</div>
      </footer>
    </div>
  );
}
