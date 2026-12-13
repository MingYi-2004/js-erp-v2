import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "靖聖輔助型 ERP V2",
  description: "三廠庫存、生管週排程與 5.6 萬筆標準品型錄協作系統（電子紙極簡版）",
  manifest: "/manifest.json",
};

export const viewport: Viewport = {
  themeColor: "#4A6B82",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-TW">
      <body className="antialiased">{children}</body>
    </html>
  );
}
