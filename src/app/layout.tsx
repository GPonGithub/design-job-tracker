import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Media Job Tracker",
  description: "Browse design jobs at exhibition firms, experiential studios, and creative-tech companies.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
