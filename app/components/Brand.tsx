import styles from "./ui.module.css";
export function Brand() {
  return (
    <div className={styles.brand}>
      <svg
        width="39"
        height="28"
        viewBox="0 0 52 36"
        fill="none"
        strokeWidth="3"
        aria-hidden="true"
      >
        <circle cx="18" cy="18" r="15" stroke="var(--danger)" />
        <circle cx="34" cy="18" r="15" stroke="var(--accent)" />
      </svg>
      Aliança
    </div>
  );
}
