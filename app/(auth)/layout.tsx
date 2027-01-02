import { Brand } from "../components/Brand";
import styles from "../components/ui.module.css";
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className={styles.page}>
      <div className={styles.access}>
        <Brand />
        {children}
      </div>
    </div>
  );
}
