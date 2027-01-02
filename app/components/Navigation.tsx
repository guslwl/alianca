import { LinkStatus } from "./LinkStatus";
import Link from "next/link";
import styles from "./ui.module.css";

const destinations = [
  ["mural", "Mural", "M3 4h18v16H3z M3 10h18 M10 10v10"],
  [
    "metas",
    "Metas",
    "M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l9-9 M17 3h4v4",
  ],
  [
    "grupo",
    "Grupo",
    "M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 21a8 7 0 0 1 16 0 M17 5a4 4 0 0 1 0 7 M18 15q4 1 4 6",
  ],
  ["capsula", "Cápsula", "M3 5h18v14H3z M3 6l9 7 9-7"],
] as const;

export function Navigation({
  active,
}: {
  active: (typeof destinations)[number][0];
}) {
  return (
    <nav aria-label="Principal" className={styles.navigation}>
      {destinations.map(([slug, name, path]) => (
        <Link
          key={slug}
          href={"/" + slug}
          prefetch={false}
          aria-current={slug === active ? "page" : undefined}
        >
          <svg
            aria-hidden="true"
            width="23"
            height="23"
            viewBox="0 0 24 24"
            stroke="currentColor"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.65"
          >
            <path d={path} />
          </svg>
          {name}
          <LinkStatus />
        </Link>
      ))}
    </nav>
  );
}
