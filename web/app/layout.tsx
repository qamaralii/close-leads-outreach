import type { Metadata } from "next";
import { Figtree } from "next/font/google";
import "./style.css";

const figtree = Figtree({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-figtree",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Intugle Outreach",
  description: "Review and send personalized outreach with Intugle",
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={figtree.variable}>
      <body>{children}</body>
    </html>
  );
}
