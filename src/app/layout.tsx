import type { ReactNode } from "react";
import "./globals.css";
import "./_ui/css/briefing.css";
import "./_ui/css/teach.css";
import "./_ui/css/strategy.css";

export const metadata = { title: { default: "Legiit Overvoid", template: "%s · Legiit Overvoid" }, robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
