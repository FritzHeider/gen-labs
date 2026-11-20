import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "GridForge Studio V2",
  description: "Enterprise-grade 3x3 visual grid ideation & storyboard pre-production platform",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#090a0f] text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
