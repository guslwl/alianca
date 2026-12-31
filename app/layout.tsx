import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pacto",
  description: "Hello world in Next.js",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
